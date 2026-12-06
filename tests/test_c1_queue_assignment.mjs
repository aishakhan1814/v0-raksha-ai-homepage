import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "node:test";

import { CoordinationStore } from "../lib/coordination/store.ts";
import { CoordinationEngine, setCoordinationEngineForTesting } from "../lib/coordination/engine.ts";
import { NotificationDispatcher } from "../lib/coordination/notifications/dispatcher.ts";
import { MockNotificationProvider } from "../lib/coordination/notifications/mock-provider.ts";
import { signJWT, JWT_SECRET, hashPasswordSync } from "../lib/auth.ts";
import { getPersistentDb } from "../lib/mongodb.ts";
import { CoordinationPersistenceUnavailableError } from "../lib/coordination/store.ts";
import { POST as signinPost } from "../app/api/auth/signin/route.ts";
import { POST as assignPost } from "../app/api/coordination/requests/[requestId]/assign/route.ts";

let testDataDir;
beforeEach(() => {
  testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rakshai-c1-assign-"));
});
afterEach(() => {
  setCoordinationEngineForTesting(null);
  if (testDataDir) fs.rmSync(testDataDir, { recursive: true, force: true });
  testDataDir = undefined;
});

async function createHarness() {
  const store = new CoordinationStore({ dataDir: testDataDir, useMongo: false });
  const dispatcher = new NotificationDispatcher({
    provider: new MockNotificationProvider(),
    maxRetries: 1,
    initialBackoffMs: 5,
  });
  const engine = new CoordinationEngine(store, dispatcher);
  setCoordinationEngineForTesting(engine);

  const db = await getPersistentDb();
  await db.collection("coordinators").deleteMany({ coordinatorId: "COORD-APOLLO-1" });
  await db.collection("coordinators").deleteMany({ coordinatorId: "COORD-APOLLO-2" });
  await db.collection("coordinators").insertMany([
    {
      coordinatorId: "COORD-APOLLO-1",
      email: "coord1@apollo.test",
      name: "Dr. Meera",
      role: "coordinator",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    },
    {
      coordinatorId: "COORD-APOLLO-2",
      email: "coord2@apollo.test",
      name: "Dr. Arjun",
      role: "coordinator",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    },
  ]);

  return { store, engine };
}

async function createSampleRequest(engine, overrides = {}) {
  return engine.createRequest(
    {
      patientId: "PAT-C1-001",
      patientName: "Aarav Sharma",
      bloodGroup: "B+",
      city: "Hyderabad",
      hospital: "Apollo Hospital Jubilee Hills",
      unitsRequired: 1,
      urgency: "URGENT",
      organizationId: "ORG-APOLLO",
      orgId: "ORG-APOLLO",
      siteId: "SITE-HYD",
      ...overrides,
    },
    {
      userId: "COORD-CREATOR",
      role: "coordinator",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    }
  );
}

test("C1.1 Successful queue assignment sets owner, timestamp, and COORDINATOR_ASSIGNED audit event", async () => {
  const { engine, store } = await createHarness();
  const reqRecord = await createSampleRequest(engine);
  assert.equal(reqRecord.assignedCoordinatorId, undefined);

  const token = signJWT(
    {
      userId: "COORD-APOLLO-1",
      email: "coord1@apollo.test",
      role: "coordinator",
      name: "Dr. Meera",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    },
    JWT_SECRET
  );

  const res = await assignPost(
    new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/assign`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({}),
    }),
    { params: Promise.resolve({ requestId: reqRecord.requestId }) }
  );

  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.success, true);
  assert.equal(data.request.assignedCoordinatorId, "COORD-APOLLO-1");
  assert.equal(data.request.assignedCoordinatorName, "Dr. Meera");
  assert.ok(data.request.assignedAt);

  const persisted = await store.getRequest(reqRecord.requestId);
  assert.equal(persisted.assignedCoordinatorId, "COORD-APOLLO-1");
  const assignEvents = persisted.auditTrail.filter((e) => e.action === "COORDINATOR_ASSIGNED");
  assert.equal(assignEvents.length, 1);
  assert.equal(assignEvents[0].actorId, "COORD-APOLLO-1");
});

test("C1.2 Idempotent repeated claim by same coordinator does not duplicate audit events", async () => {
  const { engine, store } = await createHarness();
  const reqRecord = await createSampleRequest(engine);
  const actor = {
    userId: "COORD-APOLLO-1",
    role: "coordinator",
    name: "Dr. Meera",
    organizationId: "ORG-APOLLO",
    siteId: "SITE-HYD",
  };

  const first = await engine.assignCoordinator(reqRecord.requestId, actor);
  const second = await engine.assignCoordinator(reqRecord.requestId, actor);

  assert.equal(second.assignedCoordinatorId, "COORD-APOLLO-1");
  assert.equal(second.updatedAt, first.updatedAt);

  const persisted = await store.getRequest(reqRecord.requestId);
  const assignEvents = persisted.auditTrail.filter((e) => e.action === "COORDINATOR_ASSIGNED");
  assert.equal(assignEvents.length, 1);
});

test("C1.3 Duplicate assignment by another coordinator returns 409 Conflict unless reassign=true", async () => {
  const { engine } = await createHarness();
  const reqRecord = await createSampleRequest(engine);

  await engine.assignCoordinator(reqRecord.requestId, {
    userId: "COORD-APOLLO-1",
    role: "coordinator",
    name: "Dr. Meera",
    organizationId: "ORG-APOLLO",
    siteId: "SITE-HYD",
  });

  const coord2Token = signJWT(
    {
      userId: "COORD-APOLLO-2",
      email: "coord2@apollo.test",
      role: "coordinator",
      name: "Dr. Arjun",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    },
    JWT_SECRET
  );

  // Without reassign=true -> 409 Conflict
  const conflictRes = await assignPost(
    new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/assign`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${coord2Token}`,
      },
      body: JSON.stringify({}),
    }),
    { params: Promise.resolve({ requestId: reqRecord.requestId }) }
  );
  assert.equal(conflictRes.status, 409);

  // Explicit reassign=true succeeds and records COORDINATOR_REASSIGNED
  const reassignRes = await assignPost(
    new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/assign`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${coord2Token}`,
      },
      body: JSON.stringify({ reassign: true, reason: "Shift handoff" }),
    }),
    { params: Promise.resolve({ requestId: reqRecord.requestId }) }
  );
  assert.equal(reassignRes.status, 200);
  const reassignData = await reassignRes.json();
  assert.equal(reassignData.request.assignedCoordinatorId, "COORD-APOLLO-2");
  const reassignEvents = reassignData.request.auditTrail.filter(
    (e) => e.action === "COORDINATOR_REASSIGNED"
  );
  assert.equal(reassignEvents.length, 1);
});

test("C1.4 Concurrent assignment attempts allow only one winner and reject the loser with Conflict", async () => {
  const { engine } = await createHarness();
  const reqRecord = await createSampleRequest(engine);

  const results = await Promise.allSettled([
    engine.assignCoordinator(reqRecord.requestId, {
      userId: "COORD-RACE-1",
      role: "coordinator",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    }),
    engine.assignCoordinator(reqRecord.requestId, {
      userId: "COORD-RACE-2",
      role: "coordinator",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    }),
  ]);

  const fulfilled = results.filter((r) => r.status === "fulfilled");
  const rejected = results.filter((r) => r.status === "rejected");
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.match(rejected[0].reason.message, /Conflict:/);
});

test("C1.5 Missing or terminal requests and invalid JSON are rejected cleanly", async () => {
  const { engine } = await createHarness();
  const coordToken = signJWT(
    {
      userId: "COORD-APOLLO-1",
      email: "coord1@apollo.test",
      role: "coordinator",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    },
    JWT_SECRET
  );

  // Missing request -> 404
  const missingRes = await assignPost(
    new Request("http://localhost/api/coordination/requests/REQ-NONEXISTENT/assign", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${coordToken}`,
      },
      body: JSON.stringify({}),
    }),
    { params: Promise.resolve({ requestId: "REQ-NONEXISTENT" }) }
  );
  assert.equal(missingRes.status, 404);

  // Invalid JSON -> 400
  const badJsonRes = await assignPost(
    new Request("http://localhost/api/coordination/requests/REQ-ANY/assign", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${coordToken}`,
      },
      body: "{bad-json",
    }),
    { params: Promise.resolve({ requestId: "REQ-ANY" }) }
  );
  assert.equal(badJsonRes.status, 400);

  // Terminal request (CANCELLED) -> 400
  const reqRecord = await createSampleRequest(engine);
  await engine.cancelRequest(
    reqRecord.requestId,
    { userId: "COORD-APOLLO-1", role: "coordinator", organizationId: "ORG-APOLLO", siteId: "SITE-HYD" },
    "Patient transferred"
  );
  const terminalRes = await assignPost(
    new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/assign`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${coordToken}`,
      },
      body: JSON.stringify({}),
    }),
    { params: Promise.resolve({ requestId: reqRecord.requestId }) }
  );
  assert.equal(terminalRes.status, 400);
});

test("C1.6 Unauthorized roles (blood_centre, lab, patient, donor, unauth) and cross-org/cross-site coordinators are denied", async () => {
  const { engine } = await createHarness();
  const reqRecord = await createSampleRequest(engine);

  // Unauthenticated -> 401
  const unauthRes = await assignPost(
    new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/assign`, {
      method: "POST",
      body: JSON.stringify({}),
    }),
    { params: Promise.resolve({ requestId: reqRecord.requestId }) }
  );
  assert.equal(unauthRes.status, 401);

  // Non-coordinator roles -> 403
  for (const role of ["blood_centre", "lab", "patient", "donor"]) {
    const token = signJWT(
      { userId: `USER-${role}`, role, organizationId: "ORG-APOLLO", siteId: "SITE-HYD" },
      JWT_SECRET
    );
    const res = await assignPost(
      new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/assign`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ requestId: reqRecord.requestId }) }
    );
    assert.equal(res.status, 403, `Expected 403 for role ${role}`);
  }

  // Cross-organization coordinator -> 403
  const otherOrgToken = signJWT(
    { userId: "COORD-OTHER-ORG", role: "coordinator", organizationId: "ORG-OTHER", siteId: "SITE-HYD" },
    JWT_SECRET
  );
  const otherOrgRes = await assignPost(
    new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/assign`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${otherOrgToken}` },
      body: JSON.stringify({}),
    }),
    { params: Promise.resolve({ requestId: reqRecord.requestId }) }
  );
  assert.equal(otherOrgRes.status, 403);

  // Cross-site coordinator -> 403
  const otherSiteToken = signJWT(
    { userId: "COORD-OTHER-SITE", role: "coordinator", organizationId: "ORG-APOLLO", siteId: "SITE-BLR" },
    JWT_SECRET
  );
  const otherSiteRes = await assignPost(
    new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/assign`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${otherSiteToken}` },
      body: JSON.stringify({}),
    }),
    { params: Promise.resolve({ requestId: reqRecord.requestId }) }
  );
  assert.equal(otherSiteRes.status, 403);
});

test("C1.7 Coordinator sign-in fails closed (401) when persisted coordinator lacks canonical coordinatorId", async () => {
  const db = await getPersistentDb();
  const suffix = Date.now();
  const email = `missing.coordid.${suffix}@raksha.ai`;
  const password = "CoordinatorPassword123!";

  await db.collection("coordinators").insertOne({
    email,
    name: "Missing ID Coord",
    role: "coordinator",
    organizationId: "ORG-APOLLO",
    siteId: "SITE-HYD",
    passwordHash: hashPasswordSync(password),
  });

  const res = await signinPost(
    new Request("http://localhost/api/auth/signin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ identifier: email, password, accountType: "coordinator" }),
    })
  );
  assert.equal(res.status, 401);
});

test("C1.8 Assignment fails closed with 503 if saveAuditEvent fails after CAS succeeds", async () => {
  const { engine, store } = await createHarness();
  const reqRecord = await createSampleRequest(engine);

  store.saveAuditEvent = async () => {
    throw new CoordinationPersistenceUnavailableError("Simulated audit write failure");
  };

  const token = signJWT(
    {
      userId: "COORD-APOLLO-1",
      email: "coord1@apollo.test",
      role: "coordinator",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    },
    JWT_SECRET
  );

  const res = await assignPost(
    new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/assign`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({}),
    }),
    { params: Promise.resolve({ requestId: reqRecord.requestId }) }
  );

  assert.equal(res.status, 503);
  const data = await res.json();
  assert.equal(data.success, false);
});

test("C1.9 Retry after post-CAS saveAuditEvent failure reconciles exactly one audit event", async () => {
  const { engine, store } = await createHarness();
  const reqRecord = await createSampleRequest(engine);

  const originalSaveAuditEvent = store.saveAuditEvent.bind(store);
  let failAuditWrite = true;
  store.saveAuditEvent = async (event) => {
    if (failAuditWrite) {
      throw new CoordinationPersistenceUnavailableError("Simulated transient audit write failure");
    }
    return originalSaveAuditEvent(event);
  };

  const token = signJWT(
    {
      userId: "COORD-APOLLO-1",
      email: "coord1@apollo.test",
      role: "coordinator",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    },
    JWT_SECRET
  );

  // First attempt: CAS succeeds, saveAuditEvent fails -> 503
  const firstRes = await assignPost(
    new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/assign`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({}),
    }),
    { params: Promise.resolve({ requestId: reqRecord.requestId }) }
  );
  assert.equal(firstRes.status, 503);

  // Audit log does not yet contain the event
  const logsBeforeRetry = await store.getAuditTrail(reqRecord.requestId);
  assert.equal(
    logsBeforeRetry.filter((e) => e.action === "COORDINATOR_ASSIGNED").length,
    0
  );

  // Second attempt (retry) with audit store healthy -> 200 and reconciles event
  failAuditWrite = false;
  const retryRes = await assignPost(
    new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/assign`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({}),
    }),
    { params: Promise.resolve({ requestId: reqRecord.requestId }) }
  );
  assert.equal(retryRes.status, 200);

  // Third attempt (idempotent repeat) -> 200, still exactly one audit event
  const repeatRes = await assignPost(
    new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/assign`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({}),
    }),
    { params: Promise.resolve({ requestId: reqRecord.requestId }) }
  );
  assert.equal(repeatRes.status, 200);

  const logsAfterRetry = await store.getAuditTrail(reqRecord.requestId);
  const assignLogs = logsAfterRetry.filter((e) => e.action === "COORDINATOR_ASSIGNED");
  assert.equal(assignLogs.length, 1);
  assert.equal(assignLogs[0].metadata?.assignedCoordinatorId, "COORD-APOLLO-1");
});
