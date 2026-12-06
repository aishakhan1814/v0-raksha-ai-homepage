/**
 * Coordination Persistence Store
 * Provides persistent storage for Blood Requests, Audit Trails, and Idempotency keys.
 * 
 * Includes high-resilience fallback: if MongoDB is unreachable or in tests,
 * seamlessly uses an in-memory/JSON backing store with zero external dependencies.
 */

import fs from "fs";
import path from "path";
import type {
  BloodRequestRecord,
  AuditEvent,
  HospitalClinicalEvent,
  RequestStatus,
  DonorOptOutRecord,
  TransfusionCycleRecord,
  TransfusionCycleStatus,
} from "./types.ts";

export type IdempotencyClaimState =
  | "IN_PROGRESS"
  | "COMPLETED"
  | "FAILED_RETRYABLE"
  | "FAILED_FINAL"
  | "AMBIGUOUS";

export interface IdempotencyClaimResult {
  status: "CLAIMED" | "ALREADY_COMPLETED" | "IN_PROGRESS" | "AMBIGUOUS" | "ALREADY_FAILED";
  ownerId?: string;
  leaseExpiresAt?: number;
  record?: any;
}

export class CoordinationPersistenceUnavailableError extends Error {
  constructor(message = "Persistent coordination storage is unavailable.") {
    super(message);
    this.name = "CoordinationPersistenceUnavailableError";
  }
}

export class CoordinationStore {
  private memoryRequests: Map<string, BloodRequestRecord> = new Map();
  private memoryCycles: Map<string, TransfusionCycleRecord> = new Map();
  private memoryAuditLogs: Map<string, AuditEvent[]> = new Map();
  private memoryIdempotency: Map<string, any> = new Map();
  private memoryOptOuts: Map<string, DonorOptOutRecord> = new Map();
  private memoryWebhookDedup: Map<string, { timestamp: number; requestId?: string; donorId?: string }> = new Map();
  private cachedDonors: any[] | null = null;
  private cachedPatients: Map<string, any> = new Map();
  private dataDir: string;
  private optOutFilePath: string;
  private dedupFilePath: string;
  private useMongo: boolean;
  private dbProvider?: () => Promise<any>;
  private indexPromise: Promise<void> | null = null;
  private idempotencyIndexPromise: Promise<void> | null = null;
  private cycleIndexPromise: Promise<void> | null = null;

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

  public async getAuthorizationDb(): Promise<any> {
    if (!this.useMongo) {
      throw new CoordinationPersistenceUnavailableError("MongoDB authorization directory is not active.");
    }
    return this.getMongoDb();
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

  private async ensureIdempotencyUniqueIndex(db: any): Promise<void> {
    if (this.idempotencyIndexPromise) return this.idempotencyIndexPromise;
    this.idempotencyIndexPromise = (async () => {
      const idempCol = db.collection("coordination_idempotency");
      if (typeof idempCol?.createIndex !== "function") {
        throw new CoordinationPersistenceUnavailableError(
          "Unique index on coordination_idempotency cannot be verified: createIndex is unavailable."
        );
      }
      await idempCol.createIndex({ key: 1 }, { unique: true });
      await idempCol.createIndex({ createdAt: 1 }, { expireAfterSeconds: 86400 * 7 }).catch(() => {});
    })().catch((err) => {
      this.idempotencyIndexPromise = null;
      if (err instanceof CoordinationPersistenceUnavailableError) throw err;
      throw new CoordinationPersistenceUnavailableError(
        "Unable to establish required unique index on coordination_idempotency."
      );
    });
    return this.idempotencyIndexPromise;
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
        await this.ensureCycleIndexes(db).catch(() => {});
      } catch {}
    })();
    return this.indexPromise;
  }

  private async ensureCycleIndexes(db: any): Promise<void> {
    if (this.cycleIndexPromise) return this.cycleIndexPromise;
    this.cycleIndexPromise = (async () => {
      const cyclesCol = db.collection("transfusion_cycles");
      if (typeof cyclesCol?.createIndex !== "function") {
        throw new CoordinationPersistenceUnavailableError(
          "Unique indexes on transfusion_cycles cannot be verified: createIndex is unavailable."
        );
      }
      const requestsCol = db.collection("blood_requests");
      if (typeof requestsCol?.createIndex !== "function") {
        throw new CoordinationPersistenceUnavailableError(
          "Unique index on blood_requests cannot be verified: createIndex is unavailable."
        );
      }

      // Required unique guarantees (must fail closed on error or existing duplicates)
      await cyclesCol.createIndex({ cycleId: 1 }, { unique: true });
      await cyclesCol.createIndex(
        { patientId: 1, organizationId: 1, siteId: 1, hospitalId: 1 },
        { unique: true }
      );
      await requestsCol.createIndex({ requestId: 1 }, { unique: true });

      // Non-unique query indexes
      await cyclesCol.createIndex({ patientId: 1 }).catch(() => {});
      await cyclesCol.createIndex({ status: 1, nextTransfusionDate: 1 }).catch(() => {});
      await cyclesCol.createIndex({ organizationId: 1, siteId: 1 }).catch(() => {});
    })().catch((err) => {
      this.cycleIndexPromise = null;
      if (err instanceof CoordinationPersistenceUnavailableError) throw err;
      throw new CoordinationPersistenceUnavailableError(
        "Unable to establish required unique indexes on transfusion_cycles or blood_requests."
      );
    });
    return this.cycleIndexPromise;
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
   * Atomically updates a blood request only if `updatedAt` matches `expectedUpdatedAt`.
   * Returns true if the update succeeded, or false if a concurrent modification occurred.
   */
  async compareAndSwapRequest(
    requestId: string,
    expectedUpdatedAt: string,
    nextRecord: BloodRequestRecord
  ): Promise<boolean> {
    const cloned = JSON.parse(JSON.stringify(nextRecord));
    if (this.useMongo) {
      try {
        const db = await this.getMongoDb();
        const col = db.collection("blood_requests");
        if (typeof col.findOneAndUpdate === "function") {
          const res = await col.findOneAndUpdate(
            { requestId, updatedAt: expectedUpdatedAt },
            { $set: cloned },
            { returnDocument: "after" }
          );
          const updatedDoc = res?.value !== undefined ? res.value : res;
          if (!updatedDoc) return false;
          this.memoryRequests.set(requestId, cloned);
          return true;
        }
        const result = await col.updateOne(
          { requestId, updatedAt: expectedUpdatedAt },
          { $set: cloned }
        );
        this.assertAcknowledged(result);
        if ((result?.matchedCount ?? 0) !== 1) return false;
        this.memoryRequests.set(requestId, cloned);
        return true;
      } catch {
        throw new CoordinationPersistenceUnavailableError("Unable to atomically update blood request.");
      }
    }

    const current = this.memoryRequests.get(requestId);
    if (!current || current.updatedAt !== expectedUpdatedAt) {
      return false;
    }
    this.memoryRequests.set(requestId, cloned);
    return true;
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
   * Persists an append-only hospital clinical event (screening / donation) to MongoDB.
   * Keyed idempotently by clinicalEventId.
   */
  async saveClinicalEvent(event: HospitalClinicalEvent): Promise<void> {
    if (this.useMongo) {
      try {
        const db = await this.getMongoDb();
        const result = await db.collection("hospital_clinical_events").updateOne(
          { clinicalEventId: event.clinicalEventId },
          { $set: event },
          { upsert: true }
        );
        this.assertAcknowledged(result);
      } catch {
        throw new CoordinationPersistenceUnavailableError("Unable to persist hospital clinical event.");
      }
    }
  }

  /**
   * Checks whether a unitId has already been recorded on another blood request.
   */
  async isUnitIdUsedElsewhere(unitId: string, currentRequestId: string): Promise<boolean> {
    if (this.useMongo) {
      try {
        const db = await this.getMongoDb();
        const existing = await db.collection("hospital_clinical_events").findOne({
          type: "DONATION",
          unitId,
        });
        if (existing && existing.requestId !== currentRequestId) {
          return true;
        }
      } catch {
        throw new CoordinationPersistenceUnavailableError("Unable to verify unitId uniqueness.");
      }
    }
    const allRequests = await this.listRequests();
    return allRequests.some(
      (r) =>
        r.requestId !== currentRequestId &&
        (r.collectedUnits || []).some((u) => u.unitId === unitId)
    );
  }

  /**
   * Updates a donor's lastDonated timestamp after verified blood collection.
   */
  async updateDonorLastDonated(donorId: string, collectedAt: string): Promise<void> {
    if (this.useMongo) {
      try {
        const db = await this.getMongoDb();
        const result = await db.collection("donors").updateOne(
          { $or: [{ donorId }, { donor_id: donorId }] },
          { $set: { lastDonated: collectedAt } }
        );
        this.assertAcknowledged(result);
      } catch {
        throw new CoordinationPersistenceUnavailableError("Unable to update donor lastDonated timestamp.");
      }
    }
    if (this.cachedDonors && this.cachedDonors.length > 0) {
      for (const d of this.cachedDonors) {
        if ((d.donorId || d.donor_id) === donorId) {
          d.lastDonated = collectedAt;
        }
      }
    }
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

  private inferIdempotencyState(record: any): IdempotencyClaimState {
    const status = record?.deliveryStatus;
    if (status === "AMBIGUOUS") return "AMBIGUOUS";
    if (status === "IN_PROGRESS") return "IN_PROGRESS";
    if (status === "FAILED") return record?.retryable === true ? "FAILED_RETRYABLE" : "FAILED_FINAL";
    return "COMPLETED";
  }

  private isDuplicateKeyError(err: any): boolean {
    return err?.code === 11000 || /E11000|duplicate key/i.test(String(err?.message || ""));
  }

  private buildAmbiguousExpiredRecord(key: string, existing: any, now: number): any {
    const base = existing?.data || existing?.metadata || {};
    return {
      ...base,
      idempotencyKey: key,
      deliveryStatus: "AMBIGUOUS",
      expiredAt: new Date(now).toISOString(),
      previousOwnerId: existing?.ownerId,
      error:
        base?.error ||
        "Previous in-progress claim expired; external delivery outcome is ambiguous and requires manual reconciliation.",
    };
  }

  /**
   * Atomically claims an idempotency key in MongoDB (or in-memory test store) before provider submission.
   * Requires unique index on { key: 1 } and atomic findOneAndUpdate in MongoDB mode.
   * Expired IN_PROGRESS claims are never automatically reclaimed for re-send; they transition to AMBIGUOUS.
   */
  async claimIdempotencyKey(
    key: string,
    ownerId: string,
    leaseMs: number = 30000,
    metadata?: Record<string, any>
  ): Promise<IdempotencyClaimResult> {
    if (!key) {
      throw new Error("Idempotency key is required.");
    }
    const now = Date.now();
    const leaseExpiresAt = now + leaseMs;
    const serializedMeta = metadata ? JSON.parse(JSON.stringify(metadata)) : undefined;

    if (!this.useMongo) {
      const existing = this.memoryIdempotency.get(key);
      if (existing) {
        const state: IdempotencyClaimState = existing.state || this.inferIdempotencyState(existing.data || existing);
        if (state === "COMPLETED") {
          return { status: "ALREADY_COMPLETED", record: existing.data || existing };
        }
        if (state === "AMBIGUOUS") {
          return { status: "AMBIGUOUS", record: existing.data || existing };
        }
        if (state === "FAILED_FINAL") {
          return { status: "ALREADY_FAILED", record: existing.data || existing };
        }
        if (state === "IN_PROGRESS") {
          if (typeof existing.leaseExpiresAt === "number" && existing.leaseExpiresAt > now) {
            return {
              status: "IN_PROGRESS",
              ownerId: existing.ownerId,
              leaseExpiresAt: existing.leaseExpiresAt,
            };
          }
          // Expired IN_PROGRESS claim -> transition to AMBIGUOUS, never auto-resubmit
          const ambiguousRecord = this.buildAmbiguousExpiredRecord(key, existing, now);
          this.memoryIdempotency.set(key, {
            key,
            state: "AMBIGUOUS" as IdempotencyClaimState,
            ownerId: existing.ownerId,
            metadata: existing.metadata,
            data: ambiguousRecord,
            updatedAt: now,
          });
          return { status: "AMBIGUOUS", record: ambiguousRecord };
        }
      }

      this.memoryIdempotency.set(key, {
        key,
        state: "IN_PROGRESS" as IdempotencyClaimState,
        ownerId,
        leaseExpiresAt,
        metadata: serializedMeta,
        updatedAt: now,
      });
      return { status: "CLAIMED", ownerId, leaseExpiresAt };
    }

    const db = await this.getMongoDb();
    if (db?.isInMemory && process.env.NODE_TEST_CONTEXT) {
      // Ephemeral test-only DB fallback (rejected outside NODE_TEST_CONTEXT)
      const existing = this.memoryIdempotency.get(key);
      if (existing) {
        const state: IdempotencyClaimState = existing.state || this.inferIdempotencyState(existing.data || existing);
        if (state === "COMPLETED") return { status: "ALREADY_COMPLETED", record: existing.data || existing };
        if (state === "AMBIGUOUS") return { status: "AMBIGUOUS", record: existing.data || existing };
        if (state === "FAILED_FINAL") return { status: "ALREADY_FAILED", record: existing.data || existing };
        if (state === "IN_PROGRESS") {
          if (typeof existing.leaseExpiresAt === "number" && existing.leaseExpiresAt > now) {
            return { status: "IN_PROGRESS", ownerId: existing.ownerId, leaseExpiresAt: existing.leaseExpiresAt };
          }
          const ambiguousRecord = this.buildAmbiguousExpiredRecord(key, existing, now);
          this.memoryIdempotency.set(key, {
            key,
            state: "AMBIGUOUS" as IdempotencyClaimState,
            ownerId: existing.ownerId,
            metadata: existing.metadata,
            data: ambiguousRecord,
            updatedAt: now,
          });
          return { status: "AMBIGUOUS", record: ambiguousRecord };
        }
      }
      this.memoryIdempotency.set(key, {
        key,
        state: "IN_PROGRESS" as IdempotencyClaimState,
        ownerId,
        leaseExpiresAt,
        metadata: serializedMeta,
        updatedAt: now,
      });
      return { status: "CLAIMED", ownerId, leaseExpiresAt };
    }

    await this.ensureIdempotencyUniqueIndex(db);
    const col = db.collection("coordination_idempotency");

    if (typeof col.findOneAndUpdate !== "function") {
      throw new CoordinationPersistenceUnavailableError(
        "Atomic idempotency claim requires MongoDB findOneAndUpdate support."
      );
    }

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const claimed = await col.findOneAndUpdate(
          {
            key,
            state: "FAILED_RETRYABLE",
          },
          {
            $set: {
              key,
              ownerId,
              state: "IN_PROGRESS",
              leaseExpiresAt,
              ...(serializedMeta ? { metadata: serializedMeta } : {}),
              updatedAt: now,
              timestamp: now,
            },
            $setOnInsert: {
              createdAt: new Date(now),
            },
          },
          { upsert: true, returnDocument: "after" }
        );
        const doc = claimed?.value !== undefined ? claimed.value : claimed;
        if (doc && doc.ownerId === ownerId && doc.state === "IN_PROGRESS") {
          return { status: "CLAIMED", ownerId, leaseExpiresAt };
        }
      } catch (err: any) {
        if (!this.isDuplicateKeyError(err)) {
          throw new CoordinationPersistenceUnavailableError("Unable to claim idempotency key.");
        }
      }

      let existing: any;
      try {
        existing = await col.findOne({ key });
      } catch {
        throw new CoordinationPersistenceUnavailableError("Unable to read idempotency key during claim.");
      }

      if (!existing) {
        continue;
      }

      const state: IdempotencyClaimState = existing.state || this.inferIdempotencyState(existing.data);
      if (state === "COMPLETED") {
        return { status: "ALREADY_COMPLETED", record: existing.data };
      }
      if (state === "AMBIGUOUS") {
        return { status: "AMBIGUOUS", record: existing.data };
      }
      if (state === "FAILED_FINAL") {
        return { status: "ALREADY_FAILED", record: existing.data };
      }
      if (state === "IN_PROGRESS") {
        if (typeof existing.leaseExpiresAt === "number" && existing.leaseExpiresAt > now) {
          return { status: "IN_PROGRESS", ownerId: existing.ownerId, leaseExpiresAt: existing.leaseExpiresAt };
        }
        // Expired IN_PROGRESS claim -> atomically transition to AMBIGUOUS; never auto-resubmit
        const ambiguousRecord = this.buildAmbiguousExpiredRecord(key, existing, now);
        try {
          const updated = await col.findOneAndUpdate(
            { key, state: "IN_PROGRESS", leaseExpiresAt: { $lte: now } },
            {
              $set: {
                state: "AMBIGUOUS",
                data: ambiguousRecord,
                updatedAt: now,
                timestamp: now,
              },
              $unset: { leaseExpiresAt: "" },
            },
            { returnDocument: "after" }
          );
          const updatedDoc = updated?.value !== undefined ? updated.value : updated;
          if (updatedDoc?.data) {
            return { status: "AMBIGUOUS", record: updatedDoc.data };
          }
          // If another worker finalized or transitioned it concurrently, re-read on next loop iteration
        } catch {
          throw new CoordinationPersistenceUnavailableError("Unable to transition expired idempotency claim.");
        }
      }
    }

    try {
      const existing = await col.findOne({ key });
      const state: IdempotencyClaimState = existing?.state || this.inferIdempotencyState(existing?.data);
      if (state === "COMPLETED") return { status: "ALREADY_COMPLETED", record: existing.data };
      if (state === "AMBIGUOUS") return { status: "AMBIGUOUS", record: existing.data };
      if (state === "FAILED_FINAL") return { status: "ALREADY_FAILED", record: existing.data };
      return { status: "IN_PROGRESS", ownerId: existing?.ownerId, leaseExpiresAt: existing?.leaseExpiresAt };
    } catch {
      throw new CoordinationPersistenceUnavailableError("Unable to verify idempotency key after contention.");
    }
  }

  /**
   * Atomically reclaims an AMBIGUOUS idempotency record into IN_PROGRESS for a single recovery worker.
   * Returns true only for the winning recovery worker; returns false if already reclaimed/completed.
   */
  async reclaimAmbiguousIdempotencyKey(
    key: string,
    ownerId: string,
    leaseMs = 30000
  ): Promise<boolean> {
    if (!key || !ownerId) return false;
    const now = Date.now();
    const leaseExpiresAt = now + leaseMs;

    if (!this.useMongo) {
      const existing = this.memoryIdempotency.get(key);
      if (!existing || existing.state !== "AMBIGUOUS") {
        return false;
      }
      this.memoryIdempotency.set(key, {
        ...existing,
        state: "IN_PROGRESS" as IdempotencyClaimState,
        ownerId,
        leaseExpiresAt,
        updatedAt: now,
      });
      return true;
    }

    try {
      const db = await this.getMongoDb();
      if (db?.isInMemory && process.env.NODE_TEST_CONTEXT) {
        const existing = this.memoryIdempotency.get(key);
        if (!existing || existing.state !== "AMBIGUOUS") {
          return false;
        }
        this.memoryIdempotency.set(key, {
          ...existing,
          state: "IN_PROGRESS" as IdempotencyClaimState,
          ownerId,
          leaseExpiresAt,
          updatedAt: now,
        });
        return true;
      }

      const col = db.collection("coordination_idempotency");
      const res = await col.findOneAndUpdate(
        { key, state: "AMBIGUOUS" },
        {
          $set: {
            state: "IN_PROGRESS",
            ownerId,
            leaseExpiresAt,
            updatedAt: now,
            timestamp: now,
          },
        },
        { returnDocument: "after" }
      );
      const doc = res?.value !== undefined ? res.value : res;
      return !!(doc && doc.state === "IN_PROGRESS" && doc.ownerId === ownerId);
    } catch {
      throw new CoordinationPersistenceUnavailableError("Unable to reclaim ambiguous idempotency key.");
    }
  }

  /**
   * Finalizes an owned idempotency claim with its outcome state and serialized record.
   * Throws CoordinationPersistenceUnavailableError if ownership was lost (matchedCount !== 1).
   */
  async completeIdempotencyClaim(
    key: string,
    ownerId: string,
    state: IdempotencyClaimState,
    record: any
  ): Promise<void> {
    if (!key) return;
    const now = Date.now();
    const serialized = JSON.parse(JSON.stringify(record));

    if (!this.useMongo) {
      const existing = this.memoryIdempotency.get(key);
      if (!existing || existing.state !== "IN_PROGRESS" || existing.ownerId !== ownerId) {
        throw new CoordinationPersistenceUnavailableError(
          "Idempotency claim ownership lost; cannot finalize operation."
        );
      }
      this.memoryIdempotency.set(key, {
        key,
        state,
        ownerId,
        metadata: existing.metadata,
        data: serialized,
        updatedAt: now,
      });
      return;
    }

    try {
      const db = await this.getMongoDb();
      if (db?.isInMemory && process.env.NODE_TEST_CONTEXT) {
        const existing = this.memoryIdempotency.get(key);
        if (!existing || existing.state !== "IN_PROGRESS" || existing.ownerId !== ownerId) {
          throw new CoordinationPersistenceUnavailableError(
            "Idempotency claim ownership lost; cannot finalize operation."
          );
        }
        this.memoryIdempotency.set(key, {
          key,
          state,
          ownerId,
          metadata: existing.metadata,
          data: serialized,
          updatedAt: now,
        });
        return;
      }
      const result = await db.collection("coordination_idempotency").updateOne(
        { key, ownerId, state: "IN_PROGRESS" },
        {
          $set: {
            state,
            data: serialized,
            updatedAt: now,
            timestamp: now,
          },
          $unset: { leaseExpiresAt: "" },
        }
      );
      this.assertAcknowledged(result);
      if (result?.matchedCount !== 1) {
        throw new CoordinationPersistenceUnavailableError(
          "Idempotency claim ownership lost; cannot finalize operation."
        );
      }
    } catch (err) {
      if (err instanceof CoordinationPersistenceUnavailableError) throw err;
      throw new CoordinationPersistenceUnavailableError("Unable to finalize idempotency claim.");
    }
  }

  /**
   * Saves an idempotency key and associated metadata or result persistently.
   * Protected against overwriting active (IN_PROGRESS) or terminal (COMPLETED, AMBIGUOUS, FAILED_FINAL) records.
   */
  async saveIdempotencyKey(key: string, record?: any): Promise<void> {
    if (!key) return;
    const data = record || { deliveryStatus: "DELIVERED" };
    const state = this.inferIdempotencyState(data);
    const isProtectedExisting = (existing: any): boolean => {
      if (!existing) return false;
      const existingState = existing.state || this.inferIdempotencyState(existing.data || existing);
      return (
        existingState === "IN_PROGRESS" ||
        existingState === "COMPLETED" ||
        existingState === "AMBIGUOUS" ||
        existingState === "FAILED_FINAL"
      );
    };

    if (!this.useMongo) {
      const existing = this.memoryIdempotency.get(key);
      if (isProtectedExisting(existing)) {
        return;
      }
      this.memoryIdempotency.set(key, { key, state, data, updatedAt: Date.now() });
      return;
    }

    try {
      const db = await this.getMongoDb();
      if (db?.isInMemory && process.env.NODE_TEST_CONTEXT) {
        const existing = this.memoryIdempotency.get(key);
        if (isProtectedExisting(existing)) {
          return;
        }
        this.memoryIdempotency.set(key, { key, state, data, updatedAt: Date.now() });
        return;
      }

      const col = db.collection("coordination_idempotency");
      const doc = {
        key,
        state,
        data: JSON.parse(JSON.stringify(data)),
        createdAt: new Date(),
        updatedAt: Date.now(),
        timestamp: Date.now()
      };

      if (typeof col.findOneAndUpdate === "function") {
        await this.ensureIdempotencyUniqueIndex(db);
        const result = await col.updateOne(
          { key },
          { $setOnInsert: doc },
          { upsert: true }
        );
        this.assertAcknowledged(result);
        return;
      }

      const existing = await col.findOne({ key });
      if (isProtectedExisting(existing)) {
        return;
      }
      const result = await col.updateOne(
        { key },
        { $set: doc },
        { upsert: true }
      );
      this.assertAcknowledged(result);
    } catch (err) {
      if (err instanceof CoordinationPersistenceUnavailableError) throw err;
      throw new CoordinationPersistenceUnavailableError("Unable to persist idempotency key.");
    }
  }

  /**
   * Retrieves an idempotency record if present.
   */
  async getIdempotencyKey(key: string): Promise<any | null> {
    if (!key) return null;
    if (!this.useMongo) {
      const entry = this.memoryIdempotency.get(key);
      if (!entry) return null;
      return entry.data !== undefined ? entry.data : entry;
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
   * Inserts a blood request only if `requestId` does not already exist.
   * Existing requests (including reviewed/approved/completed ones) are never overwritten.
   */
  async insertRequestIfAbsent(
    record: BloodRequestRecord
  ): Promise<{ created: boolean; record: BloodRequestRecord }> {
    const cloned = JSON.parse(JSON.stringify(record));
    if (this.useMongo) {
      try {
        const db = await this.getMongoDb();
        await this.ensureCycleIndexes(db);
        const col = db.collection("blood_requests");
        const existing = await col.findOne({ requestId: record.requestId });
        if (existing) {
          const { _id, ...rest } = existing;
          const existingRecord = rest as BloodRequestRecord;
          this.memoryRequests.set(record.requestId, existingRecord);
          return { created: false, record: JSON.parse(JSON.stringify(existingRecord)) };
        }
        try {
          const result = await col.updateOne(
            { requestId: record.requestId },
            { $setOnInsert: cloned },
            { upsert: true }
          );
          this.assertAcknowledged(result);
          if ((result?.upsertedCount ?? 0) === 1 || result?.upsertedId !== undefined) {
            this.memoryRequests.set(record.requestId, cloned);
            return { created: true, record: JSON.parse(JSON.stringify(cloned)) };
          }
        } catch (err: any) {
          if (err?.code !== 11000) throw err;
        }
        const winner = await col.findOne({ requestId: record.requestId });
        if (winner) {
          const { _id, ...rest } = winner;
          const winnerRecord = rest as BloodRequestRecord;
          this.memoryRequests.set(record.requestId, winnerRecord);
          return { created: false, record: JSON.parse(JSON.stringify(winnerRecord)) };
        }
        throw new Error("Failed to insert or read blood request.");
      } catch (err) {
        if (err instanceof CoordinationPersistenceUnavailableError) throw err;
        throw new CoordinationPersistenceUnavailableError("Unable to insert blood request.");
      }
    }

    const existing = this.memoryRequests.get(record.requestId);
    if (existing) {
      return { created: false, record: JSON.parse(JSON.stringify(existing)) };
    }
    this.memoryRequests.set(record.requestId, cloned);
    return { created: true, record: JSON.parse(JSON.stringify(cloned)) };
  }

  /**
   * Test-only helper to seed canonical patient records for cycle draft tests.
   */
  public setPatientsForTesting(patients: any[]): void {
    if (!process.env.NODE_TEST_CONTEXT) {
      throw new Error("setPatientsForTesting is restricted to automated tests.");
    }
    this.cachedPatients.clear();
    for (const p of patients) {
      if (p?.patientId) {
        this.cachedPatients.set(p.patientId, JSON.parse(JSON.stringify(p)));
      }
    }
  }

  /**
   * Reads the canonical patient record from MongoDB `patients` (or test cache when useMongo is false).
   */
  async getPatientRecord(patientId: string): Promise<any | null> {
    if (!patientId) return null;
    if (!this.useMongo) {
      const p = this.cachedPatients.get(patientId);
      return p ? JSON.parse(JSON.stringify(p)) : null;
    }

    try {
      const db = await this.getMongoDb();
      const doc = await db.collection("patients").findOne({ patientId });
      if (!doc) return null;
      const { _id, ...rest } = doc;
      return rest;
    } catch (err) {
      if (err instanceof CoordinationPersistenceUnavailableError) throw err;
      throw new CoordinationPersistenceUnavailableError("Unable to read patient record from persistent storage.");
    }
  }

  /**
   * Creates a recurring transfusion cycle, enforcing uniqueness on cycleId and
   * (patientId, organizationId, siteId, hospitalId).
   */
  async createCycle(record: TransfusionCycleRecord): Promise<TransfusionCycleRecord> {
    const cloned = JSON.parse(JSON.stringify(record)) as TransfusionCycleRecord;
    const scopeFilter = {
      patientId: record.patientId,
      organizationId: record.organizationId ?? null,
      siteId: record.siteId ?? null,
      hospitalId: record.hospitalId ?? null,
    };

    if (this.useMongo) {
      try {
        const db = await this.getMongoDb();
        await this.ensureCycleIndexes(db);
        const col = db.collection("transfusion_cycles");
        const existing = await col.findOne({
          $or: [
            { cycleId: record.cycleId },
            {
              patientId: record.patientId,
              organizationId: record.organizationId ?? undefined,
              siteId: record.siteId ?? undefined,
              hospitalId: record.hospitalId ?? undefined,
            },
          ],
        });
        if (existing) {
          throw new Error(
            existing.cycleId === record.cycleId
              ? `Transfusion cycle '${record.cycleId}' already exists`
              : `Transfusion cycle already exists for patient '${record.patientId}' in this organization/site/hospital scope`
          );
        }
        try {
          const result = await col.insertOne(cloned);
          this.assertAcknowledged(result);
        } catch (err: any) {
          if (err?.code === 11000) {
            throw new Error(
              `Transfusion cycle conflict for patient '${record.patientId}' in this organization/site/hospital scope or cycle '${record.cycleId}'`
            );
          }
          throw err;
        }
        this.memoryCycles.set(record.cycleId, cloned);
        return JSON.parse(JSON.stringify(cloned));
      } catch (err: any) {
        if (err instanceof CoordinationPersistenceUnavailableError) throw err;
        if (typeof err?.message === "string" && err.message.includes("Transfusion cycle")) throw err;
        throw new CoordinationPersistenceUnavailableError("Unable to persist transfusion cycle.");
      }
    }

    if (this.memoryCycles.has(record.cycleId)) {
      throw new Error(`Transfusion cycle '${record.cycleId}' already exists`);
    }
    for (const c of this.memoryCycles.values()) {
      const sameTuple =
        c.patientId === scopeFilter.patientId &&
        (c.organizationId ?? null) === scopeFilter.organizationId &&
        (c.siteId ?? null) === scopeFilter.siteId &&
        (c.hospitalId ?? null) === scopeFilter.hospitalId;
      if (sameTuple) {
        throw new Error(
          `Transfusion cycle already exists for patient '${record.patientId}' in this organization/site/hospital scope`
        );
      }
    }
    this.memoryCycles.set(record.cycleId, cloned);
    return JSON.parse(JSON.stringify(cloned));
  }

  async getCycle(cycleId: string): Promise<TransfusionCycleRecord | null> {
    if (!cycleId) return null;
    if (!this.useMongo) {
      const c = this.memoryCycles.get(cycleId);
      return c ? JSON.parse(JSON.stringify(c)) : null;
    }

    try {
      const db = await this.getMongoDb();
      const doc = await db.collection("transfusion_cycles").findOne({ cycleId });
      if (!doc) return null;
      const { _id, ...rest } = doc;
      return rest as TransfusionCycleRecord;
    } catch (err) {
      if (err instanceof CoordinationPersistenceUnavailableError) throw err;
      throw new CoordinationPersistenceUnavailableError("Unable to read transfusion cycle from persistent storage.");
    }
  }

  async getCycleByPatientId(patientId: string): Promise<TransfusionCycleRecord | null> {
    if (!patientId) return null;
    if (!this.useMongo) {
      for (const c of this.memoryCycles.values()) {
        if (c.patientId === patientId) return JSON.parse(JSON.stringify(c));
      }
      return null;
    }

    try {
      const db = await this.getMongoDb();
      const doc = await db.collection("transfusion_cycles").findOne({ patientId });
      if (!doc) return null;
      const { _id, ...rest } = doc;
      return rest as TransfusionCycleRecord;
    } catch (err) {
      if (err instanceof CoordinationPersistenceUnavailableError) throw err;
      throw new CoordinationPersistenceUnavailableError("Unable to read patient transfusion cycle from persistent storage.");
    }
  }

  async listCycles(
    filter: { status?: TransfusionCycleStatus; patientId?: string; dueOnOrBefore?: string } = {}
  ): Promise<TransfusionCycleRecord[]> {
    let list: TransfusionCycleRecord[];
    if (!this.useMongo) {
      list = Array.from(this.memoryCycles.values()).map((c) => JSON.parse(JSON.stringify(c)));
    } else {
      try {
        const db = await this.getMongoDb();
        const query: Record<string, any> = {};
        if (filter.status) query.status = filter.status;
        if (filter.patientId) query.patientId = filter.patientId;
        if (filter.dueOnOrBefore) query.nextTransfusionDate = { $lte: filter.dueOnOrBefore };
        const docs = await db.collection("transfusion_cycles").find(query).toArray();
        list = docs.map(({ _id, ...rest }: any) => rest as TransfusionCycleRecord);
      } catch (err) {
        if (err instanceof CoordinationPersistenceUnavailableError) throw err;
        throw new CoordinationPersistenceUnavailableError("Unable to list transfusion cycles from persistent storage.");
      }
    }

    return list.filter((c) => {
      if (filter.status && c.status !== filter.status) return false;
      if (filter.patientId && c.patientId !== filter.patientId) return false;
      if (filter.dueOnOrBefore && c.nextTransfusionDate > filter.dueOnOrBefore) return false;
      return true;
    });
  }

  async compareAndSwapCycle(
    cycleId: string,
    expectedUpdatedAt: string,
    nextRecord: TransfusionCycleRecord
  ): Promise<boolean> {
    const cloned = JSON.parse(JSON.stringify(nextRecord));
    if (this.useMongo) {
      try {
        const db = await this.getMongoDb();
        const col = db.collection("transfusion_cycles");
        if (typeof col.findOneAndUpdate === "function") {
          const res = await col.findOneAndUpdate(
            { cycleId, updatedAt: expectedUpdatedAt },
            { $set: cloned },
            { returnDocument: "after" }
          );
          const updatedDoc = res?.value !== undefined ? res.value : res;
          if (!updatedDoc) return false;
          this.memoryCycles.set(cycleId, cloned);
          return true;
        }
        const result = await col.updateOne(
          { cycleId, updatedAt: expectedUpdatedAt },
          { $set: cloned }
        );
        this.assertAcknowledged(result);
        if ((result?.matchedCount ?? 0) !== 1) return false;
        this.memoryCycles.set(cycleId, cloned);
        return true;
      } catch (err) {
        if (err instanceof CoordinationPersistenceUnavailableError) throw err;
        throw new CoordinationPersistenceUnavailableError("Unable to atomically update transfusion cycle.");
      }
    }

    const current = this.memoryCycles.get(cycleId);
    if (!current || current.updatedAt !== expectedUpdatedAt) {
      return false;
    }
    this.memoryCycles.set(cycleId, cloned);
    return true;
  }

  /**
   * Resets all internal stores and removes test persistence files.
   */
  public clear(): void {
    this.memoryRequests.clear();
    this.memoryCycles.clear();
    this.memoryAuditLogs.clear();
    this.memoryIdempotency.clear();
    this.memoryOptOuts.clear();
    this.memoryWebhookDedup.clear();
    this.cachedDonors = null;
    this.cachedPatients.clear();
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
