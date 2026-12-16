import test from "node:test";
import assert from "node:assert/strict";
import { afterEach, beforeEach } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CoordinationStore, CoordinationPersistenceUnavailableError } from "../lib/coordination/store.ts";
import { CoordinationEngine } from "../lib/coordination/engine.ts";
import { MockNotificationProvider } from "../lib/coordination/notifications/mock-provider.ts";
import { NotificationDispatcher } from "../lib/coordination/notifications/dispatcher.ts";
import {
  TransfusionCycleService,
  buildCycleDraftRequestId,
  addDaysToIsoDate,
  parseIsoDateOnly,
} from "../lib/coordination/cycles.ts";

let testDataDir;
beforeEach(() => {
  testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rakshai-b21-cycle-tests-"));
});
afterEach(() => {
  if (testDataDir) fs.rmSync(testDataDir, { recursive: true, force: true });
  testDataDir = undefined;
});

const COORD_ACTOR = {
  userId: "coord-apollo-hyd",
  role: "coordinator",
  email: "coord@apollo.test",
  organizationId: "ORG-APOLLO",
  siteId: "SITE-HYD",
};

const CANONICAL_PATIENT = {
  patientId: "PAT-THAL-01",
  firstName: "Aarav",
  lastName: "Sharma",
  bloodGroup: "B+",
  city: "Hyderabad",
  latitude: 17.385,
  longitude: 78.4867,
  hospital: "Apollo Hospitals Jubilee Hills",
  diagnosis: "Beta Thalassemia Major",
  hematologist: "Dr. Meera",
  antibodyHistory: ["Anti-K"],
  antibodyHistorySource: "coordinator_recorded",
  organizationId: "ORG-APOLLO",
  siteId: "SITE-HYD",
};

const ELIGIBLE_DONOR = {
  donorId: "DNR-HYD-B1",
  firstName: "Verified",
  lastName: "Donor",
  bloodType: "B+",
  city: "Hyderabad",
  phone: "+919876543210",
  hasConditions: "no",
  lastDonated: "2024-01-01",
  consentNotify: true,
  extendedAntigens: ["K-"],
};

function createCycleHarness() {
  const store = new CoordinationStore({ dataDir: testDataDir, useMongo: false });
  store.setPatientsForTesting([CANONICAL_PATIENT]);
  store.setDonors([ELIGIBLE_DONOR]);
  const mockProvider = new MockNotificationProvider();
  const dispatcher = new NotificationDispatcher({ provider: mockProvider, maxRetries: 1, store });
  const engine = new CoordinationEngine(store, dispatcher);
  const service = new TransfusionCycleService(store);
  return { store, engine, service, mockProvider };
}

test("B2.1.1 Cycle creation, persistence, read, update/pause, and scope preservation", async () => {
  const { service } = createCycleHarness();

  const created = await service.createCycle(
    {
      patientId: "PAT-THAL-01",
      frequencyDays: 21,
      unitsRequired: 2,
      nextTransfusionDate: "2026-12-10",
      hospitalId: "HOSP-APOLLO-HYD",
      hospitalName: "Apollo Hospitals Jubilee Hills",
      urgency: "URGENT",
      // Attempted spoofed scope fields must not override verified actor scope
      organizationId: "SPOOFED-ORG",
      siteId: "SPOOFED-SITE",
    },
    COORD_ACTOR
  );

  assert.ok(created.cycleId.startsWith("CYC-PAT-THAL-01-"));
  assert.equal(created.status, "ACTIVE");
  assert.equal(created.frequencyDays, 21);
  assert.equal(created.unitsRequired, 2);
  assert.equal(created.nextTransfusionDate, "2026-12-10");
  assert.equal(created.organizationId, "ORG-APOLLO");
  assert.equal(created.siteId, "SITE-HYD");

  const fetched = await service.getCycleByPatientId("PAT-THAL-01");
  assert.equal(fetched.cycleId, created.cycleId);

  // Cross-scope coordinator cannot pause/update
  await assert.rejects(
    () =>
      service.updateCycle(
        created.cycleId,
        { status: "PAUSED" },
        { userId: "coord-other", role: "coordinator", organizationId: "ORG-OTHER", siteId: "SITE-HYD" }
      ),
    /Unauthorized/
  );

  // Same-scope coordinator pauses cycle
  const paused = await service.updateCycle(created.cycleId, { status: "PAUSED" }, COORD_ACTOR);
  assert.equal(paused.status, "PAUSED");

  // Paused cycle is skipped during due-cycle scan
  const pausedResults = await service.draftDueCycles({ asOfDate: "2026-12-05", windowDays: 7 });
  assert.equal(pausedResults.length, 0);

  const singlePaused = await service.draftCycleById(created.cycleId, { asOfDate: "2026-12-05", windowDays: 7 });
  assert.equal(singlePaused.outcome, "SKIPPED_PAUSED");
});

test("B2.1.2 Invalid cycle data, calendar dates, and unique cycle constraints are rejected", async () => {
  const { service } = createCycleHarness();

  assert.throws(() => parseIsoDateOnly("2026-02-30"), /Invalid calendar date/);
  assert.throws(() => parseIsoDateOnly("12-10-2026"), /Expected YYYY-MM-DD/);
  assert.equal(addDaysToIsoDate("2026-12-10", 21), "2026-12-31");

  await assert.rejects(
    () =>
      service.createCycle(
        { patientId: "PAT-THAL-01", frequencyDays: 0, nextTransfusionDate: "2026-12-10" },
        COORD_ACTOR
      ),
    /Invalid frequencyDays/
  );
  await assert.rejects(
    () =>
      service.createCycle(
        { patientId: "PAT-THAL-01", frequencyDays: 21, nextTransfusionDate: "2026-02-29" },
        COORD_ACTOR
      ),
    /Invalid calendar date/
  );
  await assert.rejects(
    () =>
      service.createCycle(
        { patientId: "PAT-THAL-01", frequencyDays: 21, nextTransfusionDate: "2026-12-10" },
        { userId: "coord-unscoped", role: "coordinator" }
      ),
    /Unauthorized/
  );
  await assert.rejects(
    () =>
      service.createCycle(
        { patientId: "PAT-THAL-01", frequencyDays: 21, nextTransfusionDate: "2026-12-10" },
        { userId: "pat-1", role: "patient", organizationId: "ORG-APOLLO", siteId: "SITE-HYD" }
      ),
    /Unauthorized/
  );

  await service.createCycle(
    { patientId: "PAT-THAL-01", frequencyDays: 21, nextTransfusionDate: "2026-12-10", hospitalId: "HOSP-1" },
    COORD_ACTOR
  );

  // Unique constraint: duplicate (patientId, organizationId, siteId, hospitalId) must fail
  await assert.rejects(
    () =>
      service.createCycle(
        { patientId: "PAT-THAL-01", frequencyDays: 28, nextTransfusionDate: "2026-12-15", hospitalId: "HOSP-1" },
        COORD_ACTOR
      ),
    /already exists/
  );

  // Same patient in a different hospitalId or siteId is allowed
  const secondHospitalCycle = await service.createCycle(
    { patientId: "PAT-THAL-01", frequencyDays: 28, nextTransfusionDate: "2026-12-20", hospitalId: "HOSP-2" },
    COORD_ACTOR
  );
  assert.ok(secondHospitalCycle.cycleId.startsWith("CYC-PAT-THAL-01-"));
  const allPatientCycles = await service.listCycles({ patientId: "PAT-THAL-01" });
  assert.equal(allPatientCycles.length, 2);
});

test("B2.1.3 Draft generation resolves canonical patient, propagates scope for B1 review, advances due date, and dispatches no outreach", async () => {
  const { store, engine, service, mockProvider } = createCycleHarness();

  const cycle = await service.createCycle(
    {
      patientId: "PAT-THAL-01",
      frequencyDays: 21,
      unitsRequired: 2,
      nextTransfusionDate: "2026-12-10",
      hospitalId: "HOSP-APOLLO-HYD",
      urgency: "URGENT",
    },
    COORD_ACTOR
  );

  // Not due yet (8 days out > 7 day window)
  const notDue = await service.draftCycleById(cycle.cycleId, { asOfDate: "2026-12-02", windowDays: 7 });
  assert.equal(notDue.outcome, "SKIPPED_NOT_DUE");

  // Due within 7-day window (5 days out)
  const drafted = await service.draftDueCycles({ asOfDate: "2026-12-05", windowDays: 7 });
  assert.equal(drafted.length, 1);
  assert.equal(drafted[0].outcome, "CREATED");
  assert.equal(drafted[0].requestId, "REQ-CYCLE-PAT-THAL-01-2026-12-10");
  assert.equal(drafted[0].nextTransfusionDate, "2026-12-31");

  // Request created in CREATED status with canonical patient clinical fields and cycle scope
  const reqRecord = await store.getRequest("REQ-CYCLE-PAT-THAL-01-2026-12-10");
  assert.ok(reqRecord);
  assert.equal(reqRecord.status, "CREATED");
  assert.equal(reqRecord.organizationId, "ORG-APOLLO");
  assert.equal(reqRecord.siteId, "SITE-HYD");
  assert.equal(reqRecord.input.patientName, "Aarav Sharma");
  assert.equal(reqRecord.input.bloodGroup, "B+");
  assert.equal(reqRecord.input.city, "Hyderabad");
  assert.deepEqual(reqRecord.input.antibodyHistory, ["Anti-K"]);
  assert.equal(reqRecord.input.antibodyHistoryStatus, "recorded");
  assert.equal(reqRecord.input.targetTransfusionDate, "2026-12-10");

  // Zero outreach side effects
  assert.equal(reqRecord.notifications.length, 0);
  assert.equal(mockProvider.dispatches.length, 0);

  // Cycle metadata and nextTransfusionDate advanced from previous due date (2026-12-10 + 21 = 2026-12-31)
  const updatedCycle = await store.getCycle(cycle.cycleId);
  assert.equal(updatedCycle.nextTransfusionDate, "2026-12-31");
  assert.equal(updatedCycle.lastDraftedDueDate, "2026-12-10");
  assert.equal(updatedCycle.lastDraftRequestId, "REQ-CYCLE-PAT-THAL-01-2026-12-10");
  assert.ok(updatedCycle.lastDraftedAt);

  // B1 scope compatibility: same-scope coordinator can match & approve; cross-org coordinator is rejected
  await engine.generateMatches(reqRecord.requestId, COORD_ACTOR);
  await assert.rejects(
    () =>
      engine.coordinatorReview(reqRecord.requestId, "APPROVE", {
        userId: "coord-other",
        role: "coordinator",
        organizationId: "ORG-OTHER",
        siteId: "SITE-HYD",
      }),
    /Unauthorized/
  );
  const approved = await engine.coordinatorReview(reqRecord.requestId, "APPROVE", COORD_ACTOR);
  assert.equal(approved.status, "COORDINATOR_APPROVED");

  // Re-running draftDueCycles immediately does not create a duplicate draft
  const secondRun = await service.draftDueCycles({ asOfDate: "2026-12-06", windowDays: 7 });
  assert.equal(secondRun.length, 0);
});

test("B2.1.4 Concurrent draft attempts create at most one draft and existing reviewed/approved requests are never overwritten", async () => {
  const { store, engine, service } = createCycleHarness();

  const cycle = await service.createCycle(
    {
      patientId: "PAT-THAL-01",
      frequencyDays: 21,
      unitsRequired: 1,
      nextTransfusionDate: "2026-12-10",
    },
    COORD_ACTOR
  );

  // Concurrent draft attempts for the same due date
  const [res1, res2] = await Promise.all([
    service.draftCycleById(cycle.cycleId, { asOfDate: "2026-12-05", windowDays: 7 }),
    service.draftCycleById(cycle.cycleId, { asOfDate: "2026-12-05", windowDays: 7 }),
  ]);
  const outcomes = [res1.outcome, res2.outcome].sort();
  assert.deepEqual(outcomes, ["CREATED", "SKIPPED_CLAIMED"]);

  // Now simulate an existing already-reviewed/approved request with the same deterministic ID for the NEXT due date (2026-12-31)
  const nextReqId = buildCycleDraftRequestId("PAT-THAL-01", "2026-12-31");
  await engine.createRequest(
    {
      patientId: "PAT-THAL-01",
      patientName: "Aarav Sharma",
      bloodGroup: "B+",
      city: "Hyderabad",
      hospital: "Apollo Hospitals Jubilee Hills",
      antibodyHistoryStatus: "recorded",
      antibodyHistory: [],
    },
    COORD_ACTOR,
    nextReqId
  );
  await engine.generateMatches(nextReqId, COORD_ACTOR);
  const preApproved = await engine.coordinatorReview(nextReqId, "APPROVE", COORD_ACTOR);
  assert.equal(preApproved.status, "COORDINATOR_APPROVED");
  assert.equal(preApproved.approvedCandidateIds.length, 1);

  // When 2026-12-31 becomes due, draftCycleById preserves the existing COORDINATOR_APPROVED request untouched
  const preserveResult = await service.draftCycleById(cycle.cycleId, { asOfDate: "2026-12-26", windowDays: 7 });
  assert.equal(preserveResult.outcome, "EXISTING_PRESERVED");
  const afterPreserved = await store.getRequest(nextReqId);
  assert.equal(afterPreserved.status, "COORDINATOR_APPROVED");
  assert.deepEqual(afterPreserved.approvedCandidateIds, preApproved.approvedCandidateIds);
  assert.equal(afterPreserved.candidates.length, 1);
});

test("B2.1.5 MongoDB persistence, unique indexes, and failure recovery on transient errors", async () => {
  const collections = {
    transfusion_cycles: [],
    blood_requests: [],
    coordination_audit_logs: [],
    coordination_idempotency: [],
    patients: [JSON.parse(JSON.stringify(CANONICAL_PATIENT))],
  };
  const createdIndexes = [];
  let failPatientLookupOnce = true;

  const mockDb = {
    collection(name) {
      const list = collections[name] || (collections[name] = []);
      return {
        async createIndex(spec, opts) {
          createdIndexes.push({ name, spec, opts });
        },
        async findOne(query) {
          if (name === "patients" && failPatientLookupOnce) {
            failPatientLookupOnce = false;
            throw new Error("Simulated transient MongoDB read failure");
          }
          if (query.$or) {
            return (
              list.find((d) =>
                query.$or.some((cond) => Object.entries(cond).every(([k, v]) => d[k] === v))
              ) || null
            );
          }
          return list.find((d) => Object.entries(query).every(([k, v]) => d[k] === v)) || null;
        },
        find(query = {}) {
          const matched = list.filter((d) =>
            Object.entries(query).every(([k, v]) => {
              if (v && typeof v === "object" && "$lte" in v) {
                return d[k] <= v.$lte;
              }
              return d[k] === v;
            })
          );
          return {
            async toArray() {
              return matched;
            },
          };
        },
        async insertOne(doc) {
          if (name === "transfusion_cycles") {
            if (list.some((d) => d.cycleId === doc.cycleId || d.patientId === doc.patientId)) {
              const err = new Error("E11000 duplicate key");
              err.code = 11000;
              throw err;
            }
          }
          list.push(JSON.parse(JSON.stringify(doc)));
          return { acknowledged: true, insertedId: doc.cycleId || doc.requestId };
        },
        async updateOne(filter, update, opts = {}) {
          const idx = list.findIndex((d) => Object.entries(filter).every(([k, v]) => d[k] === v));
          if (idx >= 0) {
            if (update.$set) {
              list[idx] = { ...list[idx], ...JSON.parse(JSON.stringify(update.$set)) };
            }
            return { acknowledged: true, matchedCount: 1, upsertedCount: 0 };
          }
          if (opts.upsert) {
            const inserted = {
              ...(update.$setOnInsert ? JSON.parse(JSON.stringify(update.$setOnInsert)) : {}),
              ...(update.$set ? JSON.parse(JSON.stringify(update.$set)) : {}),
            };
            list.push(inserted);
            return { acknowledged: true, matchedCount: 0, upsertedCount: 1, upsertedId: "upserted-1" };
          }
          return { acknowledged: true, matchedCount: 0, upsertedCount: 0 };
        },
        async findOneAndUpdate(filter, update, opts = {}) {
          const matchesFilter = (doc, f) =>
            Object.entries(f).every(([k, v]) => {
              if (k === "$or" && Array.isArray(v)) {
                return v.some((cond) => matchesFilter(doc, cond));
              }
              if (v && typeof v === "object" && "$lte" in v) {
                return doc[k] <= v.$lte;
              }
              return doc[k] === v;
            });
          const idx = list.findIndex((d) => matchesFilter(d, filter));
          if (idx >= 0) {
            if (update.$set) {
              list[idx] = { ...list[idx], ...JSON.parse(JSON.stringify(update.$set)) };
            }
            return { value: list[idx] };
          }
          if (opts.upsert) {
            const inserted = {
              ...(update.$setOnInsert ? JSON.parse(JSON.stringify(update.$setOnInsert)) : {}),
              ...(update.$set ? JSON.parse(JSON.stringify(update.$set)) : {}),
            };
            if (name === "coordination_idempotency" && list.some((d) => d.key === inserted.key)) {
              const err = new Error("E11000 duplicate key error");
              err.code = 11000;
              throw err;
            }
            if (name === "blood_requests" && list.some((d) => d.requestId === inserted.requestId)) {
              const err = new Error("E11000 duplicate key error");
              err.code = 11000;
              throw err;
            }
            list.push(inserted);
            return { value: inserted };
          }
          return { value: null };
        },
      };
    },
  };

  const mongoStore = new CoordinationStore({
    dataDir: testDataDir,
    useMongo: true,
    dbProvider: async () => mockDb,
  });
  const service = new TransfusionCycleService(mongoStore);

  const cycle = await service.createCycle(
    {
      patientId: "PAT-THAL-01",
      frequencyDays: 21,
      unitsRequired: 1,
      nextTransfusionDate: "2026-12-10",
    },
    COORD_ACTOR
  );

  // Verify required unique and query indexes were created
  assert.ok(createdIndexes.some((i) => i.name === "transfusion_cycles" && i.spec.cycleId === 1 && i.opts?.unique));
  assert.ok(
    createdIndexes.some(
      (i) =>
        i.name === "transfusion_cycles" &&
        i.spec.patientId === 1 &&
        i.spec.organizationId === 1 &&
        i.spec.siteId === 1 &&
        i.spec.hospitalId === 1 &&
        i.opts?.unique
    )
  );
  assert.ok(createdIndexes.some((i) => i.name === "blood_requests" && i.spec.requestId === 1 && i.opts?.unique));

  // First draft attempt hits transient MongoDB failure -> fails closed and marks claim FAILED_RETRYABLE
  const failedRun = await service.draftDueCycles({ asOfDate: "2026-12-05", windowDays: 7 });
  assert.equal(failedRun.length, 1);
  assert.equal(failedRun[0].outcome, "FAILED");
  assert.equal(collections.blood_requests.length, 0);

  // Concurrent MongoDB draft attempts after recovery: only one wins, other is SKIPPED_CLAIMED
  const [mRes1, mRes2] = await Promise.all([
    service.draftCycleById(cycle.cycleId, { asOfDate: "2026-12-05", windowDays: 7 }),
    service.draftCycleById(cycle.cycleId, { asOfDate: "2026-12-05", windowDays: 7 }),
  ]);
  assert.deepEqual([mRes1.outcome, mRes2.outcome].sort(), ["CREATED", "SKIPPED_CLAIMED"]);
  assert.equal(collections.blood_requests.length, 1);
  const storedCycle = await mongoStore.getCycle(cycle.cycleId);
  assert.equal(storedCycle.nextTransfusionDate, "2026-12-31");
});

test("B2.1.6 Required unique index failure fails closed and crash after request insert recovers without overwriting", async () => {
  // 1. Required unique index failure on blood_requests { requestId: 1 } must fail closed
  const failingIndexDb = {
    collection(name) {
      return {
        async createIndex(spec, opts) {
          if (name === "blood_requests" && spec.requestId === 1 && opts?.unique) {
            throw new Error("E11000 duplicate key error on blood_requests.requestId");
          }
        },
        async findOne() {
          return null;
        },
      };
    },
  };
  const failingIndexStore = new CoordinationStore({
    dataDir: testDataDir,
    useMongo: true,
    dbProvider: async () => failingIndexDb,
  });
  await assert.rejects(
    () =>
      failingIndexStore.insertRequestIfAbsent({
        requestId: "REQ-DUP-INDEX",
        status: "CREATED",
        input: { patientId: "P1", patientName: "P", bloodGroup: "B+", city: "Hyd", hospital: "H" },
        candidates: [],
        approvedCandidateIds: [],
        requiredDonors: 1,
        acceptedDonorsCount: 0,
        declinedDonorsCount: 0,
        isEscalated: false,
        auditTrail: [],
        notifications: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }),
    CoordinationPersistenceUnavailableError
  );

  // 2. Crash after insertRequestIfAbsent (before cycle CAS advancement) recovers cleanly on retry
  const collections = {
    transfusion_cycles: [],
    blood_requests: [],
    coordination_audit_logs: [],
    coordination_idempotency: [],
    patients: [JSON.parse(JSON.stringify(CANONICAL_PATIENT))],
  };
  let failCycleCasOnce = true;

  const crashDb = {
    collection(name) {
      const list = collections[name] || (collections[name] = []);
      return {
        async createIndex() {},
        async findOne(query) {
          if (query.$or) {
            return (
              list.find((d) =>
                query.$or.some((cond) => Object.entries(cond).every(([k, v]) => d[k] === v))
              ) || null
            );
          }
          return list.find((d) => Object.entries(query).every(([k, v]) => d[k] === v)) || null;
        },
        async insertOne(doc) {
          list.push(JSON.parse(JSON.stringify(doc)));
          return { acknowledged: true, insertedId: doc.cycleId };
        },
        async updateOne(filter, update, opts = {}) {
          const idx = list.findIndex((d) => Object.entries(filter).every(([k, v]) => d[k] === v));
          if (idx >= 0) {
            if (update.$set) list[idx] = { ...list[idx], ...JSON.parse(JSON.stringify(update.$set)) };
            return { acknowledged: true, matchedCount: 1, upsertedCount: 0 };
          }
          if (opts.upsert) {
            const inserted = {
              ...(update.$setOnInsert ? JSON.parse(JSON.stringify(update.$setOnInsert)) : {}),
              ...(update.$set ? JSON.parse(JSON.stringify(update.$set)) : {}),
            };
            list.push(inserted);
            return { acknowledged: true, matchedCount: 0, upsertedCount: 1, upsertedId: "u1" };
          }
          return { acknowledged: true, matchedCount: 0, upsertedCount: 0 };
        },
        async findOneAndUpdate(filter, update, opts = {}) {
          if (name === "transfusion_cycles" && failCycleCasOnce) {
            failCycleCasOnce = false;
            throw new Error("Simulated crash during cycle CAS advancement");
          }
          const idx = list.findIndex((d) => Object.entries(filter).every(([k, v]) => d[k] === v));
          if (idx >= 0) {
            if (update.$set) list[idx] = { ...list[idx], ...JSON.parse(JSON.stringify(update.$set)) };
            return { value: list[idx] };
          }
          if (opts.upsert) {
            const inserted = {
              ...(update.$setOnInsert ? JSON.parse(JSON.stringify(update.$setOnInsert)) : {}),
              ...(update.$set ? JSON.parse(JSON.stringify(update.$set)) : {}),
            };
            if (name === "coordination_idempotency" && list.some((d) => d.key === inserted.key)) {
              const err = new Error("E11000 duplicate key error");
              err.code = 11000;
              throw err;
            }
            if (name === "blood_requests" && list.some((d) => d.requestId === inserted.requestId)) {
              const err = new Error("E11000 duplicate key error");
              err.code = 11000;
              throw err;
            }
            list.push(inserted);
            return { value: inserted };
          }
          return { value: null };
        },
      };
    },
  };

  const crashStore = new CoordinationStore({
    dataDir: testDataDir,
    useMongo: true,
    dbProvider: async () => crashDb,
  });
  const crashService = new TransfusionCycleService(crashStore);
  const cycle = await crashService.createCycle(
    { patientId: "PAT-THAL-01", frequencyDays: 21, unitsRequired: 1, nextTransfusionDate: "2026-12-10" },
    COORD_ACTOR
  );

  // First attempt inserts request, then crashes before advancing cycle
  await assert.rejects(
    () => crashService.draftCycleById(cycle.cycleId, { asOfDate: "2026-12-05", windowDays: 7 }),
    /Simulated crash|atomically update transfusion cycle/
  );
  assert.equal(collections.blood_requests.length, 1);
  const originalCreatedAt = collections.blood_requests[0].createdAt;
  assert.equal((await crashStore.getCycle(cycle.cycleId)).nextTransfusionDate, "2026-12-10");

  // Retry preserves existing request untouched (createdAt unchanged) and completes cycle advancement
  const retryRes = await crashService.draftCycleById(cycle.cycleId, { asOfDate: "2026-12-05", windowDays: 7 });
  assert.equal(retryRes.outcome, "EXISTING_PRESERVED");
  assert.equal(collections.blood_requests.length, 1);
  assert.equal(collections.blood_requests[0].createdAt, originalCreatedAt);
  const finalCycle = await crashStore.getCycle(cycle.cycleId);
  assert.equal(finalCycle.nextTransfusionDate, "2026-12-31");
  assert.equal(finalCycle.lastDraftedDueDate, "2026-12-10");
});

test("B2.1.7 Actual crash after request insert -> lease expiry -> AMBIGUOUS recovery and concurrent recovery workers", async () => {
  const collections = {
    transfusion_cycles: [],
    blood_requests: [],
    coordination_audit_logs: [],
    coordination_idempotency: [],
    patients: [JSON.parse(JSON.stringify(CANONICAL_PATIENT))],
  };

  const mockDb = {
    collection(name) {
      const list = collections[name] || (collections[name] = []);
      const matchesFilter = (doc, f) =>
        Object.entries(f).every(([k, v]) => {
          if (k === "$or" && Array.isArray(v)) {
            return v.some((cond) => matchesFilter(doc, cond));
          }
          if (v && typeof v === "object" && "$lte" in v) {
            return doc[k] <= v.$lte;
          }
          return doc[k] === v;
        });
      return {
        async createIndex() {},
        async findOne(query) {
          return list.find((d) => matchesFilter(d, query)) || null;
        },
        async insertOne(doc) {
          list.push(JSON.parse(JSON.stringify(doc)));
          return { acknowledged: true, insertedId: doc.cycleId };
        },
        async updateOne(filter, update, opts = {}) {
          const idx = list.findIndex((d) => matchesFilter(d, filter));
          if (idx >= 0) {
            if (update.$set) list[idx] = { ...list[idx], ...JSON.parse(JSON.stringify(update.$set)) };
            return { acknowledged: true, matchedCount: 1, upsertedCount: 0 };
          }
          if (opts.upsert) {
            const inserted = {
              ...(update.$setOnInsert ? JSON.parse(JSON.stringify(update.$setOnInsert)) : {}),
              ...(update.$set ? JSON.parse(JSON.stringify(update.$set)) : {}),
            };
            list.push(inserted);
            return { acknowledged: true, matchedCount: 0, upsertedCount: 1, upsertedId: "u1" };
          }
          return { acknowledged: true, matchedCount: 0, upsertedCount: 0 };
        },
        async findOneAndUpdate(filter, update, opts = {}) {
          const idx = list.findIndex((d) => matchesFilter(d, filter));
          if (idx >= 0) {
            if (update.$set) list[idx] = { ...list[idx], ...JSON.parse(JSON.stringify(update.$set)) };
            if (update.$unset) {
              for (const k of Object.keys(update.$unset)) delete list[idx][k];
            }
            return { value: list[idx] };
          }
          if (opts.upsert) {
            const inserted = {
              ...(update.$setOnInsert ? JSON.parse(JSON.stringify(update.$setOnInsert)) : {}),
              ...(update.$set ? JSON.parse(JSON.stringify(update.$set)) : {}),
            };
            if (name === "coordination_idempotency" && list.some((d) => d.key === inserted.key)) {
              const err = new Error("E11000 duplicate key error");
              err.code = 11000;
              throw err;
            }
            list.push(inserted);
            return { value: inserted };
          }
          return { value: null };
        },
      };
    },
  };

  const store = new CoordinationStore({
    dataDir: testDataDir,
    useMongo: true,
    dbProvider: async () => mockDb,
  });
  const engine = new CoordinationEngine(store);
  const service = new TransfusionCycleService(store);

  const cycle = await service.createCycle(
    { patientId: "PAT-THAL-01", frequencyDays: 21, unitsRequired: 1, nextTransfusionDate: "2026-12-10" },
    COORD_ACTOR
  );

  // Step 1: Worker A claims idempotency key
  const claimKey = `CYCLE-DRAFT:${cycle.cycleId}:2026-12-10`;
  const workerAClaim = await store.claimIdempotencyKey(claimKey, "worker-A", 30000, {
    cycleId: cycle.cycleId,
    patientId: cycle.patientId,
    dueDate: "2026-12-10",
  });
  assert.equal(workerAClaim.status, "CLAIMED");

  // Step 2: Worker A inserts deterministic draft request (and simulate it was already reviewed/approved before recovery!)
  const draftId = buildCycleDraftRequestId("PAT-THAL-01", "2026-12-10");
  await store.insertRequestIfAbsent({
    requestId: draftId,
    status: "COORDINATOR_APPROVED",
    organizationId: "ORG-APOLLO",
    orgId: "ORG-APOLLO",
    siteId: "SITE-HYD",
    input: {
      patientId: "PAT-THAL-01",
      patientName: "Aarav Sharma",
      bloodGroup: "B+",
      city: "Hyderabad",
      hospital: "Apollo Hospitals Jubilee Hills",
      targetTransfusionDate: "2026-12-10",
    },
    candidates: [{ donorId: "DNR-1", donorName: "D", bloodGroup: "B+", city: "Hyd", distanceKm: 1, isAboCompatible: true, isAntigenCompatible: true, alloimmunizationRisk: "LOW", compositeScore: 90, daysSinceLastDonation: 120, activityStatus: "ACTIVE", selectedForOutreach: true, responseStatus: "PENDING" }],
    backupCandidates: [],
    approvedCandidateIds: ["DNR-1"],
    requiredDonors: 1,
    acceptedDonorsCount: 0,
    declinedDonorsCount: 0,
    isEscalated: false,
    auditTrail: [
      {
        eventId: `EVT-REQUEST-CREATED-${draftId}`,
        timestamp: new Date().toISOString(),
        fromStatus: "CREATED",
        toStatus: "CREATED",
        action: "REQUEST_CREATED",
        actorRole: "system",
        actorId: "cron-transfusion-cycles",
        metadata: { requestId: draftId, cycleId: cycle.cycleId, dueDate: "2026-12-10" },
      },
    ],
    notifications: [],
    createdAt: "2026-12-05T00:00:00.000Z",
    updatedAt: "2026-12-05T00:00:00.000Z",
  });

  // Step 3 & 4: Worker A crashes before cycle CAS advancement, and claim lease expires
  collections.coordination_idempotency[0].leaseExpiresAt = Date.now() - 1000;

  // Step 5: Two concurrent recovery workers (Worker B1 and Worker B2) retry after lease expiry -> AMBIGUOUS
  const [rec1, rec2] = await Promise.all([
    service.draftCycleById(cycle.cycleId, { asOfDate: "2026-12-05", windowDays: 7 }),
    service.draftCycleById(cycle.cycleId, { asOfDate: "2026-12-05", windowDays: 7 }),
  ]);

  assert.deepEqual([rec1.outcome, rec2.outcome].sort(), ["EXISTING_PRESERVED", "SKIPPED_CLAIMED"]);
  assert.equal(collections.blood_requests.length, 1);

  // Existing approved request was never overwritten
  const preservedReq = await store.getRequest(draftId);
  assert.equal(preservedReq.status, "COORDINATOR_APPROVED");
  assert.deepEqual(preservedReq.approvedCandidateIds, ["DNR-1"]);

  // Cycle was safely advanced and idempotency claim finalized as COMPLETED
  const recoveredCycle = await store.getCycle(cycle.cycleId);
  assert.equal(recoveredCycle.nextTransfusionDate, "2026-12-31");
  assert.equal(recoveredCycle.lastDraftedDueDate, "2026-12-10");
  assert.equal(recoveredCycle.lastDraftRequestId, draftId);
  assert.equal(collections.coordination_idempotency[0].state, "COMPLETED");

  // Also verify: if AMBIGUOUS claim has NO existing draft request, cycle is NEVER advanced
  const noDraftCycle = await service.createCycle(
    { patientId: "PAT-NO-DRAFT", frequencyDays: 21, unitsRequired: 1, nextTransfusionDate: "2026-12-10", hospitalId: "H-NODRAFT" },
    COORD_ACTOR
  );
  const noDraftClaimKey = `CYCLE-DRAFT:${noDraftCycle.cycleId}:2026-12-10`;
  await store.claimIdempotencyKey(noDraftClaimKey, "worker-crashed-early", 30000);
  const idempDoc = collections.coordination_idempotency.find((d) => d.key === noDraftClaimKey);
  idempDoc.leaseExpiresAt = Date.now() - 1000;

  const noDraftRes = await service.draftCycleById(noDraftCycle.cycleId, { asOfDate: "2026-12-05", windowDays: 7 });
  assert.equal(noDraftRes.outcome, "SKIPPED_CLAIMED");
  assert.equal((await store.getCycle(noDraftCycle.cycleId)).nextTransfusionDate, "2026-12-10");
  assert.ok(engine);
});

test("B2.1.8 Compound uniqueness with missing/null optional scope fields allows distinct scopes and rejects duplicates", async () => {
  const { service } = createCycleHarness();

  // 1. Org-scoped coordinator without siteId and without hospitalId
  const orgOnlyActor = { userId: "coord-org", role: "coordinator", organizationId: "ORG-APOLLO" };
  const c1 = await service.createCycle(
    { patientId: "PAT-THAL-01", frequencyDays: 21, nextTransfusionDate: "2026-12-10" },
    orgOnlyActor
  );
  assert.equal(c1.siteId, undefined);
  assert.equal(c1.hospitalId, undefined);

  // Duplicate with same (patientId, ORG-APOLLO, missing siteId, missing/null hospitalId) -> rejected
  await assert.rejects(
    () =>
      service.createCycle(
        { patientId: "PAT-THAL-01", frequencyDays: 28, nextTransfusionDate: "2026-12-15", hospitalId: null },
        orgOnlyActor
      ),
    /already exists/
  );

  // 2. Same patientId with siteId added (hospitalId still omitted) -> allowed
  const c2 = await service.createCycle(
    { patientId: "PAT-THAL-01", frequencyDays: 21, nextTransfusionDate: "2026-12-12" },
    { userId: "coord-site", role: "coordinator", organizationId: "ORG-APOLLO", siteId: "SITE-HYD" }
  );
  assert.equal(c2.siteId, "SITE-HYD");

  // 3. Same patientId + org + site with explicit hospitalId -> allowed
  const c3 = await service.createCycle(
    { patientId: "PAT-THAL-01", frequencyDays: 21, nextTransfusionDate: "2026-12-14", hospitalId: "HOSP-1" },
    { userId: "coord-site", role: "coordinator", organizationId: "ORG-APOLLO", siteId: "SITE-HYD" }
  );
  assert.equal(c3.hospitalId, "HOSP-1");

  const all = await service.listCycles({ patientId: "PAT-THAL-01" });
  assert.equal(all.length, 3);
});

test("B2.1.9 AMBIGUOUS recovery fails closed when existing deterministic request has missing or mismatched cycleId", async () => {
  const collections = {
    transfusion_cycles: [],
    blood_requests: [],
    coordination_audit_logs: [],
    coordination_idempotency: [],
    patients: [JSON.parse(JSON.stringify(CANONICAL_PATIENT))],
  };

  const mockDb = {
    collection(name) {
      const list = collections[name] || (collections[name] = []);
      const matchesFilter = (doc, f) =>
        Object.entries(f).every(([k, v]) => {
          if (k === "$or" && Array.isArray(v)) return v.some((cond) => matchesFilter(doc, cond));
          if (v && typeof v === "object" && "$lte" in v) return doc[k] <= v.$lte;
          return doc[k] === v;
        });
      return {
        async createIndex() {},
        async findOne(query) {
          return list.find((d) => matchesFilter(d, query)) || null;
        },
        async insertOne(doc) {
          list.push(JSON.parse(JSON.stringify(doc)));
          return { acknowledged: true, insertedId: doc.cycleId };
        },
        async updateOne(filter, update, opts = {}) {
          const idx = list.findIndex((d) => matchesFilter(d, filter));
          if (idx >= 0) {
            if (update.$set) list[idx] = { ...list[idx], ...JSON.parse(JSON.stringify(update.$set)) };
            return { acknowledged: true, matchedCount: 1, upsertedCount: 0 };
          }
          if (opts.upsert) {
            const inserted = {
              ...(update.$setOnInsert ? JSON.parse(JSON.stringify(update.$setOnInsert)) : {}),
              ...(update.$set ? JSON.parse(JSON.stringify(update.$set)) : {}),
            };
            list.push(inserted);
            return { acknowledged: true, matchedCount: 0, upsertedCount: 1, upsertedId: "u1" };
          }
          return { acknowledged: true, matchedCount: 0, upsertedCount: 0 };
        },
        async findOneAndUpdate(filter, update, opts = {}) {
          const idx = list.findIndex((d) => matchesFilter(d, filter));
          if (idx >= 0) {
            if (update.$set) list[idx] = { ...list[idx], ...JSON.parse(JSON.stringify(update.$set)) };
            if (update.$unset) {
              for (const k of Object.keys(update.$unset)) delete list[idx][k];
            }
            return { value: list[idx] };
          }
          if (opts.upsert) {
            const inserted = {
              ...(update.$setOnInsert ? JSON.parse(JSON.stringify(update.$setOnInsert)) : {}),
              ...(update.$set ? JSON.parse(JSON.stringify(update.$set)) : {}),
            };
            if (name === "coordination_idempotency" && list.some((d) => d.key === inserted.key)) {
              const err = new Error("E11000 duplicate key error");
              err.code = 11000;
              throw err;
            }
            list.push(inserted);
            return { value: inserted };
          }
          return { value: null };
        },
      };
    },
  };

  const store = new CoordinationStore({ dataDir: testDataDir, useMongo: true, dbProvider: async () => mockDb });
  const service = new TransfusionCycleService(store);

  // Case 1: Existing deterministic request with matching patientId, dueDate, and scope, but MISSING cycleId metadata
  const cycleMissingMeta = await service.createCycle(
    { patientId: "PAT-THAL-01", frequencyDays: 21, nextTransfusionDate: "2026-12-10", hospitalId: "HOSP-1" },
    COORD_ACTOR
  );
  const reqId1 = buildCycleDraftRequestId("PAT-THAL-01", "2026-12-10");
  await store.insertRequestIfAbsent({
    requestId: reqId1,
    status: "COORDINATOR_APPROVED",
    organizationId: "ORG-APOLLO",
    orgId: "ORG-APOLLO",
    siteId: "SITE-HYD",
    input: {
      patientId: "PAT-THAL-01",
      patientName: "Aarav Sharma",
      bloodGroup: "B+",
      city: "Hyderabad",
      hospital: "Apollo Hospitals Jubilee Hills",
      targetTransfusionDate: "2026-12-10",
    },
    candidates: [],
    backupCandidates: [],
    approvedCandidateIds: [],
    requiredDonors: 1,
    acceptedDonorsCount: 0,
    declinedDonorsCount: 0,
    isEscalated: false,
    auditTrail: [
      {
        eventId: `EVT-NO-CYCLE-${reqId1}`,
        timestamp: new Date().toISOString(),
        fromStatus: "CREATED",
        toStatus: "CREATED",
        action: "REQUEST_CREATED",
        actorRole: "patient",
        actorId: "PAT-THAL-01",
        metadata: { requestId: reqId1 }, // Missing cycleId!
      },
    ],
    notifications: [],
    createdAt: "2026-12-05T00:00:00.000Z",
    updatedAt: "2026-12-05T00:00:00.000Z",
  });

  const claimKey1 = `CYCLE-DRAFT:${cycleMissingMeta.cycleId}:2026-12-10`;
  await store.claimIdempotencyKey(claimKey1, "worker-crashed", 30000);
  collections.coordination_idempotency.find((d) => d.key === claimKey1).leaseExpiresAt = Date.now() - 1000;

  const resMissing = await service.draftCycleById(cycleMissingMeta.cycleId, { asOfDate: "2026-12-05", windowDays: 7 });
  assert.equal(resMissing.outcome, "SKIPPED_CLAIMED");
  assert.equal((await store.getCycle(cycleMissingMeta.cycleId)).nextTransfusionDate, "2026-12-10");
  assert.equal(collections.coordination_idempotency.find((d) => d.key === claimKey1).state, "AMBIGUOUS");
  assert.equal((await store.getRequest(reqId1)).status, "COORDINATOR_APPROVED");

  // Case 2: Existing deterministic request with MISMATCHED cycleId metadata
  const cycleMismatch = await service.createCycle(
    { patientId: "PAT-THAL-01", frequencyDays: 21, nextTransfusionDate: "2026-12-10", hospitalId: "HOSP-2" },
    COORD_ACTOR
  );
  collections.blood_requests[0].auditTrail[0].metadata.cycleId = "CYC-DIFFERENT-CYCLE";
  const claimKey2 = `CYCLE-DRAFT:${cycleMismatch.cycleId}:2026-12-10`;
  await store.claimIdempotencyKey(claimKey2, "worker-crashed-2", 30000);
  collections.coordination_idempotency.find((d) => d.key === claimKey2).leaseExpiresAt = Date.now() - 1000;

  const resMismatch = await service.draftCycleById(cycleMismatch.cycleId, { asOfDate: "2026-12-05", windowDays: 7 });
  assert.equal(resMismatch.outcome, "SKIPPED_CLAIMED");
  assert.equal((await store.getCycle(cycleMismatch.cycleId)).nextTransfusionDate, "2026-12-10");
  assert.equal(collections.coordination_idempotency.find((d) => d.key === claimKey2).state, "AMBIGUOUS");
});

test("B2.1.10 AMBIGUOUS recovery verifies hospitalId when cycle has hospitalId and no hospitalName", async () => {
  const collections = {
    transfusion_cycles: [],
    blood_requests: [],
    coordination_audit_logs: [],
    coordination_idempotency: [],
    patients: [JSON.parse(JSON.stringify(CANONICAL_PATIENT))],
  };

  const mockDb = {
    collection(name) {
      const list = collections[name] || (collections[name] = []);
      const matchesFilter = (doc, f) =>
        Object.entries(f).every(([k, v]) => {
          if (k === "$or" && Array.isArray(v)) return v.some((cond) => matchesFilter(doc, cond));
          if (v && typeof v === "object" && "$lte" in v) return doc[k] <= v.$lte;
          return doc[k] === v;
        });
      return {
        async createIndex() {},
        async findOne(query) {
          return list.find((d) => matchesFilter(d, query)) || null;
        },
        async insertOne(doc) {
          list.push(JSON.parse(JSON.stringify(doc)));
          return { acknowledged: true, insertedId: doc.cycleId };
        },
        async updateOne(filter, update, opts = {}) {
          const idx = list.findIndex((d) => matchesFilter(d, filter));
          if (idx >= 0) {
            if (update.$set) list[idx] = { ...list[idx], ...JSON.parse(JSON.stringify(update.$set)) };
            return { acknowledged: true, matchedCount: 1, upsertedCount: 0 };
          }
          if (opts.upsert) {
            const inserted = {
              ...(update.$setOnInsert ? JSON.parse(JSON.stringify(update.$setOnInsert)) : {}),
              ...(update.$set ? JSON.parse(JSON.stringify(update.$set)) : {}),
            };
            list.push(inserted);
            return { acknowledged: true, matchedCount: 0, upsertedCount: 1, upsertedId: "u1" };
          }
          return { acknowledged: true, matchedCount: 0, upsertedCount: 0 };
        },
        async findOneAndUpdate(filter, update, opts = {}) {
          const idx = list.findIndex((d) => matchesFilter(d, filter));
          if (idx >= 0) {
            if (update.$set) list[idx] = { ...list[idx], ...JSON.parse(JSON.stringify(update.$set)) };
            return { value: list[idx] };
          }
          if (opts.upsert) {
            const inserted = {
              ...(update.$setOnInsert ? JSON.parse(JSON.stringify(update.$setOnInsert)) : {}),
              ...(update.$set ? JSON.parse(JSON.stringify(update.$set)) : {}),
            };
            if (name === "coordination_idempotency" && list.some((d) => d.key === inserted.key)) {
              const err = new Error("E11000 duplicate key error");
              err.code = 11000;
              throw err;
            }
            list.push(inserted);
            return { value: inserted };
          }
          return { value: null };
        },
      };
    },
  };

  const store = new CoordinationStore({ dataDir: testDataDir, useMongo: true, dbProvider: async () => mockDb });
  const service = new TransfusionCycleService(store);

  const cycle = await service.createCycle(
    { patientId: "PAT-THAL-01", frequencyDays: 21, nextTransfusionDate: "2026-12-10", hospitalId: "HOSP-APOLLO-HYD" },
    COORD_ACTOR
  );
  assert.equal(cycle.hospitalName, undefined);

  const reqId = buildCycleDraftRequestId("PAT-THAL-01", "2026-12-10");
  await store.insertRequestIfAbsent({
    requestId: reqId,
    status: "COORDINATOR_APPROVED",
    organizationId: "ORG-APOLLO",
    orgId: "ORG-APOLLO",
    siteId: "SITE-HYD",
    input: {
      patientId: "PAT-THAL-01",
      patientName: "Aarav Sharma",
      bloodGroup: "B+",
      city: "Hyderabad",
      hospital: "Apollo Hospitals Jubilee Hills",
      targetTransfusionDate: "2026-12-10",
    },
    candidates: [],
    backupCandidates: [],
    approvedCandidateIds: [],
    requiredDonors: 1,
    acceptedDonorsCount: 0,
    declinedDonorsCount: 0,
    isEscalated: false,
    auditTrail: [
      {
        eventId: `EVT-REQUEST-CREATED-${reqId}`,
        timestamp: new Date().toISOString(),
        fromStatus: "CREATED",
        toStatus: "CREATED",
        action: "REQUEST_CREATED",
        actorRole: "system",
        actorId: "cron-transfusion-cycles",
        metadata: { requestId: reqId, cycleId: cycle.cycleId, hospitalId: "HOSP-WRONG" },
      },
    ],
    notifications: [],
    createdAt: "2026-12-05T00:00:00.000Z",
    updatedAt: "2026-12-05T00:00:00.000Z",
  });

  // Mismatched hospitalId -> fails closed
  const claimKey = `CYCLE-DRAFT:${cycle.cycleId}:2026-12-10`;
  await store.claimIdempotencyKey(claimKey, "worker-crashed", 30000);
  collections.coordination_idempotency[0].leaseExpiresAt = Date.now() - 1000;

  const resWrongHosp = await service.draftCycleById(cycle.cycleId, { asOfDate: "2026-12-05", windowDays: 7 });
  assert.equal(resWrongHosp.outcome, "SKIPPED_CLAIMED");
  assert.equal((await store.getCycle(cycle.cycleId)).nextTransfusionDate, "2026-12-10");
  assert.equal(collections.coordination_idempotency[0].state, "AMBIGUOUS");

  // Matching hospitalId -> recovers cleanly and preserves COORDINATOR_APPROVED state
  collections.blood_requests[0].auditTrail[0].metadata.hospitalId = "HOSP-APOLLO-HYD";
  const resOk = await service.draftCycleById(cycle.cycleId, { asOfDate: "2026-12-05", windowDays: 7 });
  assert.equal(resOk.outcome, "EXISTING_PRESERVED");
  assert.equal((await store.getCycle(cycle.cycleId)).nextTransfusionDate, "2026-12-31");
  assert.equal((await store.getRequest(reqId)).status, "COORDINATOR_APPROVED");
  assert.equal(collections.coordination_idempotency[0].state, "COMPLETED");
});
