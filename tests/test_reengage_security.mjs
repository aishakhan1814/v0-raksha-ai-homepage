import test, { afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { POST as reengagePost } from "../app/api/outreach/reengage/route.ts";
import { signJWT, JWT_SECRET } from "../lib/auth.ts";
import { getPersistentDb } from "../lib/mongodb.ts";
import { CoordinationEngine, setCoordinationEngineForTesting } from "../lib/coordination/engine.ts";
import { CoordinationStore, CoordinationPersistenceUnavailableError } from "../lib/coordination/store.ts";
import { NotificationDispatcher } from "../lib/coordination/notifications/dispatcher.ts";
import { MockNotificationProvider } from "../lib/coordination/notifications/mock-provider.ts";

let dataDir;
let mockProvider;
let store;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rakshai-reengage-test-"));
  store = new CoordinationStore({ dataDir, useMongo: false });
  mockProvider = new MockNotificationProvider();
  const dispatcher = new NotificationDispatcher({
    provider: mockProvider,
    maxRetries: 1,
    initialBackoffMs: 1,
    store,
  });
  setCoordinationEngineForTesting(new CoordinationEngine(store, dispatcher));
});

afterEach(() => {
  setCoordinationEngineForTesting(null);
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  dataDir = undefined;
});

function postReengage(body, token, extraHeaders = {}) {
  return reengagePost(
    new Request("http://localhost/api/outreach/reengage", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...extraHeaders,
      },
      body: JSON.stringify(body),
    })
  );
}

async function seedScopedCoordinator(db, suffix, orgId = "APOLLO-HYD", siteId = null) {
  const coordinatorId = `COORD-SCOPE-${suffix}`;
  const email = `coord.${suffix}@raksha.ai`;
  await db.collection("coordinators").insertOne({
    coordinatorId,
    email,
    role: "coordinator",
    ...(orgId ? { orgId } : {}),
    ...(siteId ? { siteId } : {}),
  });
  return signJWT({ userId: coordinatorId, email, role: "coordinator" }, JWT_SECRET);
}

test("1. Unauthorized and non-coordinator requests are rejected", async () => {
  const unauth = await postReengage({ name: "Any Donor", role: "donor" });
  assert.equal(unauth.status, 401);

  const patientToken = signJWT({ userId: "PAT-001", role: "patient" }, JWT_SECRET);
  const patientRes = await postReengage({ name: "Any Donor", role: "donor" }, patientToken);
  assert.equal(patientRes.status, 403);

  const donorToken = signJWT({ userId: "DNR-001", role: "donor" }, JWT_SECRET);
  const donorRes = await postReengage({ name: "Any Donor", role: "donor" }, donorToken);
  assert.equal(donorRes.status, 403);

  assert.equal(mockProvider.dispatches.length, 0);
});

test("2. Fail-closed coordinator scope: rejects missing recipient scope, missing coordinator scope, and mismatched scope", async () => {
  const db = await getPersistentDb();
  const suffix = Date.now();

  const apolloCoordToken = await seedScopedCoordinator(db, `apollo-${suffix}`, "APOLLO-HYD");
  const unscopedCoordToken = await seedScopedCoordinator(db, `unscoped-${suffix}`, null);
  const otherCoordToken = await seedScopedCoordinator(db, `other-${suffix}`, "OTHER-HOSPITAL");

  const unscopedDonorId = `RKD-UNSCOPED-${suffix}`;
  await db.collection("donors").insertOne({
    donorId: unscopedDonorId,
    firstName: "Unscoped",
    lastName: "Donor",
    phone: "+919876500101",
    consentNotify: true,
  });

  const apolloDonorId = `RKD-APOLLO-${suffix}`;
  await db.collection("donors").insertOne({
    donorId: apolloDonorId,
    firstName: "Apollo",
    lastName: "Donor",
    phone: "+919876500102",
    consentNotify: true,
    orgId: "APOLLO-HYD",
  });

  // Missing recipient scope -> 403
  const missingRecipScope = await postReengage({ donorId: unscopedDonorId, role: "donor" }, apolloCoordToken);
  assert.equal(missingRecipScope.status, 403);

  // Missing coordinator scope -> 403
  const missingCoordScope = await postReengage({ donorId: apolloDonorId, role: "donor" }, unscopedCoordToken);
  assert.equal(missingCoordScope.status, 403);

  // Mismatched scope -> 403
  const mismatchedScope = await postReengage({ donorId: apolloDonorId, role: "donor" }, otherCoordToken);
  assert.equal(mismatchedScope.status, 403);

  assert.equal(mockProvider.dispatches.length, 0);

  // Valid matching scope -> 200
  const validScope = await postReengage({ donorId: apolloDonorId, role: "donor" }, apolloCoordToken);
  assert.equal(validScope.status, 200);
  assert.equal(mockProvider.dispatches.length, 1);
});

test("3. Eligible donor re-engagement uses canonical persisted name, masks PII, and does not mutate inactive_users", async () => {
  const prevFlag = process.env.ENABLE_LIVE_NOTIFICATIONS;
  delete process.env.ENABLE_LIVE_NOTIFICATIONS;
  try {
    const db = await getPersistentDb();
    const suffix = Date.now();
    const coordToken = await seedScopedCoordinator(db, `elig-${suffix}`, "APOLLO-HYD");
    const donorId = `RKD-REENG-${suffix}`;
    await db.collection("donors").insertOne({
      donorId,
      firstName: "Canonical",
      lastName: "Donor",
      phone: "+919876500111",
      email: "eligible@example.test",
      consentNotify: true,
      orgId: "APOLLO-HYD",
    });
    await db.collection("inactive_users").insertOne({
      name: "Canonical Donor",
      lastActive: "100 days ago",
      reason: "Inactive",
    });

    const res = await postReengage(
      { name: "Spoofed Body Name", donorId, role: "donor", reason: "90-day reminder" },
      coordToken
    );
    assert.equal(res.status, 200);
    const data = await res.json();

    assert.equal(data.success, true);
    assert.equal(data.recipient, "Canonical Donor");
    assert.match(data.message, /Hello Canonical Donor/);
    assert.ok(!data.message.includes("Spoofed Body Name"));
    assert.equal(data.liveNotificationsEnabled, false);
    assert.equal(data.provider, "mock_provider");
    assert.ok(!String(data.phone).includes("9876500111"));
    assert.equal(data.email, undefined);

    const inactiveDoc = await db.collection("inactive_users").findOne({ name: "Canonical Donor" });
    assert.equal(inactiveDoc.lastActive, "100 days ago");
  } finally {
    if (prevFlag === undefined) delete process.env.ENABLE_LIVE_NOTIFICATIONS;
    else process.env.ENABLE_LIVE_NOTIFICATIONS = prevFlag;
  }
});

test("4. Donor opt-out and missing donor consentNotify block outreach", async () => {
  const db = await getPersistentDb();
  const suffix = Date.now();
  const coordToken = await seedScopedCoordinator(db, `consent-${suffix}`, "APOLLO-HYD");

  const noConsentId = `RKD-NOCONSENT-${suffix}`;
  await db.collection("donors").insertOne({
    donorId: noConsentId,
    firstName: "NoConsent",
    lastName: "Donor",
    phone: "+919876500221",
    consentNotify: false,
    orgId: "APOLLO-HYD",
  });
  const noConsentRes = await postReengage({ donorId: noConsentId, role: "donor" }, coordToken);
  assert.equal(noConsentRes.status, 403);

  const optOutId = `RKD-OPTOUT-${suffix}`;
  const phone = "+919876500222";
  await db.collection("donors").insertOne({
    donorId: optOutId,
    firstName: "OptedOut",
    lastName: "Donor",
    phone,
    consentNotify: true,
    orgId: "APOLLO-HYD",
  });
  await store.saveDonorOptOut({
    donorId: optOutId,
    phoneNormalized: phone,
    phoneMasked: "+91 98*** **222",
    optedOutAt: new Date().toISOString(),
    channel: "SMS",
    reason: "STOP",
  });

  const optOutRes = await postReengage({ donorId: optOutId, role: "donor" }, coordToken);
  assert.equal(optOutRes.status, 403);
  assert.match((await optOutRes.json()).error, /opted out/i);
  assert.equal(mockProvider.dispatches.length, 0);
});

test("5. Patient outreach remains fail-closed based on actual persisted consent1/consent2 schema", async () => {
  const db = await getPersistentDb();
  const suffix = Date.now();
  const coordToken = await seedScopedCoordinator(db, `pat-${suffix}`, "APOLLO-HYD");

  const patId = `PAT-REAL-${suffix}`;
  await db.collection("patients").insertOne({
    patientId: patId,
    firstName: "Real",
    lastName: "Patient",
    phone: "+919876500441",
    consent1: true,
    consent2: true,
    notif: ["sms", "whatsapp"],
    orgId: "APOLLO-HYD",
  });

  const blocked = await postReengage({ patientId: patId, role: "patient" }, coordToken);
  assert.equal(blocked.status, 403);
  assert.match((await blocked.json()).error, /not implemented/i);
  assert.equal(mockProvider.dispatches.length, 0);
});

test("6. Idempotency scopes keys per recipient (no cross-recipient collision), deduplicates retries, and rejects invalid keys", async () => {
  const db = await getPersistentDb();
  const suffix = Date.now();
  const coordToken = await seedScopedCoordinator(db, `idemp-${suffix}`, "APOLLO-HYD");

  const donorA = `RKD-IDEMP-A-${suffix}`;
  const donorB = `RKD-IDEMP-B-${suffix}`;
  await db.collection("donors").insertOne({
    donorId: donorA,
    firstName: "Donor",
    lastName: "Alpha",
    phone: "+919876500661",
    consentNotify: true,
    orgId: "APOLLO-HYD",
  });
  await db.collection("donors").insertOne({
    donorId: donorB,
    firstName: "Donor",
    lastName: "Beta",
    phone: "+919876500662",
    consentNotify: true,
    orgId: "APOLLO-HYD",
  });

  // Invalid caller key -> 400
  const invalidKeyRes = await postReengage(
    { donorId: donorA, role: "donor" },
    coordToken,
    { "x-idempotency-key": "bad key with spaces!" }
  );
  assert.equal(invalidKeyRes.status, 400);

  const sharedCallerKey = `batch-key-${suffix}`;

  // Dispatch to Donor A
  const firstA = await postReengage({ donorId: donorA, role: "donor" }, coordToken, {
    "x-idempotency-key": sharedCallerKey,
  });
  assert.equal(firstA.status, 200);
  assert.equal((await firstA.json()).idempotencyKey, `REENGAGE:${donorA}:${sharedCallerKey}`);

  // Retry same operation for Donor A -> idempotent, no duplicate dispatch
  const retryA = await postReengage({ donorId: donorA, role: "donor" }, coordToken, {
    "x-idempotency-key": sharedCallerKey,
  });
  assert.equal(retryA.status, 200);
  assert.equal(mockProvider.dispatches.length, 1);

  // Same caller key for Donor B -> scoped to Donor B, MUST NOT collide with Donor A
  const firstB = await postReengage({ donorId: donorB, role: "donor" }, coordToken, {
    "x-idempotency-key": sharedCallerKey,
  });
  assert.equal(firstB.status, 200);
  assert.equal((await firstB.json()).idempotencyKey, `REENGAGE:${donorB}:${sharedCallerKey}`);
  assert.equal(mockProvider.dispatches.length, 2);

  // New follow-up for Donor A with a new key -> dispatches cleanly
  const followupA = await postReengage({ donorId: donorA, role: "donor" }, coordToken, {
    "x-idempotency-key": `${sharedCallerKey}-followup`,
  });
  assert.equal(followupA.status, 200);
  assert.equal(mockProvider.dispatches.length, 3);
});

test("7. Missing recipient, missing phone, and provider failure are rejected safely", async () => {
  const db = await getPersistentDb();
  const suffix = Date.now();
  const coordToken = await seedScopedCoordinator(db, `fail-${suffix}`, "APOLLO-HYD");

  const missingRes = await postReengage({ name: "Nonexistent Person", role: "donor" }, coordToken);
  assert.equal(missingRes.status, 404);

  const noPhoneId = `RKD-NOPHONE-${suffix}`;
  await db.collection("donors").insertOne({
    donorId: noPhoneId,
    firstName: "No",
    lastName: "Phone",
    phone: "",
    orgId: "APOLLO-HYD",
  });
  const noPhoneRes = await postReengage({ donorId: noPhoneId, role: "donor" }, coordToken);
  assert.equal(noPhoneRes.status, 422);

  const failId = `RKD-FAIL-${suffix}`;
  await db.collection("donors").insertOne({
    donorId: failId,
    firstName: "Fail",
    lastName: "Donor",
    phone: "+919876500333",
    orgId: "APOLLO-HYD",
  });
  mockProvider.failNextN = 5;
  const failRes = await postReengage({ donorId: failId, role: "donor" }, coordToken);
  assert.equal(failRes.status, 502);
  assert.equal((await failRes.json()).success, false);
});

test("8. Organization vs site scope authorization enforces hierarchy without conflation", async () => {
  const db = await getPersistentDb();
  const suffix = Date.now();

  const orgCoordToken = await seedScopedCoordinator(db, `org-${suffix}`, "APOLLO-ORG", null);
  const siteHydCoordToken = await seedScopedCoordinator(db, `site-hyd-${suffix}`, "APOLLO-ORG", "SITE-HYD");

  // Donor with verified orgId + child siteId
  const childSiteDonorId = `RKD-CHILD-${suffix}`;
  await db.collection("donors").insertOne({
    donorId: childSiteDonorId,
    firstName: "Child",
    lastName: "SiteDonor",
    phone: "+919876500701",
    consentNotify: true,
    orgId: "APOLLO-ORG",
    siteId: "SITE-HYD",
  });

  // Donor at a different site in the same organization
  const otherSiteDonorId = `RKD-BLR-${suffix}`;
  await db.collection("donors").insertOne({
    donorId: otherSiteDonorId,
    firstName: "Other",
    lastName: "SiteDonor",
    phone: "+919876500702",
    consentNotify: true,
    orgId: "APOLLO-ORG",
    siteId: "SITE-BLR",
  });

  // Site-only donor with no orgId (unverifiable org/site relationship for org coordinator)
  const siteOnlyDonorId = `RKD-SITEONLY-${suffix}`;
  await db.collection("donors").insertOne({
    donorId: siteOnlyDonorId,
    firstName: "SiteOnly",
    lastName: "Donor",
    phone: "+919876500703",
    consentNotify: true,
    siteId: "SITE-HYD",
  });

  // Org-only donor with no siteId
  const orgOnlyDonorId = `RKD-ORGONLY-${suffix}`;
  await db.collection("donors").insertOne({
    donorId: orgOnlyDonorId,
    firstName: "OrgOnly",
    lastName: "Donor",
    phone: "+919876500704",
    consentNotify: true,
    orgId: "APOLLO-ORG",
  });

  // 1. Organization coordinator accessing a recipient at a verified child site -> 200
  const orgToChild = await postReengage({ donorId: childSiteDonorId, role: "donor" }, orgCoordToken);
  assert.equal(orgToChild.status, 200);

  // 2. Site coordinator accessing a recipient at the authorized site -> 200
  const siteToAuthorized = await postReengage({ donorId: childSiteDonorId, role: "donor" }, siteHydCoordToken);
  assert.equal(siteToAuthorized.status, 200);

  // 3. Site coordinator attempting access to a different site (even with matching orgId) -> 403
  const siteToOtherSite = await postReengage({ donorId: otherSiteDonorId, role: "donor" }, siteHydCoordToken);
  assert.equal(siteToOtherSite.status, 403);

  // 4. Site coordinator attempting access to an org-only recipient (missing siteId) -> 403
  const siteToOrgOnly = await postReengage({ donorId: orgOnlyDonorId, role: "donor" }, siteHydCoordToken);
  assert.equal(siteToOrgOnly.status, 403);

  // 5. Organization coordinator attempting access to a site-only recipient (unverifiable org/site relationship) -> 403
  const orgToSiteOnly = await postReengage({ donorId: siteOnlyDonorId, role: "donor" }, orgCoordToken);
  assert.equal(orgToSiteOnly.status, 403);

  assert.equal(mockProvider.dispatches.length, 2);
});

test("9. Audit persistence failure after dispatch returns 503 and retries safely without duplicate delivery", async () => {
  const db = await getPersistentDb();
  const suffix = Date.now();
  const coordToken = await seedScopedCoordinator(db, `audit-${suffix}`, "APOLLO-HYD");

  const donorId = `RKD-AUDIT-${suffix}`;
  await db.collection("donors").insertOne({
    donorId,
    firstName: "Audit",
    lastName: "Donor",
    phone: "+919876500801",
    consentNotify: true,
    orgId: "APOLLO-HYD",
  });

  const outreachLogsCol = db.collection("outreach_logs");
  const originalCollection = db.collection.bind(db);
  let failAuditOnce = true;

  db.collection = (name) => {
    const col = originalCollection(name);
    if (name === "outreach_logs" && failAuditOnce) {
      return {
        ...col,
        updateOne: async () => {
          failAuditOnce = false;
          throw new Error("Simulated outreach_logs write failure");
        },
      };
    }
    return col;
  };

  const callerKey = `audit-retry-${suffix}`;
  try {
    // First attempt: dispatch succeeds, audit write fails -> 503 (never false 200)
    const firstRes = await postReengage({ donorId, role: "donor" }, coordToken, {
      "x-idempotency-key": callerKey,
    });
    assert.equal(firstRes.status, 503);
    const firstData = await firstRes.json();
    assert.equal(firstData.success, false);
    assert.equal(firstData.dispatched, true);
    assert.equal(firstData.auditPersisted, false);
    assert.equal(firstData.idempotencyKey, `REENGAGE:${donorId}:${callerKey}`);
    assert.ok(firstData.notificationId);
    assert.equal(mockProvider.dispatches.length, 1);

    // Retry with the same idempotency key: reuses dispatcher record (no duplicate send) and completes audit log
    const retryRes = await postReengage({ donorId, role: "donor" }, coordToken, {
      "x-idempotency-key": callerKey,
    });
    assert.equal(retryRes.status, 200);
    const retryData = await retryRes.json();
    assert.equal(retryData.success, true);
    assert.equal(retryData.notificationId, firstData.notificationId);
    assert.equal(mockProvider.dispatches.length, 1);

    const auditDocs = await outreachLogsCol.find({ idempotencyKey: firstData.idempotencyKey }).toArray();
    assert.equal(auditDocs.length, 1);
    assert.equal(auditDocs[0].notificationId, firstData.notificationId);
  } finally {
    db.collection = originalCollection;
  }
});

test("10. Concurrent requests with the same idempotency key across separate dispatchers submit at most once", async () => {
  const db = await getPersistentDb();
  const suffix = Date.now();
  const coordToken = await seedScopedCoordinator(db, `conc-${suffix}`, "APOLLO-HYD");

  const donorId = `RKD-CONC-${suffix}`;
  await db.collection("donors").insertOne({
    donorId,
    firstName: "Concurrent",
    lastName: "Donor",
    phone: "+919876500901",
    consentNotify: true,
    orgId: "APOLLO-HYD",
  });

  // Build an atomic Mongo-like collection with unique key index & findOneAndUpdate
  const idempDocs = [];
  const sharedMongoDb = {
    isInMemory: false,
    collection(name) {
      if (name !== "coordination_idempotency") {
        return db.collection(name);
      }
      return {
        createIndex: async () => "key_1",
        findOne: async (filter) => {
          const doc = idempDocs.find((d) => d.key === filter.key);
          return doc ? structuredClone(doc) : null;
        },
        findOneAndUpdate: async (filter, update, options = {}) => {
          const nowCheck = filter.$or?.[1]?.leaseExpiresAt?.$lte;
          const idx = idempDocs.findIndex(
            (d) =>
              d.key === filter.key &&
              (d.state === "FAILED_RETRYABLE" ||
                (d.state === "IN_PROGRESS" && typeof nowCheck === "number" && d.leaseExpiresAt <= nowCheck))
          );
          if (idx >= 0) {
            Object.assign(idempDocs[idx], structuredClone(update.$set));
            return structuredClone(idempDocs[idx]);
          }
          if (idempDocs.some((d) => d.key === filter.key)) {
            const dup = new Error("E11000 duplicate key error");
            dup.code = 11000;
            throw dup;
          }
          if (options.upsert) {
            const inserted = {
              ...structuredClone(update.$setOnInsert || {}),
              ...structuredClone(update.$set || {}),
            };
            idempDocs.push(inserted);
            return structuredClone(inserted);
          }
          return null;
        },
        updateOne: async (filter, update) => {
          const idx = idempDocs.findIndex(
            (d) => d.key === filter.key && (!filter.ownerId || d.ownerId === filter.ownerId)
          );
          if (idx >= 0) {
            Object.assign(idempDocs[idx], structuredClone(update.$set || {}));
            if (update.$unset?.leaseExpiresAt !== undefined) delete idempDocs[idx].leaseExpiresAt;
            return { acknowledged: true, matchedCount: 1 };
          }
          return { acknowledged: true, matchedCount: 0 };
        },
      };
    },
  };

  let releaseSend;
  let sendCount = 0;
  const slowProvider = {
    name: "mock_provider",
    async send(payload) {
      sendCount++;
      await new Promise((resolve) => {
        releaseSend = resolve;
      });
      return {
        success: true,
        provider: "mock_provider",
        providerMessageId: `SLOW-${sendCount}`,
        status: "DELIVERED",
        timestamp: new Date().toISOString(),
      };
    },
  };

  const sharedStore1 = new CoordinationStore({ dataDir, useMongo: true, dbProvider: async () => sharedMongoDb });
  const sharedStore2 = new CoordinationStore({ dataDir, useMongo: true, dbProvider: async () => sharedMongoDb });
  const dispatcher1 = new NotificationDispatcher({ provider: slowProvider, maxRetries: 0, store: sharedStore1 });
  const dispatcher2 = new NotificationDispatcher({ provider: slowProvider, maxRetries: 0, store: sharedStore2 });

  const callerKey = `conc-key-${suffix}`;
  setCoordinationEngineForTesting(new CoordinationEngine(sharedStore1, dispatcher1));
  const req1Promise = postReengage({ donorId, role: "donor" }, coordToken, { "x-idempotency-key": callerKey });

  // Wait a tick so req1 acquires the Mongo claim and blocks inside slowProvider.send()
  await new Promise((r) => setTimeout(r, 15));

  // Switch engine to a completely separate dispatcher2 instance (no shared in-memory map!)
  setCoordinationEngineForTesting(new CoordinationEngine(sharedStore2, dispatcher2));
  const req2Res = await postReengage({ donorId, role: "donor" }, coordToken, { "x-idempotency-key": callerKey });
  assert.equal(req2Res.status, 409);
  assert.equal((await req2Res.json()).deliveryStatus, "IN_PROGRESS");
  assert.equal(sendCount, 1);

  releaseSend();
  const req1Res = await req1Promise;
  assert.equal(req1Res.status, 200);
  assert.equal(sendCount, 1);

  // Subsequent retry on dispatcher2 returns cached completed result without sending again
  const retryRes = await postReengage({ donorId, role: "donor" }, coordToken, { "x-idempotency-key": callerKey });
  assert.equal(retryRes.status, 200);
  assert.equal(sendCount, 1);
});

test("11. Failure, ambiguity, and stale in-progress claim recovery semantics", async () => {
  const keyPrefix = `SEM-${Date.now()}`;

  // A. Confirmed transient failure (retryable: true) -> FAILED_RETRYABLE -> subsequent retry succeeds
  let transientCalls = 0;
  const transientProvider = {
    name: "mock_provider",
    async send() {
      transientCalls++;
      if (transientCalls === 1) {
        return { success: false, provider: "mock_provider", status: "FAILED", retryable: true, error: "Transient 503" };
      }
      return { success: true, provider: "mock_provider", status: "SENT", providerMessageId: "OK-2" };
    },
  };
  const dTransient = new NotificationDispatcher({ provider: transientProvider, maxRetries: 0, store });
  const r1 = await dTransient.dispatch({
    notificationId: "N-1",
    idempotencyKey: `${keyPrefix}-TRANSIENT`,
    requestId: "REQ-1",
    donorId: "D-1",
    donorPhone: "+919876500911",
    channel: "SMS",
    message: "msg",
  });
  assert.equal(r1.deliveryStatus, "FAILED");
  const r1Retry = await dTransient.dispatch({
    notificationId: "N-2",
    idempotencyKey: `${keyPrefix}-TRANSIENT`,
    requestId: "REQ-1",
    donorId: "D-1",
    donorPhone: "+919876500911",
    channel: "SMS",
    message: "msg",
  });
  assert.equal(r1Retry.deliveryStatus, "SENT");
  assert.equal(transientCalls, 2);

  // B. Confirmed permanent failure (retryable: false) -> FAILED_FINAL -> retry does not re-send
  let permCalls = 0;
  const permProvider = {
    name: "mock_provider",
    async send() {
      permCalls++;
      return { success: false, provider: "mock_provider", status: "FAILED", retryable: false, error: "Invalid number" };
    },
  };
  const dPerm = new NotificationDispatcher({ provider: permProvider, maxRetries: 2, store });
  const rPerm1 = await dPerm.dispatch({
    notificationId: "N-3",
    idempotencyKey: `${keyPrefix}-PERM`,
    requestId: "REQ-2",
    donorId: "D-2",
    donorPhone: "+919876500912",
    channel: "SMS",
    message: "msg",
  });
  assert.equal(rPerm1.deliveryStatus, "FAILED");
  assert.equal(permCalls, 1);
  const rPerm2 = await dPerm.dispatch({
    notificationId: "N-4",
    idempotencyKey: `${keyPrefix}-PERM`,
    requestId: "REQ-2",
    donorId: "D-2",
    donorPhone: "+919876500912",
    channel: "SMS",
    message: "msg",
  });
  assert.equal(rPerm2.deliveryStatus, "FAILED");
  assert.equal(permCalls, 1);

  // C. Ambiguous provider outcome (thrown timeout) -> AMBIGUOUS -> retry does NOT blindly re-submit
  let ambigCalls = 0;
  const ambigProvider = {
    name: "mock_provider",
    async send() {
      ambigCalls++;
      throw new Error("ETIMEDOUT waiting for gateway response");
    },
  };
  const dAmbig = new NotificationDispatcher({ provider: ambigProvider, maxRetries: 2, store });
  const rAmbig1 = await dAmbig.dispatch({
    notificationId: "N-5",
    idempotencyKey: `${keyPrefix}-AMBIG`,
    requestId: "REQ-3",
    donorId: "D-3",
    donorPhone: "+919876500913",
    channel: "SMS",
    message: "msg",
  });
  assert.equal(rAmbig1.deliveryStatus, "AMBIGUOUS");
  assert.equal(ambigCalls, 1);
  const rAmbig2 = await dAmbig.dispatch({
    notificationId: "N-6",
    idempotencyKey: `${keyPrefix}-AMBIG`,
    requestId: "REQ-3",
    donorId: "D-3",
    donorPhone: "+919876500913",
    channel: "SMS",
    message: "msg",
  });
  assert.equal(rAmbig2.deliveryStatus, "AMBIGUOUS");
  assert.equal(ambigCalls, 1);

  // D. Expired in-progress claim transitions to AMBIGUOUS and is NEVER automatically reclaimed for re-send
  await store.claimIdempotencyKey(`${keyPrefix}-STALE`, "crashed-worker", -10, {
    notificationId: "N-CRASHED",
    requestId: "REQ-4",
    donorId: "D-4",
  });
  const dRecover = new NotificationDispatcher({ provider: mockProvider, maxRetries: 0, store });
  const rRecovered = await dRecover.dispatch({
    notificationId: "N-7",
    idempotencyKey: `${keyPrefix}-STALE`,
    requestId: "REQ-4",
    donorId: "D-4",
    donorPhone: "+919876500914",
    channel: "SMS",
    message: "msg",
  });
  assert.equal(rRecovered.deliveryStatus, "AMBIGUOUS");
  assert.equal(rRecovered.notificationId, "N-CRASHED");
  assert.equal(mockProvider.dispatches.length, 0);

  // Subsequent attempt also sees AMBIGUOUS without dispatching
  const rRecovered2 = await dRecover.dispatch({
    notificationId: "N-8",
    idempotencyKey: `${keyPrefix}-STALE`,
    requestId: "REQ-4",
    donorId: "D-4",
    donorPhone: "+919876500914",
    channel: "SMS",
    message: "msg",
  });
  assert.equal(rRecovered2.deliveryStatus, "AMBIGUOUS");
  assert.equal(mockProvider.dispatches.length, 0);
});

test("12. Coordinator identity binding rejects mismatched, email-mismatched, and ambiguous coordinator records", async () => {
  const db = await getPersistentDb();
  const suffix = Date.now();

  const donorId = `RKD-IDBIND-${suffix}`;
  await db.collection("donors").insertOne({
    donorId,
    firstName: "Bound",
    lastName: "Donor",
    phone: "+919876500951",
    consentNotify: true,
    orgId: "APOLLO-HYD",
  });

  // Case 1: Session coordinatorId does not exist, even though email matches another coordinator -> 403
  await db.collection("coordinators").insertOne({
    coordinatorId: `COORD-REAL-${suffix}`,
    email: `real.${suffix}@raksha.ai`,
    role: "coordinator",
    orgId: "APOLLO-HYD",
  });
  const wrongIdToken = signJWT(
    { userId: `COORD-FAKE-${suffix}`, email: `real.${suffix}@raksha.ai`, role: "coordinator" },
    JWT_SECRET
  );
  const wrongIdRes = await postReengage({ donorId, role: "donor" }, wrongIdToken);
  assert.equal(wrongIdRes.status, 403);

  // Case 2: CoordinatorId matches, but session email mismatches coordinator record email -> 403
  const emailMismatchToken = signJWT(
    { userId: `COORD-REAL-${suffix}`, email: `spoof.${suffix}@raksha.ai`, role: "coordinator" },
    JWT_SECRET
  );
  const emailMismatchRes = await postReengage({ donorId, role: "donor" }, emailMismatchToken);
  assert.equal(emailMismatchRes.status, 403);

  // Case 3: Ambiguous duplicate coordinatorId records -> 403
  const dupCoordId = `COORD-DUP-${suffix}`;
  const dupEmail = `dup.${suffix}@raksha.ai`;
  await db.collection("coordinators").insertMany([
    { coordinatorId: dupCoordId, email: dupEmail, role: "coordinator", orgId: "APOLLO-HYD" },
    { coordinatorId: dupCoordId, email: dupEmail, role: "coordinator", orgId: "APOLLO-HYD" },
  ]);
  const dupToken = signJWT({ userId: dupCoordId, email: dupEmail, role: "coordinator" }, JWT_SECRET);
  const dupRes = await postReengage({ donorId, role: "donor" }, dupToken);
  assert.equal(dupRes.status, 403);

  assert.equal(mockProvider.dispatches.length, 0);
});

test("13. Outreach reason validation rejects empty, non-string, oversized, multiline, and control-char reasons", async () => {
  const db = await getPersistentDb();
  const suffix = Date.now();
  const coordToken = await seedScopedCoordinator(db, `reason-${suffix}`, "APOLLO-HYD");

  const donorId = `RKD-REASON-${suffix}`;
  await db.collection("donors").insertOne({
    donorId,
    firstName: "Reason",
    lastName: "Donor",
    phone: "+919876500961",
    consentNotify: true,
    orgId: "APOLLO-HYD",
  });

  const invalidReasons = [
    "",
    "   ",
    12345,
    "Line 1\nLine 2",
    "Line 1\r\nLine 2",
    "Tab\tseparated",
    "Null\x00byte",
    "x".repeat(161),
  ];

  for (const badReason of invalidReasons) {
    const res = await postReengage({ donorId, role: "donor", reason: badReason }, coordToken);
    assert.equal(res.status, 400, `Expected 400 for reason: ${JSON.stringify(badReason)}`);
  }
  assert.equal(mockProvider.dispatches.length, 0);

  // Omitted reason uses default
  const defaultRes = await postReengage({ donorId, role: "donor" }, coordToken);
  assert.equal(defaultRes.status, 200);
  const defaultData = await defaultRes.json();
  assert.match(defaultData.message, /Follow-up coordination/);
});

test("14. Fail-closed unique index, missing atomic op, ownership loss, and omitted retryable defaults", async () => {
  const keyPrefix = `HARDEN-${Date.now()}`;

  // 1. Unique-index initialization failure prevents dispatch
  let sendCount1 = 0;
  const countingProvider1 = {
    name: "mock_provider",
    async send() {
      sendCount1++;
      return { success: true, provider: "mock_provider", status: "DELIVERED" };
    },
  };
  const badIndexDb = {
    isInMemory: false,
    collection() {
      return {
        createIndex: async () => {
          throw new Error("Index creation failed");
        },
        findOneAndUpdate: async () => null,
        findOne: async () => null,
        updateOne: async () => ({ acknowledged: true, matchedCount: 1 }),
      };
    },
  };
  const badIndexStore = new CoordinationStore({ dataDir, useMongo: true, dbProvider: async () => badIndexDb });
  const badIndexDispatcher = new NotificationDispatcher({ provider: countingProvider1, maxRetries: 0, store: badIndexStore });
  await assert.rejects(
    () =>
      badIndexDispatcher.dispatch({
        notificationId: "N-IDX",
        idempotencyKey: `${keyPrefix}-IDX`,
        requestId: "REQ-IDX",
        donorId: "D-IDX",
        donorPhone: "+919876500971",
        channel: "SMS",
        message: "msg",
      }),
    CoordinationPersistenceUnavailableError
  );
  assert.equal(sendCount1, 0);

  // 2. Missing atomic findOneAndUpdate prevents dispatch
  const noAtomicDb = {
    isInMemory: false,
    collection() {
      return {
        createIndex: async () => "key_1",
        findOne: async () => null,
        updateOne: async () => ({ acknowledged: true, matchedCount: 1 }),
      };
    },
  };
  const noAtomicStore = new CoordinationStore({ dataDir, useMongo: true, dbProvider: async () => noAtomicDb });
  const noAtomicDispatcher = new NotificationDispatcher({ provider: countingProvider1, maxRetries: 0, store: noAtomicStore });
  await assert.rejects(
    () =>
      noAtomicDispatcher.dispatch({
        notificationId: "N-NOATOM",
        idempotencyKey: `${keyPrefix}-NOATOM`,
        requestId: "REQ-NOATOM",
        donorId: "D-NOATOM",
        donorPhone: "+919876500972",
        channel: "SMS",
        message: "msg",
      }),
    CoordinationPersistenceUnavailableError
  );
  assert.equal(sendCount1, 0);

  // 3. Worker that loses ownership cannot finalize successfully (in-memory & Mongo)
  await store.claimIdempotencyKey(`${keyPrefix}-OWN`, "owner-1", 30000);
  await assert.rejects(
    () => store.completeIdempotencyClaim(`${keyPrefix}-OWN`, "wrong-owner", "COMPLETED", { deliveryStatus: "DELIVERED" }),
    CoordinationPersistenceUnavailableError
  );

  const zeroMatchDb = {
    isInMemory: false,
    collection() {
      return {
        createIndex: async () => "key_1",
        findOneAndUpdate: async () => null,
        findOne: async () => null,
        updateOne: async () => ({ acknowledged: true, matchedCount: 0 }),
      };
    },
  };
  const zeroMatchStore = new CoordinationStore({ dataDir, useMongo: true, dbProvider: async () => zeroMatchDb });
  await assert.rejects(
    () => zeroMatchStore.completeIdempotencyClaim(`${keyPrefix}-OWN2`, "owner-1", "COMPLETED", { deliveryStatus: "DELIVERED" }),
    CoordinationPersistenceUnavailableError
  );

  // 4. Provider failure with omitted retryable defaults to non-retryable (FAILED_FINAL)
  let omittedCalls = 0;
  const omittedRetryProvider = {
    name: "mock_provider",
    async send() {
      omittedCalls++;
      return { success: false, provider: "mock_provider", status: "FAILED", error: "Unspecified failure" };
    },
  };
  const dOmitted = new NotificationDispatcher({ provider: omittedRetryProvider, maxRetries: 2, store });
  const rOmitted1 = await dOmitted.dispatch({
    notificationId: "N-OMIT-1",
    idempotencyKey: `${keyPrefix}-OMIT`,
    requestId: "REQ-OMIT",
    donorId: "D-OMIT",
    donorPhone: "+919876500973",
    channel: "SMS",
    message: "msg",
  });
  assert.equal(rOmitted1.deliveryStatus, "FAILED");
  assert.equal(omittedCalls, 1);

  const rOmitted2 = await dOmitted.dispatch({
    notificationId: "N-OMIT-2",
    idempotencyKey: `${keyPrefix}-OMIT`,
    requestId: "REQ-OMIT",
    donorId: "D-OMIT",
    donorPhone: "+919876500973",
    channel: "SMS",
    message: "msg",
  });
  assert.equal(rOmitted2.deliveryStatus, "FAILED");
  assert.equal(omittedCalls, 1);
});

test("15. saveIdempotencyKey cannot overwrite active/terminal claims and claim/record metadata omits messageBody", async () => {
  const keyPrefix = `PRIV-${Date.now()}`;

  // 1. In-memory: saveIdempotencyKey cannot overwrite an active IN_PROGRESS claim
  const activeKey = `${keyPrefix}-ACTIVE`;
  await store.claimIdempotencyKey(activeKey, "owner-active", 30000, { donorId: "D-1" });
  await store.saveIdempotencyKey(activeKey, { deliveryStatus: "DELIVERED", hijacked: true });
  const activeClaimAfter = await store.claimIdempotencyKey(activeKey, "owner-other", 30000);
  assert.equal(activeClaimAfter.status, "IN_PROGRESS");
  assert.equal(activeClaimAfter.ownerId, "owner-active");

  // 2. In-memory: saveIdempotencyKey cannot overwrite a terminal COMPLETED / AMBIGUOUS / FAILED_FINAL claim
  const completedKey = `${keyPrefix}-DONE`;
  await store.claimIdempotencyKey(completedKey, "owner-done", 30000);
  await store.completeIdempotencyClaim(completedKey, "owner-done", "COMPLETED", {
    notificationId: "N-ORIG",
    deliveryStatus: "DELIVERED",
  });
  await store.saveIdempotencyKey(completedKey, {
    notificationId: "N-OVERWRITE",
    deliveryStatus: "FAILED",
  });
  const storedDone = await store.getIdempotencyKey(completedKey);
  assert.equal(storedDone.notificationId, "N-ORIG");
  assert.equal(storedDone.deliveryStatus, "DELIVERED");

  // Mongo mode ($setOnInsert): saveIdempotencyKey cannot overwrite existing IN_PROGRESS or COMPLETED doc
  const mongoDocs = [
    { key: `${keyPrefix}-M-ACTIVE`, state: "IN_PROGRESS", ownerId: "mongo-owner", leaseExpiresAt: Date.now() + 30000 },
    { key: `${keyPrefix}-M-DONE`, state: "COMPLETED", data: { notificationId: "N-M-ORIG", deliveryStatus: "SENT" } },
  ];
  const mongoDb = {
    isInMemory: false,
    collection() {
      return {
        createIndex: async () => "key_1",
        findOneAndUpdate: async () => null,
        findOne: async (f) => mongoDocs.find((d) => d.key === f.key) || null,
        updateOne: async (filter, update, options = {}) => {
          const existing = mongoDocs.find((d) => d.key === filter.key);
          if (existing) {
            if (update.$set) Object.assign(existing, structuredClone(update.$set));
            return { acknowledged: true, matchedCount: 1, upsertedCount: 0 };
          }
          if (options.upsert) {
            mongoDocs.push(structuredClone(update.$setOnInsert || update.$set));
            return { acknowledged: true, matchedCount: 0, upsertedCount: 1 };
          }
          return { acknowledged: true, matchedCount: 0, upsertedCount: 0 };
        },
      };
    },
  };
  const mongoStore = new CoordinationStore({ dataDir, useMongo: true, dbProvider: async () => mongoDb });
  await mongoStore.saveIdempotencyKey(`${keyPrefix}-M-ACTIVE`, { deliveryStatus: "DELIVERED" });
  await mongoStore.saveIdempotencyKey(`${keyPrefix}-M-DONE`, { notificationId: "N-M-HIJACK", deliveryStatus: "FAILED" });
  assert.equal(mongoDocs[0].state, "IN_PROGRESS");
  assert.equal(mongoDocs[1].data.notificationId, "N-M-ORIG");

  // 3. Re-engagement claim metadata and persisted NotificationRecord omit full messageBody
  let capturedMetadata;
  const spyStore = {
    async claimIdempotencyKey(key, ownerId, leaseMs, metadata) {
      capturedMetadata = metadata;
      return store.claimIdempotencyKey(key, ownerId, leaseMs, metadata);
    },
    async completeIdempotencyClaim(key, ownerId, state, record) {
      return store.completeIdempotencyClaim(key, ownerId, state, record);
    },
    async getIdempotencyKey(key) {
      return store.getIdempotencyKey(key);
    },
  };
  const spyDispatcher = new NotificationDispatcher({ provider: mockProvider, maxRetries: 0, store: spyStore });
  const secretMessage = "[Raksha AI Outreach] Hello Sensitive Donor, private clinical note.";
  const dispatched = await spyDispatcher.dispatch({
    notificationId: "N-PRIV-1",
    idempotencyKey: `REENGAGE:D-PRIV:${keyPrefix}`,
    requestId: "REENGAGE-D-PRIV",
    donorId: "D-PRIV",
    donorPhone: "+919876500999",
    channel: "SMS",
    message: secretMessage,
  });

  assert.equal(capturedMetadata.notificationId, "N-PRIV-1");
  assert.equal(capturedMetadata.requestId, "REENGAGE-D-PRIV");
  assert.equal(capturedMetadata.donorId, "D-PRIV");
  assert.ok(capturedMetadata.destinationMasked.includes("***"));
  assert.equal("messageBody" in capturedMetadata, false);
  assert.equal("message" in capturedMetadata, false);

  assert.equal("messageBody" in dispatched, false);
  const persistedRecord = await store.getIdempotencyKey(`REENGAGE:D-PRIV:${keyPrefix}`);
  assert.equal("messageBody" in persistedRecord, false);
  assert.equal(persistedRecord.notificationId, "N-PRIV-1");
  assert.ok(persistedRecord.destinationMasked.includes("***"));
});
