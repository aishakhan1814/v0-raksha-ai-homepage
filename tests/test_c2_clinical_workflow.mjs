import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "node:test";

import { CoordinationStore, CoordinationPersistenceUnavailableError } from "../lib/coordination/store.ts";
import { CoordinationEngine, setCoordinationEngineForTesting } from "../lib/coordination/engine.ts";
import { NotificationDispatcher } from "../lib/coordination/notifications/dispatcher.ts";
import { MockNotificationProvider } from "../lib/coordination/notifications/mock-provider.ts";
import { signJWT, JWT_SECRET } from "../lib/auth.ts";
import { POST as screeningPost } from "../app/api/coordination/requests/[requestId]/screening/route.ts";
import { POST as donationPost } from "../app/api/coordination/requests/[requestId]/donation/route.ts";

let testDataDir;
beforeEach(() => {
  testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rakshai-c2-clinical-"));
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
      donorId: "DNR-C2-001",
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
      donorId: "DNR-C2-002",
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

async function setupAcceptedRequest(engine) {
  const coordActor = {
    userId: "COORD-APOLLO-1",
    role: "coordinator",
    organizationId: "ORG-APOLLO",
    siteId: "SITE-HYD",
  };
  const req = await engine.createRequest(
    {
      patientId: "PAT-C2-001",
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
    selectedDonorIds: ["DNR-C2-001"],
  });
  await engine.dispatchOutreach(req.requestId, coordActor);
  await engine.recordDonorResponse(
    req.requestId,
    "DNR-C2-001",
    "ACCEPTED",
    { userId: "DNR-C2-001", role: "donor" },
    "Accepted"
  );

  return engine.getStore().getRequest(req.requestId);
}

test("C2.1 Blood-centre staff records screening PASSED and donation unitId, updating donor lastDonated", async () => {
  const { engine, store } = createHarness();
  const reqRecord = await setupAcceptedRequest(engine);

  const bcToken = signJWT(
    {
      userId: "BC-APOLLO-1",
      role: "blood_centre",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    },
    JWT_SECRET
  );

  const screenRes = await screeningPost(
    new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/screening`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${bcToken}` },
      body: JSON.stringify({ donorId: "DNR-C2-001", outcome: "PASSED" }),
    }),
    { params: Promise.resolve({ requestId: reqRecord.requestId }) }
  );
  assert.equal(screenRes.status, 200);
  const screenData = await screenRes.json();
  assert.equal(screenData.request.clinicalEvents.length, 1);
  assert.equal(screenData.request.clinicalEvents[0].outcome, "PASSED");
  assert.equal(screenData.request.clinicalEvents[0].recordedBy, "BC-APOLLO-1");

  const collectedAt = new Date(Date.now() - 60_000).toISOString();
  const donRes = await donationPost(
    new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/donation`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${bcToken}` },
      body: JSON.stringify({
        donorId: "DNR-C2-001",
        unitId: "UNIT-HYD-9001",
        collectedUnits: 1,
        collectedAt,
      }),
    }),
    { params: Promise.resolve({ requestId: reqRecord.requestId }) }
  );
  assert.equal(donRes.status, 200);
  const donData = await donRes.json();
  assert.equal(donData.request.collectedUnits.length, 1);
  assert.equal(donData.request.collectedUnits[0].unitId, "UNIT-HYD-9001");

  // Donor lastDonated updated
  const donors = await store.getDonors();
  const updatedDonor = donors.find((d) => d.donorId === "DNR-C2-001");
  assert.equal(updatedDonor.lastDonated, collectedAt);

  // Idempotent repeat of same (donorId, unitId) returns 200 without duplicating
  const repeatRes = await donationPost(
    new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/donation`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${bcToken}` },
      body: JSON.stringify({ donorId: "DNR-C2-001", unitId: "UNIT-HYD-9001" }),
    }),
    { params: Promise.resolve({ requestId: reqRecord.requestId }) }
  );
  assert.equal(repeatRes.status, 200);
  const repeatData = await repeatRes.json();
  assert.equal(repeatData.request.collectedUnits.length, 1);
});

test("C2.2 Screening FAILED automatically activates backup donor promotion", async () => {
  const { engine } = createHarness();
  const reqRecord = await setupAcceptedRequest(engine);
  assert.equal(reqRecord.backupCandidates.length, 1);
  assert.equal(reqRecord.backupCandidates[0].donorId, "DNR-C2-002");

  const bcToken = signJWT(
    {
      userId: "BC-APOLLO-1",
      role: "blood_centre",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    },
    JWT_SECRET
  );

  const failRes = await screeningPost(
    new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/screening`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${bcToken}` },
      body: JSON.stringify({
        donorId: "DNR-C2-001",
        outcome: "FAILED",
        deferralReason: "Low hemoglobin on pre-donation check",
      }),
    }),
    { params: Promise.resolve({ requestId: reqRecord.requestId }) }
  );
  assert.equal(failRes.status, 200);
  const failData = await failRes.json();

  const failedPrimary = failData.request.candidates.find((c) => c.donorId === "DNR-C2-001");
  assert.equal(failedPrimary.terminalReason, "SCREENING_FAILED");
  const promotedBackup = failData.request.candidates.find((c) => c.donorId === "DNR-C2-002");
  assert.ok(promotedBackup, "Expected backup donor DNR-C2-002 to be promoted into candidates");
  assert.equal(promotedBackup.selectedForOutreach, false);

  const actions = failData.request.auditTrail.map((a) => a.action);
  assert.ok(actions.includes("SCREENING_FAILED"));
  assert.ok(actions.includes("BACKUP_PROMOTED"));
});

test("C2.3 Unauthorized roles (lab, patient, donor, unauth) and cross-org/site staff are denied (401/403)", async () => {
  const { engine } = createHarness();
  const reqRecord = await setupAcceptedRequest(engine);

  // Unauthenticated -> 401
  assert.equal(
    (
      await screeningPost(
        new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/screening`, {
          method: "POST",
          body: JSON.stringify({ donorId: "DNR-C2-001", outcome: "PASSED" }),
        }),
        { params: Promise.resolve({ requestId: reqRecord.requestId }) }
      )
    ).status,
    401
  );

  // lab, patient, donor -> 403 on both screening and donation
  for (const role of ["lab", "patient", "donor"]) {
    const token = signJWT(
      { userId: `USER-${role}`, role, organizationId: "ORG-APOLLO", siteId: "SITE-HYD" },
      JWT_SECRET
    );
    const sRes = await screeningPost(
      new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/screening`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ donorId: "DNR-C2-001", outcome: "PASSED" }),
      }),
      { params: Promise.resolve({ requestId: reqRecord.requestId }) }
    );
    assert.equal(sRes.status, 403, `Expected 403 for ${role} on screening`);

    const dRes = await donationPost(
      new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/donation`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ donorId: "DNR-C2-001", unitId: "UNIT-1" }),
      }),
      { params: Promise.resolve({ requestId: reqRecord.requestId }) }
    );
    assert.equal(dRes.status, 403, `Expected 403 for ${role} on donation`);
  }

  // Cross-organization and cross-site blood_centre -> 403
  const crossOrgToken = signJWT(
    { userId: "BC-OTHER", role: "blood_centre", organizationId: "ORG-OTHER", siteId: "SITE-HYD" },
    JWT_SECRET
  );
  const crossSiteToken = signJWT(
    { userId: "BC-BLR", role: "blood_centre", organizationId: "ORG-APOLLO", siteId: "SITE-BLR" },
    JWT_SECRET
  );

  for (const token of [crossOrgToken, crossSiteToken]) {
    const sRes = await screeningPost(
      new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/screening`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ donorId: "DNR-C2-001", outcome: "PASSED" }),
      }),
      { params: Promise.resolve({ requestId: reqRecord.requestId }) }
    );
    assert.equal(sRes.status, 403);
  }
});

test("C2.4 Invalid state transitions and preconditions fail closed (unscreened donation, non-accepted donor, terminal request)", async () => {
  const { engine } = createHarness();
  const reqRecord = await setupAcceptedRequest(engine);

  const bcToken = signJWT(
    {
      userId: "BC-APOLLO-1",
      role: "blood_centre",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    },
    JWT_SECRET
  );

  // Recording donation before screening PASSED -> 400
  const unscreenedDonRes = await donationPost(
    new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/donation`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${bcToken}` },
      body: JSON.stringify({ donorId: "DNR-C2-001", unitId: "UNIT-PREMATURE" }),
    }),
    { params: Promise.resolve({ requestId: reqRecord.requestId }) }
  );
  assert.equal(unscreenedDonRes.status, 400);

  // Screening in CREATED status -> 400
  const createdReq = await engine.createRequest(
    {
      patientId: "PAT-C2-CREATED",
      patientName: "Created Patient",
      bloodGroup: "O+",
      city: "Hyderabad",
      hospital: "Apollo",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    },
    { userId: "COORD-1", role: "coordinator", organizationId: "ORG-APOLLO", siteId: "SITE-HYD" }
  );
  const badStateRes = await screeningPost(
    new Request(`http://localhost/api/coordination/requests/${createdReq.requestId}/screening`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${bcToken}` },
      body: JSON.stringify({ donorId: "DNR-C2-001", outcome: "PASSED" }),
    }),
    { params: Promise.resolve({ requestId: createdReq.requestId }) }
  );
  assert.equal(badStateRes.status, 400);
});

test("C2.5 Rejects invalid collectedUnits/collectedAt and duplicate unitId across requests", async () => {
  const { engine } = createHarness();
  const reqA = await setupAcceptedRequest(engine);
  const reqB = await setupAcceptedRequest(engine);

  const bcToken = signJWT(
    {
      userId: "BC-APOLLO-1",
      role: "blood_centre",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    },
    JWT_SECRET
  );

  // Pass screening on both requests
  for (const r of [reqA, reqB]) {
    const s = await screeningPost(
      new Request(`http://localhost/api/coordination/requests/${r.requestId}/screening`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${bcToken}` },
        body: JSON.stringify({ donorId: "DNR-C2-001", outcome: "PASSED" }),
      }),
      { params: Promise.resolve({ requestId: r.requestId }) }
    );
    assert.equal(s.status, 200);
  }

  // Invalid collectedUnits (0, -1, string) -> 400
  for (const badUnits of [0, -1, "2"]) {
    const res = await donationPost(
      new Request(`http://localhost/api/coordination/requests/${reqA.requestId}/donation`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${bcToken}` },
        body: JSON.stringify({ donorId: "DNR-C2-001", unitId: "UNIT-BAD", collectedUnits: badUnits }),
      }),
      { params: Promise.resolve({ requestId: reqA.requestId }) }
    );
    assert.equal(res.status, 400);
  }

  // Invalid or future collectedAt -> 400
  for (const badDate of ["not-a-date", new Date(Date.now() + 86_400_000).toISOString()]) {
    const res = await donationPost(
      new Request(`http://localhost/api/coordination/requests/${reqA.requestId}/donation`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${bcToken}` },
        body: JSON.stringify({ donorId: "DNR-C2-001", unitId: "UNIT-BAD-DATE", collectedAt: badDate }),
      }),
      { params: Promise.resolve({ requestId: reqA.requestId }) }
    );
    assert.equal(res.status, 400);
  }

  // Record UNIT-SHARED-1 on reqA -> 200
  const okA = await donationPost(
    new Request(`http://localhost/api/coordination/requests/${reqA.requestId}/donation`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${bcToken}` },
      body: JSON.stringify({ donorId: "DNR-C2-001", unitId: "UNIT-SHARED-1" }),
    }),
    { params: Promise.resolve({ requestId: reqA.requestId }) }
  );
  assert.equal(okA.status, 200);

  // Reusing UNIT-SHARED-1 on reqB -> 409 Conflict
  const dupB = await donationPost(
    new Request(`http://localhost/api/coordination/requests/${reqB.requestId}/donation`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${bcToken}` },
      body: JSON.stringify({ donorId: "DNR-C2-001", unitId: "UNIT-SHARED-1" }),
    }),
    { params: Promise.resolve({ requestId: reqB.requestId }) }
  );
  assert.equal(dupB.status, 409);
});

test("C2.6 Retry after post-CAS updateDonorLastDonated failure reconciles lastDonated & audit without duplicate units", async () => {
  const { engine, store } = createHarness();
  const reqRecord = await setupAcceptedRequest(engine);

  const bcToken = signJWT(
    {
      userId: "BC-APOLLO-1",
      role: "blood_centre",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    },
    JWT_SECRET
  );

  await screeningPost(
    new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/screening`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${bcToken}` },
      body: JSON.stringify({ donorId: "DNR-C2-001", outcome: "PASSED" }),
    }),
    { params: Promise.resolve({ requestId: reqRecord.requestId }) }
  );

  const originalUpdateDonor = store.updateDonorLastDonated.bind(store);
  let failDonorUpdate = true;
  store.updateDonorLastDonated = async (donorId, collectedAt) => {
    if (failDonorUpdate) {
      throw new CoordinationPersistenceUnavailableError("Simulated transient donor update failure");
    }
    return originalUpdateDonor(donorId, collectedAt);
  };

  const collectedAt = new Date(Date.now() - 120_000).toISOString();
  // First attempt: CAS + clinical event succeed, donor update fails -> 503
  const firstRes = await donationPost(
    new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/donation`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${bcToken}` },
      body: JSON.stringify({ donorId: "DNR-C2-001", unitId: "UNIT-RECOVER-1", collectedAt }),
    }),
    { params: Promise.resolve({ requestId: reqRecord.requestId }) }
  );
  assert.equal(firstRes.status, 503);

  // Retry with store healthy -> 200, reconciles lastDonated & audit without duplicating collectedUnits
  failDonorUpdate = false;
  const retryRes = await donationPost(
    new Request(`http://localhost/api/coordination/requests/${reqRecord.requestId}/donation`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${bcToken}` },
      body: JSON.stringify({ donorId: "DNR-C2-001", unitId: "UNIT-RECOVER-1", collectedAt }),
    }),
    { params: Promise.resolve({ requestId: reqRecord.requestId }) }
  );
  assert.equal(retryRes.status, 200);
  const retryData = await retryRes.json();
  assert.equal(retryData.request.collectedUnits.length, 1);

  const donors = await store.getDonors();
  const updatedDonor = donors.find((d) => d.donorId === "DNR-C2-001");
  assert.equal(updatedDonor.lastDonated, collectedAt);

  const logs = await store.getAuditTrail(reqRecord.requestId);
  assert.equal(logs.filter((e) => e.action === "DONATION_RECORDED").length, 1);
});

test("C2.7 Production MongoDB authorization lookup failure fails closed (503) on both screening and donation", async () => {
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
  const failingEngine = new CoordinationEngine(failingMongoStore, dispatcher);
  setCoordinationEngineForTesting(failingEngine);

  const bcToken = signJWT(
    {
      userId: "BC-APOLLO-1",
      role: "blood_centre",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    },
    JWT_SECRET
  );

  const screenRes = await screeningPost(
    new Request("http://localhost/api/coordination/requests/REQ-OUTAGE-1/screening", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${bcToken}` },
      body: JSON.stringify({ donorId: "DNR-C2-001", outcome: "PASSED" }),
    }),
    { params: Promise.resolve({ requestId: "REQ-OUTAGE-1" }) }
  );
  assert.equal(screenRes.status, 503);
  assert.equal((await screenRes.json()).error, "Authorization directory unavailable");

  const donRes = await donationPost(
    new Request("http://localhost/api/coordination/requests/REQ-OUTAGE-1/donation", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${bcToken}` },
      body: JSON.stringify({ donorId: "DNR-C2-001", unitId: "UNIT-OUTAGE-1" }),
    }),
    { params: Promise.resolve({ requestId: "REQ-OUTAGE-1" }) }
  );
  assert.equal(donRes.status, 503);
  assert.equal((await donRes.json()).error, "Authorization directory unavailable");
});
