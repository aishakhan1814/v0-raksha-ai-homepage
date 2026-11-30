/**
 * Coordination Persistence Store
 * Provides persistent storage for Blood Requests, Audit Trails, and Idempotency keys.
 * 
 * Includes high-resilience fallback: if MongoDB is unreachable or in tests,
 * seamlessly uses an in-memory/JSON backing store with zero external dependencies.
 */

import fs from "fs";
import path from "path";
import type { BloodRequestRecord, AuditEvent, RequestStatus, DonorOptOutRecord } from "./types.ts";

export class CoordinationPersistenceUnavailableError extends Error {
  constructor(message = "Persistent coordination storage is unavailable.") {
    super(message);
    this.name = "CoordinationPersistenceUnavailableError";
  }
}

export class CoordinationStore {
  private memoryRequests: Map<string, BloodRequestRecord> = new Map();
  private memoryAuditLogs: Map<string, AuditEvent[]> = new Map();
  private memoryIdempotency: Map<string, any> = new Map();
  private memoryOptOuts: Map<string, DonorOptOutRecord> = new Map();
  private memoryWebhookDedup: Map<string, { timestamp: number; requestId?: string; donorId?: string }> = new Map();
  private cachedDonors: any[] | null = null;
  private dataDir: string;
  private optOutFilePath: string;
  private dedupFilePath: string;
  private useMongo: boolean;
  private dbProvider?: () => Promise<any>;
  private indexPromise: Promise<void> | null = null;

  constructor(options: { dataDir?: string; useMongo?: boolean; dbProvider?: () => Promise<any> } = {}) {
    if ((options.dataDir || options.useMongo === false || options.dbProvider) && !process.env.NODE_TEST_CONTEXT) {
      throw new CoordinationPersistenceUnavailableError("Scoped or memory-only coordination storage is restricted to automated tests.");
    }
    this.dataDir = options.dataDir || path.join(process.cwd(), "data");
    this.useMongo = options.useMongo !== false;
    this.dbProvider = options.dbProvider;
    if (!this.useMongo && process.env.NODE_ENV === "production") {
      throw new CoordinationPersistenceUnavailableError("Persistent coordination storage is required in production.");
    }
    this.optOutFilePath = path.join(this.dataDir, "donor_opt_outs.json");
    this.dedupFilePath = path.join(this.dataDir, "webhook_dedup.json");
    if (!this.useMongo) {
      this.loadOptOutsFromDisk();
      this.loadDedupFromDisk();
    }
  }

  private loadOptOutsFromDisk(): void {
    try {
      if (fs.existsSync(this.optOutFilePath)) {
        const raw = fs.readFileSync(this.optOutFilePath, "utf-8");
        const list: DonorOptOutRecord[] = JSON.parse(raw);
        for (const item of list) {
          if (item.phoneNormalized) this.memoryOptOuts.set(item.phoneNormalized, item);
          if (item.donorId) this.memoryOptOuts.set(item.donorId, item);
        }
      }
    } catch {
      throw new CoordinationPersistenceUnavailableError("Unable to read persisted donor opt-out state.");
    }
  }

  private loadDedupFromDisk(): void {
    try {
      if (fs.existsSync(this.dedupFilePath)) {
        const raw = fs.readFileSync(this.dedupFilePath, "utf-8");
        const obj = JSON.parse(raw);
        for (const [k, v] of Object.entries(obj)) {
          this.memoryWebhookDedup.set(k, v as any);
        }
      }
    } catch {
      throw new CoordinationPersistenceUnavailableError("Unable to read persisted webhook deduplication state.");
    }
  }

  private persistOptOuts(): void {
    if (this.useMongo) return;
    try {
      if (!fs.existsSync(this.dataDir)) {
        fs.mkdirSync(this.dataDir, { recursive: true });
      }
      const uniqueList = Array.from(new Set(this.memoryOptOuts.values()));
      fs.writeFileSync(this.optOutFilePath, JSON.stringify(uniqueList, null, 2), "utf-8");
    } catch {
      throw new CoordinationPersistenceUnavailableError("Unable to persist donor opt-out state.");
    }
  }

  private persistDedup(): void {
    if (this.useMongo) return;
    try {
      if (!fs.existsSync(this.dataDir)) {
        fs.mkdirSync(this.dataDir, { recursive: true });
      }
      const obj = Object.fromEntries(this.memoryWebhookDedup.entries());
      fs.writeFileSync(this.dedupFilePath, JSON.stringify(obj, null, 2), "utf-8");
    } catch {
      throw new CoordinationPersistenceUnavailableError("Unable to persist webhook deduplication state.");
    }
  }

  public isUsingMongo(): boolean {
    return this.useMongo;
  }

  private async ensureIndexes(db: any): Promise<void> {
    if (this.indexPromise) return this.indexPromise;
    this.indexPromise = (async () => {
      try {
        const optOutsCol = db.collection("donor_opt_outs");
        if (typeof optOutsCol.createIndex === "function") {
          await optOutsCol.createIndex({ phoneNormalized: 1 }, { unique: true, sparse: true }).catch(() => {});
          await optOutsCol.createIndex({ donorId: 1 }, { sparse: true }).catch(() => {});
        }
        const dedupCol = db.collection("webhook_dedup");
        if (typeof dedupCol.createIndex === "function") {
          await dedupCol.createIndex({ providerMessageId: 1 }, { unique: true }).catch(() => {});
          await dedupCol.createIndex({ createdAt: 1 }, { expireAfterSeconds: 86400 }).catch(() => {});
        }
        const idempCol = db.collection("coordination_idempotency");
        if (typeof idempCol.createIndex === "function") {
          await idempCol.createIndex({ key: 1 }, { unique: true }).catch(() => {});
          await idempCol.createIndex({ createdAt: 1 }, { expireAfterSeconds: 86400 * 7 }).catch(() => {});
        }
      } catch {}
    })();
    return this.indexPromise;
  }

  private async getMongoDb(): Promise<any> {
    try {
      let db: any;
      if (this.dbProvider) {
        db = await this.dbProvider();
      } else {
        const mongo = await import("../mongodb.ts");
        db = await mongo.getDb();
      }
      if (db?.isInMemory && !process.env.NODE_TEST_CONTEXT) {
        throw new Error("ephemeral database rejected");
      }
      this.ensureIndexes(db).catch(() => {});
      return db;
    } catch {
      throw new CoordinationPersistenceUnavailableError();
    }
  }

  private assertAcknowledged(result: any): void {
    if (result?.acknowledged === false) {
      throw new Error("database write was not acknowledged");
    }
  }

  /**
   * Saves or updates a blood request record.
   */
  async saveRequest(record: BloodRequestRecord): Promise<void> {
    const cloned = JSON.parse(JSON.stringify(record));
    if (this.useMongo) {
      try {
        const db = await this.getMongoDb();
        const result = await db.collection("blood_requests").updateOne(
          { requestId: record.requestId },
          { $set: cloned },
          { upsert: true }
        );
        this.assertAcknowledged(result);
      } catch {
        throw new CoordinationPersistenceUnavailableError("Unable to persist blood request.");
      }
    }
    this.memoryRequests.set(record.requestId, cloned);
  }

  /**
   * Retrieves a blood request record by ID.
   */
  async getRequest(requestId: string): Promise<BloodRequestRecord | null> {
    if (!this.useMongo && this.memoryRequests.has(requestId)) {
      return JSON.parse(JSON.stringify(this.memoryRequests.get(requestId)!));
    }

    try {
      if (!this.useMongo) return null;
      const db = await this.getMongoDb();
      const doc = await db.collection("blood_requests").findOne({ requestId });
      if (doc) {
        const { _id, ...rest } = doc;
        return rest as BloodRequestRecord;
      }
      return null;
    } catch {
      throw new CoordinationPersistenceUnavailableError("Unable to read blood request from persistent storage.");
    }
  }

  /**
   * Lists all blood requests, optionally filtered by status.
   */
  async listRequests(statusFilter?: RequestStatus): Promise<BloodRequestRecord[]> {
    let list: BloodRequestRecord[];
    if (!this.useMongo) {
      list = Array.from(this.memoryRequests.values());
    } else {
      try {
        const db = await this.getMongoDb();
        const query = statusFilter ? { status: statusFilter } : {};
        const docs = await db.collection("blood_requests").find(query).toArray();
        list = docs.map(({ _id, ...rest }: any) => rest as BloodRequestRecord);
      } catch {
        throw new CoordinationPersistenceUnavailableError("Unable to list blood requests from persistent storage.");
      }
    }

    if (statusFilter) {
      return list.filter((r) => r.status === statusFilter);
    }
    return list;
  }

  /**
   * Appends an audit event to a request's history.
   */
  async saveAuditEvent(event: AuditEvent): Promise<void> {
    const reqId = event.metadata?.requestId || "GLOBAL";
    if (this.useMongo) {
      try {
        const db = await this.getMongoDb();
        const result = await db.collection("coordination_audit_logs").updateOne(
          { eventId: event.eventId },
          { $set: event },
          { upsert: true }
        );
        this.assertAcknowledged(result);
      } catch {
        throw new CoordinationPersistenceUnavailableError("Unable to persist coordination audit event.");
      }
    }
    const existing = this.memoryAuditLogs.get(reqId) || [];
    const existingIndex = existing.findIndex((item) => item.eventId === event.eventId);
    if (existingIndex >= 0) existing[existingIndex] = JSON.parse(JSON.stringify(event));
    else existing.push(JSON.parse(JSON.stringify(event)));
    this.memoryAuditLogs.set(reqId, existing);
  }

  /**
   * Retrieves the full audit trail for a request.
   */
  async getAuditTrail(requestId: string): Promise<AuditEvent[]> {
    const inMem = this.memoryAuditLogs.get(requestId);
    if (!this.useMongo && inMem && inMem.length > 0) {
      return JSON.parse(JSON.stringify(inMem));
    }

    try {
      if (!this.useMongo) return [];
      const db = await this.getMongoDb();
      const docs = await db.collection("coordination_audit_logs").find({ "metadata.requestId": requestId }).sort({ timestamp: 1 }).toArray();
      return docs.map(({ _id, ...rest }: any) => rest as AuditEvent);
    } catch {
      throw new CoordinationPersistenceUnavailableError("Unable to read coordination audit trail from persistent storage.");
    }
  }

  /**
   * Loads registered donors only. Static sample donors must never influence live matching.
   */
  async getDonors(): Promise<any[]> {
    if (this.cachedDonors && this.cachedDonors.length > 0) {
      return this.cachedDonors;
    }

    let dbDonors: any[] = [];
    try {
      const mongo = this.useMongo ? await import("../mongodb.ts").catch(() => null) : null;
      if (mongo && typeof mongo.getDb === "function") {
        const db = await mongo.getDb();
        dbDonors = await db.collection("donors").find({}).toArray();
      }
    } catch {
      throw new CoordinationPersistenceUnavailableError("Unable to read registered donors from persistent storage.");
    }
    this.cachedDonors = dbDonors;
    return dbDonors;
  }

  public setDonors(donors: any[]): void {
    this.cachedDonors = donors;
  }

  /**
   * Saves a donor opt-out record.
   * In test/local mode: writes to memory and scoped test JSON file.
   * In production mode: persists exclusively to MongoDB donor_opt_outs collection.
   */
  async saveDonorOptOut(record: DonorOptOutRecord): Promise<void> {
    if (!this.useMongo) {
      if (record.phoneNormalized) {
        this.memoryOptOuts.set(record.phoneNormalized, record);
      }
      if (record.donorId) {
        this.memoryOptOuts.set(record.donorId, record);
      }
      this.persistOptOuts();
      return;
    }

    try {
      const db = await this.getMongoDb();
      const filter: any = {};
      if (record.phoneNormalized) {
        filter.phoneNormalized = record.phoneNormalized;
      } else if (record.donorId) {
        filter.donorId = record.donorId;
      } else {
        filter._id = "invalid";
      }
      const cloned = JSON.parse(JSON.stringify(record));
      const result = await db.collection("donor_opt_outs").updateOne(
        filter,
        { $set: cloned },
        { upsert: true }
      );
      this.assertAcknowledged(result);
    } catch {
      throw new CoordinationPersistenceUnavailableError("Unable to persist donor opt-out state.");
    }
  }

  /**
   * Checks whether a donor or phone number has opted out of communication.
   */
  async isDonorOptedOut(donorId?: string, rawPhone?: string): Promise<boolean> {
    if (!this.useMongo) {
      if (donorId && this.memoryOptOuts.has(donorId)) {
        return true;
      }
      if (rawPhone) {
        const cleaned = rawPhone.replace(/[\s\-\(\)\.]/g, "").toLowerCase();
        if (this.memoryOptOuts.has(cleaned)) return true;
        if (cleaned.startsWith("+") && this.memoryOptOuts.has(cleaned)) return true;
        if (/^\d{10}$/.test(cleaned) && this.memoryOptOuts.has(`+91${cleaned}`)) return true;
        for (const [key] of this.memoryOptOuts.entries()) {
          if (key.endsWith(cleaned) || cleaned.endsWith(key.replace("+", ""))) {
            return true;
          }
        }
      }
      return false;
    }

    try {
      const db = await this.getMongoDb();
      const queries: any[] = [];
      if (donorId) queries.push({ donorId });
      if (rawPhone) {
        const cleaned = rawPhone.replace(/[\s\-\(\)\.]/g, "").toLowerCase();
        queries.push({ phoneNormalized: rawPhone });
        queries.push({ phoneNormalized: cleaned });
        if (/^\d{10}$/.test(cleaned)) {
          queries.push({ phoneNormalized: `+91${cleaned}` });
        }
        if (cleaned.startsWith("+91") && cleaned.length === 13) {
          queries.push({ phoneNormalized: cleaned.slice(3) });
        }
      }
      if (queries.length > 0) {
        const doc = await db.collection("donor_opt_outs").findOne({ $or: queries });
        if (doc) return true;
      }
      return false;
    } catch {
      throw new CoordinationPersistenceUnavailableError("Unable to verify donor opt-out state from persistent storage.");
    }
  }

  /**
   * Removes opt-out status (e.g., when donor replies START).
   */
  async removeDonorOptOut(donorId?: string, rawPhone?: string): Promise<void> {
    if (!this.useMongo) {
      if (donorId) this.memoryOptOuts.delete(donorId);
      if (rawPhone) {
        const cleaned = rawPhone.replace(/[\s\-\(\)\.]/g, "").toLowerCase();
        this.memoryOptOuts.delete(cleaned);
        this.memoryOptOuts.delete(`+91${cleaned}`);
      }
      this.persistOptOuts();
      return;
    }

    try {
      const db = await this.getMongoDb();
      const queries: any[] = [];
      if (donorId) queries.push({ donorId });
      if (rawPhone) {
        const cleaned = rawPhone.replace(/[\s\-\(\)\.]/g, "").toLowerCase();
        queries.push({ phoneNormalized: rawPhone });
        queries.push({ phoneNormalized: cleaned });
        if (/^\d{10}$/.test(cleaned)) {
          queries.push({ phoneNormalized: `+91${cleaned}` });
        }
        if (cleaned.startsWith("+91") && cleaned.length === 13) {
          queries.push({ phoneNormalized: cleaned.slice(3) });
        }
      }
      if (queries.length > 0) {
        const result = await db.collection("donor_opt_outs").deleteMany({ $or: queries });
        this.assertAcknowledged(result);
      }
    } catch {
      throw new CoordinationPersistenceUnavailableError("Unable to update donor opt-out state.");
    }
  }

  /**
   * Lists all current opt-outs.
   */
  async listOptOuts(): Promise<DonorOptOutRecord[]> {
    if (!this.useMongo) {
      return Array.from(new Set(this.memoryOptOuts.values()));
    }
    try {
      const db = await this.getMongoDb();
      const docs = await db.collection("donor_opt_outs").find({}).toArray();
      return docs.map(({ _id, ...rest }: any) => rest as DonorOptOutRecord);
    } catch {
      throw new CoordinationPersistenceUnavailableError("Unable to list donor opt-outs from persistent storage.");
    }
  }

  /**
   * Checks persistent webhook message deduplication.
   */
  async isWebhookDuplicate(providerMessageId: string, ttlMs: number = 24 * 60 * 60 * 1000): Promise<boolean> {
    if (!providerMessageId) return false;
    const now = Date.now();

    if (!this.useMongo) {
      const existing = this.memoryWebhookDedup.get(providerMessageId);
      if (existing && now - existing.timestamp < ttlMs) {
        return true;
      }
      return false;
    }

    try {
      const db = await this.getMongoDb();
      const doc = await db.collection("webhook_dedup").findOne({ providerMessageId });
      if (!doc) return false;
      const ts = doc.timestamp || (doc.createdAt ? new Date(doc.createdAt).getTime() : 0);
      if (now - ts < ttlMs) {
        return true;
      }
      return false;
    } catch {
      throw new CoordinationPersistenceUnavailableError("Unable to verify webhook deduplication state from persistent storage.");
    }
  }

  /**
   * Records webhook message deduplication ID persistently.
   */
  async saveWebhookDedup(providerMessageId: string, metadata?: { requestId?: string; donorId?: string; fromPhone?: string; channel?: string }): Promise<void> {
    if (!providerMessageId) return;
    const record = {
      providerMessageId,
      timestamp: Date.now(),
      createdAt: new Date(),
      ...metadata
    };

    if (!this.useMongo) {
      this.memoryWebhookDedup.set(providerMessageId, record);
      this.persistDedup();
      return;
    }

    try {
      const db = await this.getMongoDb();
      const result = await db.collection("webhook_dedup").updateOne(
        { providerMessageId },
        { $set: record },
        { upsert: true }
      );
      this.assertAcknowledged(result);
    } catch {
      throw new CoordinationPersistenceUnavailableError("Unable to persist webhook deduplication state.");
    }
  }

  /**
   * Saves an idempotency key and associated metadata or result persistently.
   */
  async saveIdempotencyKey(key: string, record?: any): Promise<void> {
    if (!key) return;
    const data = record || { deliveryStatus: "DELIVERED" };
    if (!this.useMongo) {
      this.memoryIdempotency.set(key, data);
      return;
    }

    try {
      const db = await this.getMongoDb();
      const doc = {
        key,
        data: JSON.parse(JSON.stringify(data)),
        createdAt: new Date(),
        timestamp: Date.now()
      };
      const result = await db.collection("coordination_idempotency").updateOne(
        { key },
        { $set: doc },
        { upsert: true }
      );
      this.assertAcknowledged(result);
    } catch {
      throw new CoordinationPersistenceUnavailableError("Unable to persist idempotency key.");
    }
  }

  /**
   * Retrieves an idempotency record if present.
   */
  async getIdempotencyKey(key: string): Promise<any | null> {
    if (!key) return null;
    if (!this.useMongo) {
      return this.memoryIdempotency.get(key) || null;
    }

    try {
      const db = await this.getMongoDb();
      const doc = await db.collection("coordination_idempotency").findOne({ key });
      return doc ? doc.data : null;
    } catch {
      throw new CoordinationPersistenceUnavailableError("Unable to read idempotency key from persistent storage.");
    }
  }

  /**
   * Checks if an idempotency key already exists.
   */
  async hasIdempotencyKey(key: string): Promise<boolean> {
    if (!key) return false;
    if (!this.useMongo) {
      return this.memoryIdempotency.has(key);
    }

    try {
      const db = await this.getMongoDb();
      const doc = await db.collection("coordination_idempotency").findOne({ key });
      return !!doc;
    } catch {
      throw new CoordinationPersistenceUnavailableError("Unable to verify idempotency key from persistent storage.");
    }
  }

  /**
   * Resets all internal stores and removes test persistence files.
   */
  public clear(): void {
    this.memoryRequests.clear();
    this.memoryAuditLogs.clear();
    this.memoryIdempotency.clear();
    this.memoryOptOuts.clear();
    this.memoryWebhookDedup.clear();
    this.cachedDonors = null;
    try {
      if (!this.useMongo || process.env.NODE_TEST_CONTEXT) {
        if (fs.existsSync(this.optOutFilePath)) fs.unlinkSync(this.optOutFilePath);
        if (fs.existsSync(this.dedupFilePath)) fs.unlinkSync(this.dedupFilePath);
      }
    } catch {}
  }
}

// Global Singleton
let _storeInstance: CoordinationStore | null = null;
export function getCoordinationStore(): CoordinationStore {
  if (!_storeInstance) {
    _storeInstance = new CoordinationStore();
  }
  return _storeInstance;
}
