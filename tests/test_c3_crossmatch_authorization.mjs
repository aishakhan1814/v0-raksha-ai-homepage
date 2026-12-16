import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "node:test";

import {
  CoordinationStore,
  CoordinationPersistenceUnavailableError,
} from "../lib/coordination/store.ts";
import { CoordinationEngine, setCoordinationEngineForTesting } from "../lib/coordination/engine.ts";
import { NotificationDispatcher } from "../lib/coordination/notifications/dispatcher.ts";
import { MockNotificationProvider } from "../lib/coordination/notifications/mock-provider.ts";
import { signJWT, JWT_SECRET } from "../lib/auth.ts";
import { POST as crossmatchPost } from "../app/api/coordination/requests/[requestId]/crossmatch/route.ts";
import { POST as authorizeUnitPost } from "../app/api/coordination/requests/[requestId]/authorize-unit/route.ts";

let testDataDir;
beforeEach(() => {
  testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rakshai-c3-lab-"));
});
afterEach(() => {
  setCoordinationEngineForTesting(null);
  if (testDataDir) fs.rmSync(testDataDir, { recursive: true, force: true });
  testDataDir = undefined;
});

function createHarness() {
  const store = new CoordinationStore({ dataDir: testDataDir, useMongo: false });
  const dispatcher = new NotificationDispatcher({
    provider: new MockNotificationProvider(),
    maxRetries: 1,
    initialBackoffMs: 5,
  });
  const engine = new CoordinationEngine(store, dispatcher);
  setCoordinationEngineForTesting(engine);

  store.setDonors([
    {
      donorId: "DNR-C3-001",
      firstName: "Rajesh",
      lastName: "Kumar",
      bloodType: "B+",
      city: "Hyderabad",
      phone: "+919876543210",
      hasConditions: "no",
      lastDonated: "2024-01-01",
      consentNotify: true,
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    },
    {
      donorId: "DNR-C3-002",
      firstName: "Pooja",
      lastName: "Rao",
      bloodType: "O+",
      city: "Hyderabad",
      phone: "+919876543220",
      hasConditions: "no",
      lastDonated: "2023-11-15",
      consentNotify: true,
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    },
  ]);

  return { store, engine };
}

async function setupDonatedRequest(engine, unitId = "UNIT-C3-1001") {
  const coordActor = {
    userId: "COORD-APOLLO-1",
    role: "coordinator",
    organizationId: "ORG-APOLLO",
    siteId: "SITE-HYD",
  };
  const bcActor = {
    userId: "BC-APOLLO-1",
    role: "blood_centre",
    organizationId: "ORG-APOLLO",
    siteId: "SITE-HYD",
  };

  const req = await engine.createRequest(
    {
      patientId: "PAT-C3-001",
      patientName: "Arjun Sharma",
      bloodGroup: "B+",
      city: "Hyderabad",
      hospital: "Apollo Hospital Jubilee Hills",
      unitsRequired: 1,
      urgency: "URGENT",
      organizationId: "ORG-APOLLO",
      orgId: "ORG-APOLLO",
      siteId: "SITE-HYD",
      antibodyHistoryStatus: "recorded",
      antibodyHistory: [],
    },
    coordActor
  );

  await engine.generateMatches(req.requestId, coordActor, { maxPrimary: 1, maxBackup: 5 });
  await engine.coordinatorReview(req.requestId, "APPROVE", coordActor, {
    selectedDonorIds: ["DNR-C3-001"],
  });
  await engine.dispatchOutreach(req.requestId, coordActor);
  await engine.recordDonorResponse(
    req.requestId,
    "DNR-C3-001",
    "ACCEPTED",
    { userId: "DNR-C3-001", role: "donor" },
    "Accepted"
  );
  await engine.recordScreeningOutcome(req.requestId, "DNR-C3-001", "PASSED", bcActor);
  await engine.recordDonation(req.requestId, "DNR-C3-001", unitId, bcActor, {
    collectedUnits: 1,
    collectedAt: new Date(Date.now() - 60_000).toISOString(),
  });

  return engine.getStore().getRequest(req.requestId);
}

test("C3.1 Valid lab crossmatch compatible -> unit authorization -> completeRequest succeeds", async () => {
  const { engine } = createHarness();
  const reqRecord = await setupDonatedRequest(engine, "UNIT-C3-1001");

  const labToken = signJWT(
    {
      userId: "LAB-APOLLO-1",
      role: "lab",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    },
    JWT_SECRET
  );

  const xmRes = await crossmatchPost(
    new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/crossmatch`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${labToken}` },
      body: JSON.stringify({
        unitId: "UNIT-C3-1001",
        compatible: true,
        notes: "IAT negative, major crossmatch compatible",
      }),
    }),
    { params: Promise.resolve({ requestId: reqRecord.requestId }) }
  );
  assert.equal(xmRes.status, 200);
  const xmData = await xmRes.json();
  assert.equal(xmData.request.collectedUnits[0].status, "COMPATIBLE");

  const scheduledAt = new Date(Date.now() + 3_600_000).toISOString();
  const authRes = await authorizeUnitPost(
    new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/authorize-unit`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${labToken}` },
      body: JSON.stringify({
        unitId: "UNIT-C3-1001",
        transfusionScheduledAt: scheduledAt,
        notes: "Cleared for Day-Care Transfusion Bay 2",
      }),
    }),
    { params: Promise.resolve({ requestId: reqRecord.requestId }) }
  );
  assert.equal(authRes.status, 200);
  const authData = await authRes.json();
  assert.equal(authData.request.unitAuthorized, true);
  assert.equal(authData.request.authorizedUnitId, "UNIT-C3-1001");
  assert.equal(authData.request.authorizedBy, "LAB-APOLLO-1");
  assert.equal(authData.request.collectedUnits[0].status, "AUTHORIZED");

  const completed = await engine.completeRequest(
    reqRecord.requestId,
    {
      userId: "COORD-APOLLO-1",
      role: "coordinator",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    },
    "Verified transfusion completed"
  );
  assert.equal(completed.status, "COMPLETED");
  const actions = completed.auditTrail.map((a) => a.action);
  assert.ok(actions.includes("CROSSMATCH_COMPATIBLE"));
  assert.ok(actions.includes("UNIT_AUTHORIZED"));
  assert.ok(actions.includes("REQUEST_COMPLETED"));
});

test("C3.2 completeRequest and authorizeUnit reject premature execution without compatible crossmatch & authorization", async () => {
  const { engine } = createHarness();
  const reqRecord = await setupDonatedRequest(engine, "UNIT-C3-2001");

  const labToken = signJWT(
    {
      userId: "LAB-APOLLO-1",
      role: "lab",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    },
    JWT_SECRET
  );

  // authorizeUnit before crossmatch -> 400
  const prematureAuthRes = await authorizeUnitPost(
    new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/authorize-unit`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${labToken}` },
      body: JSON.stringify({ unitId: "UNIT-C3-2001" }),
    }),
    { params: Promise.resolve({ requestId: reqRecord.requestId }) }
  );
  assert.equal(prematureAuthRes.status, 400);

  // completeRequest before unitAuthorized -> throws
  await assert.rejects(
    async () => {
      await engine.completeRequest(reqRecord.requestId, {
        userId: "COORD-APOLLO-1",
        role: "coordinator",
        organizationId: "ORG-APOLLO",
        siteId: "SITE-HYD",
      });
    },
    /before a compatible unit is authorized/
  );
});

test("C3.3 Incompatible crossmatch quarantines unit, blocks authorization, and triggers backup promotion", async () => {
  const { engine } = createHarness();
  const reqRecord = await setupDonatedRequest(engine, "UNIT-C3-3001");

  const labToken = signJWT(
    {
      userId: "LAB-APOLLO-1",
      role: "lab",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    },
    JWT_SECRET
  );

  const xmFailRes = await crossmatchPost(
    new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/crossmatch`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${labToken}` },
      body: JSON.stringify({
        unitId: "UNIT-C3-3001",
        compatible: false,
        notes: "Anti-K incompatibility detected",
      }),
    }),
    { params: Promise.resolve({ requestId: reqRecord.requestId }) }
  );
  assert.equal(xmFailRes.status, 200);
  const xmFailData = await xmFailRes.json();
  assert.equal(xmFailData.request.collectedUnits[0].status, "QUARANTINED");

  const promoted = xmFailData.request.candidates.find((c) => c.donorId === "DNR-C3-002");
  assert.ok(promoted, "Expected backup donor DNR-C3-002 to be promoted on incompatible crossmatch");

  // Authorizing quarantined unit -> 400
  const authQuarantinedRes = await authorizeUnitPost(
    new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/authorize-unit`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${labToken}` },
      body: JSON.stringify({ unitId: "UNIT-C3-3001" }),
    }),
    { params: Promise.resolve({ requestId: reqRecord.requestId }) }
  );
  assert.equal(authQuarantinedRes.status, 400);
});

test("C3.4 Duplicate idempotent submissions succeed (200) while conflicting outcomes return 409 Conflict", async () => {
  const { engine } = createHarness();
  const reqRecord = await setupDonatedRequest(engine, "UNIT-C3-4001");

  const labToken = signJWT(
    {
      userId: "LAB-APOLLO-1",
      role: "lab",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    },
    JWT_SECRET
  );

  // Record compatible crossmatch
  assert.equal(
    (
      await crossmatchPost(
        new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/crossmatch`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${labToken}` },
          body: JSON.stringify({ unitId: "UNIT-C3-4001", compatible: true }),
        }),
        { params: Promise.resolve({ requestId: reqRecord.requestId }) }
      )
    ).status,
    200
  );

  // Idempotent repeat -> 200 without duplicating clinicalEvents
  const repeatXm = await crossmatchPost(
    new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/crossmatch`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${labToken}` },
      body: JSON.stringify({ unitId: "UNIT-C3-4001", compatible: true }),
    }),
    { params: Promise.resolve({ requestId: reqRecord.requestId }) }
  );
  assert.equal(repeatXm.status, 200);
  const repeatData = await repeatXm.json();
  assert.equal(
    repeatData.request.clinicalEvents.filter((e) => e.type === "CROSSMATCH").length,
    1
  );

  // Conflicting outcome (compatible: false) -> 409 Conflict
  const conflictXm = await crossmatchPost(
    new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/crossmatch`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${labToken}` },
      body: JSON.stringify({ unitId: "UNIT-C3-4001", compatible: false }),
    }),
    { params: Promise.resolve({ requestId: reqRecord.requestId }) }
  );
  assert.equal(conflictXm.status, 409);

  // Authorize unit & idempotent repeat -> 200
  assert.equal(
    (
      await authorizeUnitPost(
        new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/authorize-unit`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${labToken}` },
          body: JSON.stringify({ unitId: "UNIT-C3-4001" }),
        }),
        { params: Promise.resolve({ requestId: reqRecord.requestId }) }
      )
    ).status,
    200
  );
  assert.equal(
    (
      await authorizeUnitPost(
        new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/authorize-unit`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${labToken}` },
          body: JSON.stringify({ unitId: "UNIT-C3-4001" }),
        }),
        { params: Promise.resolve({ requestId: reqRecord.requestId }) }
      )
    ).status,
    200
  );
});

test("C3.5 Unauthorized roles (blood_centre, patient, donor, unauth) and cross-org/site lab staff are denied (401/403)", async () => {
  const { engine } = createHarness();
  const reqRecord = await setupDonatedRequest(engine, "UNIT-C3-5001");

  // Unauthenticated -> 401
  assert.equal(
    (
      await crossmatchPost(
        new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/crossmatch`, {
          method: "POST",
          body: JSON.stringify({ unitId: "UNIT-C3-5001", compatible: true }),
        }),
        { params: Promise.resolve({ requestId: reqRecord.requestId }) }
      )
    ).status,
    401
  );

  // blood_centre, patient, donor -> 403 on crossmatch & authorize-unit
  for (const role of ["blood_centre", "patient", "donor"]) {
    const token = signJWT(
      { userId: `USER-${role}`, role, organizationId: "ORG-APOLLO", siteId: "SITE-HYD" },
      JWT_SECRET
    );
    const xmRes = await crossmatchPost(
      new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/crossmatch`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ unitId: "UNIT-C3-5001", compatible: true }),
      }),
      { params: Promise.resolve({ requestId: reqRecord.requestId }) }
    );
    assert.equal(xmRes.status, 403, `Expected 403 for ${role} on crossmatch`);

    const authRes = await authorizeUnitPost(
      new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/authorize-unit`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ unitId: "UNIT-C3-5001" }),
      }),
      { params: Promise.resolve({ requestId: reqRecord.requestId }) }
    );
    assert.equal(authRes.status, 403, `Expected 403 for ${role} on authorize-unit`);
  }

  // Cross-org and cross-site lab staff -> 403
  for (const scope of [
    { organizationId: "ORG-OTHER", siteId: "SITE-HYD" },
    { organizationId: "ORG-APOLLO", siteId: "SITE-BLR" },
  ]) {
    const token = signJWT({ userId: "LAB-OTHER", role: "lab", ...scope }, JWT_SECRET);
    const xmRes = await crossmatchPost(
      new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/crossmatch`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ unitId: "UNIT-C3-5001", compatible: true }),
      }),
      { params: Promise.resolve({ requestId: reqRecord.requestId }) }
    );
    assert.equal(xmRes.status, 403);
  }
});

test("C3.6 Production MongoDB outage fails closed (503) and post-CAS saveClinicalEvent failure reconciles on retry", async () => {
  // 1. MongoDB authorization lookup failure -> 503
  const failingMongoStore = new CoordinationStore({
    useMongo: true,
    dbProvider: async () => {
      throw new Error("Simulated MongoDB outage");
    },
  });
  const dispatcher = new NotificationDispatcher({
    provider: new MockNotificationProvider(),
    maxRetries: 1,
    initialBackoffMs: 5,
  });
  setCoordinationEngineForTesting(new CoordinationEngine(failingMongoStore, dispatcher));

  const labToken = signJWT(
    { userId: "LAB-APOLLO-1", role: "lab", organizationId: "ORG-APOLLO", siteId: "SITE-HYD" },
    JWT_SECRET
  );

  assert.equal(
    (
      await crossmatchPost(
        new Request("http://localhost/api/coordination/requests/REQ-OUTAGE/crossmatch", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${labToken}` },
          body: JSON.stringify({ unitId: "UNIT-1", compatible: true }),
        }),
        { params: Promise.resolve({ requestId: "REQ-OUTAGE" }) }
      )
    ).status,
    503
  );
  assert.equal(
    (
      await authorizeUnitPost(
        new Request("http://localhost/api/coordination/requests/REQ-OUTAGE/authorize-unit", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${labToken}` },
          body: JSON.stringify({ unitId: "UNIT-1" }),
        }),
        { params: Promise.resolve({ requestId: "REQ-OUTAGE" }) }
      )
    ).status,
    503
  );

  // 2. Post-CAS saveClinicalEvent failure -> 503, then retry reconciles cleanly -> 200
  const { engine, store } = createHarness();
  const reqRecord = await setupDonatedRequest(engine, "UNIT-C3-6001");

  const origSaveClinical = store.saveClinicalEvent.bind(store);
  let failClinical = true;
  store.saveClinicalEvent = async (ev) => {
    if (failClinical) {
      throw new CoordinationPersistenceUnavailableError("Simulated transient clinical event failure");
    }
    return origSaveClinical(ev);
  };

  const firstXm = await crossmatchPost(
    new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/crossmatch`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${labToken}` },
      body: JSON.stringify({ unitId: "UNIT-C3-6001", compatible: true }),
    }),
    { params: Promise.resolve({ requestId: reqRecord.requestId }) }
  );
  assert.equal(firstXm.status, 503);

  failClinical = false;
  const retryXm = await crossmatchPost(
    new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/crossmatch`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${labToken}` },
      body: JSON.stringify({ unitId: "UNIT-C3-6001", compatible: true }),
    }),
    { params: Promise.resolve({ requestId: reqRecord.requestId }) }
  );
  assert.equal(retryXm.status, 200);
  const logs = await store.getAuditTrail(reqRecord.requestId);
  assert.equal(logs.filter((e) => e.action === "CROSSMATCH_COMPATIBLE").length, 1);
});

test("C3.7 Multiple collected units can be crossmatched and authorized independently", async () => {
  const { engine } = createHarness();
  const reqRecord = await setupDonatedRequest(engine, "UNIT-MULTI-1");

  const bcActor = {
    userId: "BC-APOLLO-1",
    role: "blood_centre",
    organizationId: "ORG-APOLLO",
    siteId: "SITE-HYD",
  };
  await engine.recordDonation(reqRecord.requestId, "DNR-C3-001", "UNIT-MULTI-2", bcActor, {
    collectedUnits: 1,
    collectedAt: new Date(Date.now() - 30_000).toISOString(),
  });

  const labToken = signJWT(
    { userId: "LAB-APOLLO-1", role: "lab", organizationId: "ORG-APOLLO", siteId: "SITE-HYD" },
    JWT_SECRET
  );

  for (const unitId of ["UNIT-MULTI-1", "UNIT-MULTI-2"]) {
    const xm = await crossmatchPost(
      new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/crossmatch`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${labToken}` },
        body: JSON.stringify({ unitId, compatible: true }),
      }),
      { params: Promise.resolve({ requestId: reqRecord.requestId }) }
    );
    assert.equal(xm.status, 200);

    const auth = await authorizeUnitPost(
      new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/authorize-unit`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${labToken}` },
        body: JSON.stringify({ unitId }),
      }),
      { params: Promise.resolve({ requestId: reqRecord.requestId }) }
    );
    assert.equal(auth.status, 200);
  }

  const finalReq = await engine.getStore().getRequest(reqRecord.requestId);
  assert.equal(finalReq.unitAuthorized, true);
  assert.deepEqual(finalReq.authorizedUnitIds, ["UNIT-MULTI-1", "UNIT-MULTI-2"]);
  assert.equal(finalReq.collectedUnits.every((u) => u.status === "AUTHORIZED"), true);
});
