/**
 * MongoDB connection handler.
 *
 * The in-memory adapter is an explicitly ephemeral development/read fallback
 * and a test adapter. Application writes outside Node's test runner fail rather
 * than being reported as durable when MongoDB is unavailable.
 */

function matchQuery(doc: any, query: any): boolean {
  if (!query || Object.keys(query).length === 0) return true;
  for (const [key, value] of Object.entries(query)) {
    if (key === "$or" && Array.isArray(value)) {
      if (!(value as any[]).some((subQuery) => matchQuery(doc, subQuery))) return false;
      continue;
    }
    if (key === "$and" && Array.isArray(value)) {
      if (!(value as any[]).every((subQuery) => matchQuery(doc, subQuery))) return false;
      continue;
    }
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const ops = value as Record<string, any>;
      if ("$regex" in ops) {
        try {
          if (!new RegExp(ops.$regex, ops.$options || "").test(String(doc[key] || ""))) return false;
        } catch {
          return false;
        }
        continue;
      }
      if ("$in" in ops && Array.isArray(ops.$in)) {
        if (!ops.$in.includes(doc[key])) return false;
        continue;
      }
      if ("$ne" in ops) {
        if (doc[key] === ops.$ne) return false;
        continue;
      }
      if ("$exists" in ops) {
        const exists = doc[key] !== undefined;
        if (Boolean(ops.$exists) !== exists) return false;
        continue;
      }
    }
    if (doc[key] !== value) return false;
  }
  return true;
}

const IS_NODE_TEST_RUNTIME = Boolean(process.env.NODE_TEST_CONTEXT);

export class DatabasePersistenceUnavailableError extends Error {
  constructor() {
    super("Persistent database unavailable; a durable operation could not be confirmed.");
    this.name = "DatabasePersistenceUnavailableError";
  }
}

export class DatabaseConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DatabaseConfigurationError";
  }
}

const DEFAULT_DATABASE_NAME = "raksha";
const INVALID_DATABASE_NAME_CHARACTERS = /[\x00-\x1f\x7f/\\.$"*<>:|?]/;

function validateDatabaseName(name: string, source: string): string {
  if (!name || name.trim() !== name || INVALID_DATABASE_NAME_CHARACTERS.test(name) || Buffer.byteLength(name, "utf8") > 64) {
    throw new DatabaseConfigurationError(`${source} must be a valid MongoDB database name.`);
  }
  return name;
}

function databaseNameFromUri(uri?: string): string | undefined {
  if (!uri) return undefined;
  const match = uri.match(/^mongodb(?:\+srv)?:\/\/[^/?#]+\/([^/?#]*)/i);
  if (!match || !match[1]) return undefined;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    throw new DatabaseConfigurationError("MONGODB_URI contains an invalid database name.");
  }
}

/** Resolve the effective database, rejecting conflicting explicit configuration. */
export function resolveMongoDatabaseName(options: { uri?: string; databaseName?: string } = {}): string {
  const uriName = databaseNameFromUri(options.uri);
  if (options.databaseName !== undefined) {
    const explicitName = validateDatabaseName(options.databaseName, "MONGODB_DB_NAME");
    if (uriName !== undefined && uriName !== explicitName) {
      throw new DatabaseConfigurationError("MONGODB_DB_NAME does not match the database name in MONGODB_URI.");
    }
    return explicitName;
  }
  if (uriName !== undefined) return validateDatabaseName(uriName, "MONGODB_URI database name");
  return DEFAULT_DATABASE_NAME;
}

/** Select and verify the effective database handle used by the application. */
export function selectMongoDatabase(client: { db: (name: string) => any }, options: { uri?: string; databaseName?: string } = {}) {
  const expectedName = resolveMongoDatabaseName(options);
  const db = client.db(expectedName);
  if (db?.databaseName !== undefined && db.databaseName !== expectedName) {
    throw new DatabaseConfigurationError("MongoDB driver selected a database different from the configured name.");
  }
  return db;
}

const TRANSIENT_MONGO_CONNECTION_ERRORS = new Set([
  "MongoNetworkError",
  "MongoNetworkTimeoutError",
  "MongoServerSelectionError",
  "MongoTopologyClosedError",
  "MongoNotConnectedError",
  "MongoWaitQueueTimeoutError",
]);

function logSanitizedMongoError(context: string, error: any) {
  if (error instanceof DatabasePersistenceUnavailableError || error instanceof DatabaseConfigurationError) return;
  console.error(
    `[Database] ${context}:`,
    error?.name || "Error",
    error?.code ?? ""
  );
}

function wrapMongoOperations(target: any): any {
  if (!target || typeof target !== "object") return target;
  return new Proxy(target, {
    get(object, property) {
      const value = Reflect.get(object, property, object);
      if (typeof value !== "function") return value;
      return (...args: any[]) => {
        try {
          const result: any = Reflect.apply(value, object, args);
          if (result && typeof result.then === "function") {
            return result
              .then((resolved: any) => {
                if (resolved?.acknowledged === false) throw new DatabasePersistenceUnavailableError();
                return resolved;
              })
              .catch((error: any) => {
                if (TRANSIENT_MONGO_CONNECTION_ERRORS.has(error?.name)) {
                  clientPromise = null;
                  databasePersistenceMode = "unavailable";
                }
                logSanitizedMongoError(`MongoDB operation failed (${String(property)})`, error);
                throw new DatabasePersistenceUnavailableError();
              });
          }
          if (result && typeof result === "object" && !Array.isArray(result)) {
            return wrapMongoOperations(result);
          }
          return result;
        } catch (error: any) {
          logSanitizedMongoError(`MongoDB synchronous call failed (${String(property)})`, error);
          throw new DatabasePersistenceUnavailableError();
        }
      };
    }
  });
}

class InMemoryCollection {
  private docs: any[] = [];
  readonly name: string;

  constructor(name: string) {
    this.name = name;
  }

  private ensureTestWrite(): void {
    if (!IS_NODE_TEST_RUNTIME) throw new DatabasePersistenceUnavailableError();
  }

  async findOne(query: any = {}) {
    const found = this.docs.find((doc) => matchQuery(doc, query));
    return found ? JSON.parse(JSON.stringify(found)) : null;
  }

  find(query: any = {}) {
    const matched = this.docs.filter((doc) => matchQuery(doc, query));
    const sortDocs = (docs: any[], sortSpec: Record<string, number> = {}) => {
      const entries = Object.entries(sortSpec);
      if (entries.length === 0) return docs;
      return [...docs].sort((a, b) => {
        for (const [field, dir] of entries) {
          const av = a?.[field];
          const bv = b?.[field];
          if (av === bv) continue;
          if (av === undefined || av === null) return dir >= 0 ? -1 : 1;
          if (bv === undefined || bv === null) return dir >= 0 ? 1 : -1;
          if (av < bv) return dir >= 0 ? -1 : 1;
          if (av > bv) return dir >= 0 ? 1 : -1;
        }
        return 0;
      });
    };
    return {
      toArray: async () => matched.map((doc) => JSON.parse(JSON.stringify(doc))),
      limit: (n: number) => ({
        toArray: async () => matched.slice(0, n).map((doc) => JSON.parse(JSON.stringify(doc)))
      }),
      sort: (sortSpec: Record<string, number> = {}) => {
        const sorted = sortDocs(matched, sortSpec);
        return {
          toArray: async () => sorted.map((doc) => JSON.parse(JSON.stringify(doc))),
          limit: (n: number) => ({
            toArray: async () => sorted.slice(0, n).map((doc) => JSON.parse(JSON.stringify(doc)))
          }),
        };
      }
    };
  }

  async createIndex() {
    return `${this.name}_idx`;
  }

  async insertOne(doc: any) {
    this.ensureTestWrite();
    const clone = JSON.parse(JSON.stringify(doc));
    if (!clone._id) clone._id = `doc_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    this.docs.push(clone);
    return { insertedId: clone._id, acknowledged: true };
  }

  async insertMany(docs: any[]) {
    this.ensureTestWrite();
    for (const doc of docs) await this.insertOne(doc);
    return { acknowledged: true, insertedCount: docs.length };
  }

  async updateOne(filter: any, update: any, options: any = {}) {
    this.ensureTestWrite();
    const index = this.docs.findIndex((doc) => matchQuery(doc, filter));
    if (index >= 0) {
      if (update.$set) Object.assign(this.docs[index], JSON.parse(JSON.stringify(update.$set)));
      return { matchedCount: 1, modifiedCount: 1, upsertedCount: 0, acknowledged: true };
    }
    if (options.upsert && (update.$setOnInsert || update.$set)) {
      const inserted = await this.insertOne({
        ...filter,
        ...(update.$setOnInsert ? JSON.parse(JSON.stringify(update.$setOnInsert)) : {}),
        ...(update.$set ? JSON.parse(JSON.stringify(update.$set)) : {}),
      });
      return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1, upsertedId: inserted.insertedId, acknowledged: true };
    }
    return { matchedCount: 0, modifiedCount: 0, upsertedCount: 0, acknowledged: true };
  }

  async countDocuments(query: any = {}) {
    return this.docs.filter((doc) => matchQuery(doc, query)).length;
  }

  aggregate(pipeline: any[] = []) {
    const run = () => {
      let rows: any[] = this.docs.map((d) => ({ ...d }));
      for (const stage of pipeline) {
        if (stage?.$match) {
          rows = rows.filter((doc) => matchQuery(doc, stage.$match));
        } else if (stage?.$group) {
          const idSpec = stage.$group._id;
          const field = typeof idSpec === "string" && idSpec.startsWith("$") ? idSpec.slice(1) : null;
          const grouped = new Map<any, any>();
          for (const doc of rows) {
            const key = field ? doc[field] : idSpec;
            if (!grouped.has(key)) {
              grouped.set(key, { _id: key });
            }
            const acc = grouped.get(key);
            for (const [outKey, expr] of Object.entries(stage.$group)) {
              if (outKey === "_id") continue;
              if (expr && typeof expr === "object" && "$sum" in (expr as any)) {
                const inc = Number((expr as any).$sum);
                acc[outKey] = (acc[outKey] || 0) + (Number.isFinite(inc) ? inc : 1);
              }
            }
          }
          rows = Array.from(grouped.values());
        } else if (stage?.$project) {
          rows = rows.map((doc) => {
            const projected: any = {};
            for (const [k, spec] of Object.entries(stage.$project)) {
              if (spec === 0) continue;
              if (spec === 1) {
                projected[k] = doc[k];
              } else if (typeof spec === "string" && spec.startsWith("$")) {
                projected[k] = doc[spec.slice(1)];
              }
            }
            return projected;
          });
        }
      }
      return rows;
    };
    return {
      toArray: async () => run(),
    };
  }

  async deleteOne(filter: any = {}) {
    this.ensureTestWrite();
    const index = this.docs.findIndex((doc) => matchQuery(doc, filter));
    if (index >= 0) {
      this.docs.splice(index, 1);
      return { acknowledged: true, deletedCount: 1 };
    }
    return { acknowledged: true, deletedCount: 0 };
  }

  async deleteMany(filter: any = {}) {
    this.ensureTestWrite();
    const initialLength = this.docs.length;
    this.docs = this.docs.filter((doc) => !matchQuery(doc, filter));
    return { acknowledged: true, deletedCount: initialLength - this.docs.length };
  }
}

let isInMemory = false;
let databasePersistenceMode: "mongodb" | "ephemeral" | "connecting" | "unavailable" = "connecting";
let memoryDbInstance: any = null;

function getMemoryDb() {
  const globalStore = globalThis as any;
  if (!globalStore.__rakshaMemoryDb) {
    const collections = new Map<string, InMemoryCollection>();
    globalStore.__rakshaMemoryDb = {
      isInMemory: true,
      persistenceMode: "ephemeral",
      collection(name: string) {
        if (!collections.has(name)) collections.set(name, new InMemoryCollection(name));
        return collections.get(name);
      },
      listCollections: () => ({
        toArray: async () => Array.from(collections.keys()).map((name) => ({ name }))
      })
    };
  }
  memoryDbInstance = globalStore.__rakshaMemoryDb;
  return memoryDbInstance;
}

let clientPromise: Promise<any> | null = null;

function getConfiguredUri(): string | undefined {
  const raw = process.env.MONGODB_URI?.trim();
  return raw ? raw : undefined;
}

async function initClient() {
  const configuredUri = getConfiguredUri();
  const uri = configuredUri || "mongodb://127.0.0.1:27017/raksha";

  if (process.env.NODE_ENV === "production" && !configuredUri) {
    clientPromise = null;
    databasePersistenceMode = "unavailable";
    console.error("[Database] MONGODB_URI is not configured in production.");
    throw new DatabasePersistenceUnavailableError();
  }

  if (IS_NODE_TEST_RUNTIME && !configuredUri) {
    isInMemory = true;
    databasePersistenceMode = "ephemeral";
    return { db: () => getMemoryDb() };
  }
  try {
    const mongoModule = await import("mongodb");
    const clientOptions = uri.includes("serverSelectionTimeoutMS=")
      ? undefined
      : { serverSelectionTimeoutMS: 8000, connectTimeoutMS: 8000, socketTimeoutMS: 15000 };
    const client = new mongoModule.MongoClient(uri, clientOptions);
    const connection = await client.connect();
    isInMemory = false;
    databasePersistenceMode = "mongodb";
    return connection;
  } catch (error: any) {
    if (process.env.NODE_ENV === "production") {
      clientPromise = null;
      databasePersistenceMode = "unavailable";
      console.error(
        "[Database] MongoDB connection failed:",
        error?.name || "Error",
        error?.code ?? ""
      );
      throw new DatabasePersistenceUnavailableError();
    }
    const explicitlyEnabledDevelopmentFallback =
      process.env.ALLOW_IN_MEMORY_DB === "true";
    if (!IS_NODE_TEST_RUNTIME && !explicitlyEnabledDevelopmentFallback) {
      clientPromise = null;
      databasePersistenceMode = "unavailable";
      console.error(
        `[Database] Unable to connect to MongoDB (${configuredUri ? "configured MONGODB_URI" : uri}). ` +
        "Start local MongoDB on 127.0.0.1:27017 or set MONGODB_URI in .env.local."
      );
      throw new DatabasePersistenceUnavailableError();
    }

    isInMemory = true;
    databasePersistenceMode = "ephemeral";
    if (!IS_NODE_TEST_RUNTIME) {
      console.warn("[Database] Explicit ephemeral in-memory mode enabled; data is not durable and writes are disabled.");
    }
    return { db: () => getMemoryDb() };
  }
}

function getClientPromise(): Promise<any> {
  if (!clientPromise) {
    clientPromise = initClient();
  }
  return clientPromise;
}

const lazyClientPromise = {
  then(onFulfilled?: any, onRejected?: any) {
    return getClientPromise().then(onFulfilled, onRejected);
  }
};

export default lazyClientPromise;

export function isUsingMemoryDb(): boolean {
  return isInMemory;
}

export function getDatabasePersistenceMode(): "mongodb" | "ephemeral" | "connecting" | "unavailable" {
  return databasePersistenceMode;
}

export async function getDb() {
  try {
    const client = await getClientPromise();
    if (client && typeof client.db === "function") {
      const db = selectMongoDatabase(client, {
        uri: getConfiguredUri(),
        databaseName: process.env.MONGODB_DB_NAME
      });
      db.isInMemory = isInMemory;
      db.persistenceMode = isInMemory ? "ephemeral" : "mongodb";
      if (process.env.NODE_ENV === "production" && db.isInMemory) {
        throw new DatabasePersistenceUnavailableError();
      }
      return db.isInMemory ? db : wrapMongoOperations(db);
    }
  } catch (error) {
    if (error instanceof DatabasePersistenceUnavailableError || error instanceof DatabaseConfigurationError) throw error;
    logSanitizedMongoError("getDb failed", error);
    throw new DatabasePersistenceUnavailableError();
  }
  throw new DatabasePersistenceUnavailableError();
}

/** Use for application writes that must survive process exit. */
export async function getPersistentDb() {
  const db = await getDb();
  if (db.isInMemory && !IS_NODE_TEST_RUNTIME) throw new DatabasePersistenceUnavailableError();
  return db;
}

export async function connectToDatabase() {
  const db = await getDb();
  return { client: null, db };
}

/**
 * Determine whether the connected MongoDB topology supports multi-document
 * ACID transactions (replica set or sharded cluster). Standalone servers
 * and the in-memory test adapter return false so callers fall back to the
 * recoverable/idempotent workflow.
 */
export async function supportsMongoTransactions(client?: any): Promise<boolean> {
  try {
    const resolvedClient = client ?? (await getClientPromise());
    if (!resolvedClient || isInMemory || typeof resolvedClient.startSession !== "function") {
      return false;
    }
    const topologyType = resolvedClient?.topology?.description?.type;
    if (topologyType === "ReplicaSetWithPrimary" || topologyType === "Sharded") {
      return true;
    }
    if (typeof resolvedClient.db === "function") {
      const hello = await resolvedClient.db("admin").command({ hello: 1 }).catch(() => null);
      if (hello && (Boolean(hello.setName) || hello.msg === "isdbgrid")) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Execute work inside a MongoDB transaction when the deployment topology
 * supports it; otherwise run directly with `session = null` using the
 * caller's recoverable/idempotent workflow.
 */
export async function runWithMongoTransactionIfSupported<T>(
  work: (session: any | null) => Promise<T>
): Promise<{ usedTransaction: boolean; result: T }> {
  let client: any = null;
  try {
    client = await getClientPromise();
  } catch {
    client = null;
  }
  if (!client || !(await supportsMongoTransactions(client))) {
    const result = await work(null);
    return { usedTransaction: false, result };
  }
  const session = client.startSession();
  try {
    let result!: T;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return { usedTransaction: true, result };
  } finally {
    await session.endSession().catch(() => {});
  }
}
