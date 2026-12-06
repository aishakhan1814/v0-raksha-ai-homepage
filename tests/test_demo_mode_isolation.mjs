import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "node:test";

import {
  assertIsolatedDemoDatabaseTarget,
  seedDemoData,
  DemoIsolationError,
  DEMO_ORG_ID,
  DEMO_SITE_ID,
  DEMO_REQUEST_ID,
} from "../lib/demo/seed.ts";
import { signJWT, verifyJWT, JWT_SECRET } from "../lib/auth.ts";
import { getPersistentDb } from "../lib/mongodb.ts";
import { CoordinationStore } from "../lib/coordination/store.ts";
import { CoordinationEngine, setCoordinationEngineForTesting } from "../lib/coordination/engine.ts";
import { NotificationDispatcher } from "../lib/coordination/notifications/dispatcher.ts";
import { MockNotificationProvider } from "../lib/coordination/notifications/mock-provider.ts";
import { POST as signinPost } from "../app/api/auth/signin/route.ts";
import { POST as assignPost } from "../app/api/coordination/requests/[requestId]/assign/route.ts";
import { POST as screeningPost } from "../app/api/coordination/requests/[requestId]/screening/route.ts";
import { POST as donationPost } from "../app/api/coordination/requests/[requestId]/donation/route.ts";
import { POST as crossmatchPost } from "../app/api/coordination/requests/[requestId]/crossmatch/route.ts";
import { POST as authorizeUnitPost } from "../app/api/coordination/requests/[requestId]/authorize-unit/route.ts";
import { POST as completePost } from "../app/api/coordination/requests/[requestId]/complete/route.ts";
import { GET as timelineGet, buildSanitizedTimelineForRequest } from "../app/api/patient/[patientId]/timeline/route.ts";
import { GET as listRequestsGet } from "../app/api/coordination/requests/route.ts";
import { GET as getRequestByIdGet } from "../app/api/coordination/requests/[requestId]/route.ts";
import { POST as prepareWalkthroughPost } from "../app/api/demo/prepare-walkthrough/route.ts";
import { isLocalDemoClientEnabled, isPublicAuthRoute } from "../lib/demo/route-guard.ts";
import { partitionDemoTimelineRequests } from "../lib/demo/patient-timeline.ts";

let testDataDir;
const savedEnv = {};

beforeEach(() => {
  testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rakshai-demo-test-"));
  for (const k of ["ENABLE_DEMO_MODE", "NODE_ENV", "VERCEL", "VERCEL_ENV", "MONGODB_URI", "MONGODB_DB_NAME"]) {
    savedEnv[k] = process.env[k];
  }
});

afterEach(() => {
  setCoordinationEngineForTesting(null);
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  if (testDataDir) fs.rmSync(testDataDir, { recursive: true, force: true });
  testDataDir = undefined;
});

function extractCookie(res) {
  return (res.headers.get("set-cookie") || "").split(";")[0];
}

test("1. Production, Vercel, and remote/production MongoDB targets are strictly rejected", () => {
  // Missing ENABLE_DEMO_MODE
  delete process.env.ENABLE_DEMO_MODE;
  assert.throws(() => assertIsolatedDemoDatabaseTarget({ uri: "mongodb://127.0.0.1:27017/raksha_demo" }), DemoIsolationError);

  process.env.ENABLE_DEMO_MODE = "true";

  // Production / Vercel lockouts
  process.env.NODE_ENV = "production";
  assert.throws(() => assertIsolatedDemoDatabaseTarget({ uri: "mongodb://127.0.0.1:27017/raksha_demo" }), DemoIsolationError);
  process.env.NODE_ENV = "test";

  process.env.VERCEL = "1";
  assert.throws(() => assertIsolatedDemoDatabaseTarget({ uri: "mongodb://127.0.0.1:27017/raksha_demo" }), DemoIsolationError);
  delete process.env.VERCEL;

  process.env.VERCEL_ENV = "preview";
  assert.throws(() => assertIsolatedDemoDatabaseTarget({ uri: "mongodb://127.0.0.1:27017/raksha_demo" }), DemoIsolationError);
  delete process.env.VERCEL_ENV;

  // Remote Atlas SRV URI rejected
  assert.throws(
    () => assertIsolatedDemoDatabaseTarget({ uri: "mongodb+srv://user:pass@cluster0.mongodb.net/raksha_demo" }),
    DemoIsolationError
  );

  // Remote host rejected
  assert.throws(
    () => assertIsolatedDemoDatabaseTarget({ uri: "mongodb://db.example.com:27017/raksha_demo" }),
    DemoIsolationError
  );

  // Production DB name 'raksha' rejected even on localhost
  assert.throws(
    () => assertIsolatedDemoDatabaseTarget({ uri: "mongodb://127.0.0.1:27017/raksha" }),
    DemoIsolationError
  );

  // Local loopback + allowlisted demo DB passes
  const ok = assertIsolatedDemoDatabaseTarget({ uri: "mongodb://127.0.0.1:27017/raksha_demo" });
  assert.equal(ok.mode, "local_mongodb");
  assert.equal(ok.databaseName, "raksha_demo");
});

test("2. Demo JWTs are rejected in production or when ENABLE_DEMO_MODE is disabled", () => {
  process.env.ENABLE_DEMO_MODE = "true";
  const demoToken = signJWT(
    {
      userId: "COORD-DEMO-01",
      role: "coordinator",
      organizationId: DEMO_ORG_ID,
      siteId: DEMO_SITE_ID,
      isDemo: true,
    },
    JWT_SECRET
  );

  // Valid in local demo mode
  const verified = verifyJWT(demoToken, JWT_SECRET);
  assert.equal(verified.isDemo, true);

  // Rejected when ENABLE_DEMO_MODE is off
  delete process.env.ENABLE_DEMO_MODE;
  assert.throws(() => verifyJWT(demoToken, JWT_SECRET), /invalid_token/);

  // Rejected in production even if ENABLE_DEMO_MODE is set
  process.env.ENABLE_DEMO_MODE = "true";
  process.env.NODE_ENV = "production";
  assert.throws(() => verifyJWT(demoToken, JWT_SECRET), /invalid_token/);
});

test("3. Seeding is idempotent, labels synthetic data, sets consentNotify=false, and enforces demo/real isolation across C1-C4", async () => {
  process.env.ENABLE_DEMO_MODE = "true";
  const db = await getPersistentDb();

  const store = new CoordinationStore({ dataDir: testDataDir, useMongo: false });
  const engine = new CoordinationEngine(
    store,
    new NotificationDispatcher({ provider: new MockNotificationProvider(), maxRetries: 1, initialBackoffMs: 5 })
  );
  setCoordinationEngineForTesting(engine);

  await assert.rejects(
    () => seedDemoData({ db }),
    (err) => err instanceof DemoIsolationError && err.message.includes("DEMO_ACCOUNT_PASSWORD")
  );
  await assert.rejects(
    () => seedDemoData({ db, demoPassword: "short123" }),
    (err) => err instanceof DemoIsolationError && err.message.includes("12 characters")
  );

  const testDemoPassword = "TestOnlyDemoPassword123!";
  const seed1 = await seedDemoData({ db, demoPassword: testDemoPassword });
  assert.equal(seed1.success, true);

  // Sync seeded demo request into file/in-memory CoordinationStore for this test harness
  const seededReq = await db.collection("blood_requests").findOne({ requestId: DEMO_REQUEST_ID });
  assert.ok(seededReq);
  assert.equal(seededReq.isDemo, true);
  assert.equal(seededReq.demoLabel, "SIMULATED_ACADEMIC_DEMO");
  await store.saveRequest(seededReq);

  // Repeated seed does not overwrite or duplicate
  const seed2 = await seedDemoData({ db, demoPassword: testDemoPassword });
  assert.equal(seed2.success, true);
  assert.equal(await db.collection("coordinators").countDocuments({ coordinatorId: "COORD-DEMO-01" }), 1);

  // All demo donors have consentNotify === false
  const demoDonors = await db.collection("donors").find({ isDemo: true }).toArray();
  assert.equal(demoDonors.length, 2);
  assert.equal(demoDonors.every((d) => d.consentNotify === false && d.isDemo === true), true);

  // Real coordinator cannot access demo request (403)
  await db.collection("coordinators").deleteMany({ coordinatorId: "COORD-REAL-1" });
  await db.collection("coordinators").insertOne({
    coordinatorId: "COORD-REAL-1",
    email: "real.coord@apollo.test",
    role: "coordinator",
    organizationId: DEMO_ORG_ID, // even with colliding orgId, !isDemo vs isDemo blocks!
    siteId: DEMO_SITE_ID,
  });
  const realCoordToken = signJWT(
    {
      userId: "COORD-REAL-1",
      email: "real.coord@apollo.test",
      role: "coordinator",
      organizationId: DEMO_ORG_ID,
      siteId: DEMO_SITE_ID,
    },
    JWT_SECRET
  );
  const crossAssign = await assignPost(
    new Request(`http://localhost/api/coordination/requests/${DEMO_REQUEST_ID}/assign`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${realCoordToken}` },
      body: JSON.stringify({}),
    }),
    { params: Promise.resolve({ requestId: DEMO_REQUEST_ID }) }
  );
  assert.equal(crossAssign.status, 403);

  // Sign in as Demo Coordinator -> C1 assign
  const coordSignin = await signinPost(
    new Request("http://localhost/api/auth/signin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        identifier: seed1.credentials.coordinator.email,
        password: seed1.credentials.coordinator.password,
        accountType: "coordinator",
      }),
    })
  );
  assert.equal(coordSignin.status, 200);
  const coordCookie = extractCookie(coordSignin);
  assert.equal((await coordSignin.json()).isDemo, true);

  const assignRes = await assignPost(
    new Request(`http://localhost/api/coordination/requests/${DEMO_REQUEST_ID}/assign`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: coordCookie },
      body: JSON.stringify({}),
    }),
    { params: Promise.resolve({ requestId: DEMO_REQUEST_ID }) }
  );
  assert.equal(assignRes.status, 200);

  // Sign in as Demo Blood Centre -> C2 screening & donation
  const bcSignin = await signinPost(
    new Request("http://localhost/api/auth/signin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        identifier: seed1.credentials.bloodCentre.email,
        password: seed1.credentials.bloodCentre.password,
        accountType: "blood_centre",
      }),
    })
  );
  assert.equal(bcSignin.status, 200);
  const bcCookie = extractCookie(bcSignin);

  assert.equal(
    (
      await screeningPost(
        new Request(`http://localhost/api/coordination/requests/${DEMO_REQUEST_ID}/screening`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: bcCookie },
          body: JSON.stringify({ donorId: "DNR-DEMO-001", outcome: "PASSED" }),
        }),
        { params: Promise.resolve({ requestId: DEMO_REQUEST_ID }) }
      )
    ).status,
    200
  );

  assert.equal(
    (
      await donationPost(
        new Request(`http://localhost/api/coordination/requests/${DEMO_REQUEST_ID}/donation`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: bcCookie },
          body: JSON.stringify({
            donorId: "DNR-DEMO-001",
            unitId: "UNIT-DEMO-SIM-001",
            collectedUnits: 1,
            collectedAt: new Date(Date.now() - 60_000).toISOString(),
          }),
        }),
        { params: Promise.resolve({ requestId: DEMO_REQUEST_ID }) }
      )
    ).status,
    200
  );

  // Sign in as Demo Lab -> C3 crossmatch & authorize-unit
  const labSignin = await signinPost(
    new Request("http://localhost/api/auth/signin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        identifier: seed1.credentials.lab.email,
        password: seed1.credentials.lab.password,
        accountType: "lab",
      }),
    })
  );
  assert.equal(labSignin.status, 200);
  const labCookie = extractCookie(labSignin);

  assert.equal(
    (
      await crossmatchPost(
        new Request(`http://localhost/api/coordination/requests/${DEMO_REQUEST_ID}/crossmatch`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: labCookie },
          body: JSON.stringify({ unitId: "UNIT-DEMO-SIM-001", compatible: true }),
        }),
        { params: Promise.resolve({ requestId: DEMO_REQUEST_ID }) }
      )
    ).status,
    200
  );

  assert.equal(
    (
      await authorizeUnitPost(
        new Request(`http://localhost/api/coordination/requests/${DEMO_REQUEST_ID}/authorize-unit`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: labCookie },
          body: JSON.stringify({ unitId: "UNIT-DEMO-SIM-001" }),
        }),
        { params: Promise.resolve({ requestId: DEMO_REQUEST_ID }) }
      )
    ).status,
    200
  );

  // Complete request as Demo Coordinator
  assert.equal(
    (
      await completePost(
        new Request(`http://localhost/api/coordination/requests/${DEMO_REQUEST_ID}/complete`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: coordCookie },
          body: JSON.stringify({ notes: "Simulated demo completion" }),
        }),
        { params: Promise.resolve({ requestId: DEMO_REQUEST_ID }) }
      )
    ).status,
    200
  );

  // Sign in as Demo Patient -> C4 timeline
  const patSignin = await signinPost(
    new Request("http://localhost/api/auth/signin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        identifier: seed1.credentials.patient.email,
        password: seed1.credentials.patient.password,
        accountType: "patient",
      }),
    })
  );
  assert.equal(patSignin.status, 200);
  const patCookie = extractCookie(patSignin);

  const tlRes = await timelineGet(
    new Request("http://localhost/api/patient/PAT-DEMO-001/timeline", {
      headers: { Cookie: patCookie },
    }),
    { params: Promise.resolve({ patientId: "PAT-DEMO-001" }) }
  );
  assert.equal(tlRes.status, 200);
  const tlData = await tlRes.json();
  assert.equal(tlData.requests.length, 1);
  const labels = tlData.requests[0].events.map((e) => e.label);
  assert.ok(labels.includes("Coordinator Assigned"));
  assert.ok(labels.includes("Screening Passed"));
  assert.ok(labels.includes("Donation Completed"));
  assert.ok(labels.includes("Crossmatch Compatible"));
  assert.ok(labels.includes("Unit Authorized"));
  assert.ok(labels.includes("Transfusion Fulfilled"));
  assert.equal(JSON.stringify(tlData).includes("UNIT-DEMO-SIM-001"), false);
});

test("AuthGate /demo public-route guard allows local demo mode only and blocks production/preview", () => {
  const localDemoFlags = {
    nodeEnv: "development",
    nextPublicDemoMode: "true",
    nextPublicVercelEnv: undefined,
  };
  assert.equal(isLocalDemoClientEnabled(localDemoFlags), true);
  assert.equal(isPublicAuthRoute("/demo", localDemoFlags), true);
  assert.equal(isPublicAuthRoute("/console", localDemoFlags), false);
  assert.equal(isPublicAuthRoute("/dashboard/patient", localDemoFlags), false);

  // Disabled when NEXT_PUBLIC_DEMO_MODE is not "true"
  assert.equal(
    isPublicAuthRoute("/demo", { nodeEnv: "development", nextPublicDemoMode: "false" }),
    false
  );
  // Blocked in production builds even if NEXT_PUBLIC_DEMO_MODE is "true"
  assert.equal(
    isPublicAuthRoute("/demo", { nodeEnv: "production", nextPublicDemoMode: "true" }),
    false
  );
  // Blocked in Vercel Preview and Production even if NODE_ENV !== "production"
  assert.equal(
    isPublicAuthRoute("/demo", {
      nodeEnv: "development",
      nextPublicDemoMode: "true",
      nextPublicVercelEnv: "preview",
    }),
    false
  );
  assert.equal(
    isPublicAuthRoute("/demo", {
      nodeEnv: "development",
      nextPublicDemoMode: "true",
      nextPublicVercelEnv: "production",
    }),
    false
  );
  // Existing public routes stay unchanged
  assert.equal(isPublicAuthRoute("/signin", { nodeEnv: "production" }), true);
  assert.equal(isPublicAuthRoute("/demo/coordinator", localDemoFlags), true);
  assert.equal(isPublicAuthRoute("/demo/blood-centre", localDemoFlags), true);
  assert.equal(isPublicAuthRoute("/demo/lab", localDemoFlags), true);
  assert.equal(isPublicAuthRoute("/demo/patient", localDemoFlags), true);
  assert.equal(
    isPublicAuthRoute("/demo/coordinator", { nodeEnv: "production", nextPublicDemoMode: "true" }),
    false
  );
  assert.equal(
    isPublicAuthRoute("/demo/lab", {
      nodeEnv: "development",
      nextPublicDemoMode: "true",
      nextPublicVercelEnv: "preview",
    }),
    false
  );
});

test("prepare-walkthrough rejects unauthenticated, real-coordinator, and production/Vercel requests", async () => {
  // Unauthenticated -> 401
  const unauthRes = await prepareWalkthroughPost(
    new Request("http://localhost/api/demo/prepare-walkthrough", { method: "POST" })
  );
  assert.equal(unauthRes.status, 401);

  // Real coordinator (no isDemo) -> 403
  const realCoordToken = signJWT(
    {
      userId: "COORD-REAL-1",
      email: "real.coord@hospital.org",
      role: "coordinator",
      organizationId: "ORG-REAL-1",
      orgId: "ORG-REAL-1",
      siteId: "SITE-REAL-1",
    },
    JWT_SECRET,
    3600
  );
  const realRes = await prepareWalkthroughPost(
    new Request("http://localhost/api/demo/prepare-walkthrough", {
      method: "POST",
      headers: { Authorization: `Bearer ${realCoordToken}` },
    })
  );
  assert.equal(realRes.status, 403);

  // Demo coordinator on Vercel Preview -> 403
  const demoCoordToken = signJWT(
    {
      userId: "COORD-DEMO-001",
      email: "demo.coordinator@demo.rakshai.local",
      role: "coordinator",
      organizationId: DEMO_ORG_ID,
      orgId: DEMO_ORG_ID,
      siteId: DEMO_SITE_ID,
      isDemo: true,
    },
    JWT_SECRET,
    3600
  );
  const prevVercel = process.env.VERCEL_ENV;
  process.env.VERCEL_ENV = "preview";
  try {
    const previewRes = await prepareWalkthroughPost(
      new Request("http://localhost/api/demo/prepare-walkthrough", {
        method: "POST",
        headers: { Authorization: `Bearer ${demoCoordToken}` },
      })
    );
    assert.equal(previewRes.status, 401);
  } finally {
    if (prevVercel === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = prevVercel;
  }
});

test("blood_centre/lab scoped request reads and patient ownership isolation work across demo/real boundaries", async () => {
  const prevDemo = process.env.ENABLE_DEMO_MODE;
  process.env.ENABLE_DEMO_MODE = "true";
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "raksha-demo-read-"));
  try {
    const db = await getPersistentDb();
    const seed = await seedDemoData({
      db,
      uri: "mongodb://127.0.0.1:27017/raksha_demo",
      demoPassword: "TestOnlyDemoPassword123!",
    });
    const seededReq = await db.collection("blood_requests").findOne({ requestId: DEMO_REQUEST_ID });
    const store = new CoordinationStore({ dataDir: tmpDir, useMongo: false });
    await store.saveRequest(seededReq);
    setCoordinationEngineForTesting(
      new CoordinationEngine(store, new NotificationDispatcher(new MockNotificationProvider()))
    );

    // Blood-centre demo sign-in can list & read scoped demo request
    const bcSignin = await signinPost(
      new Request("http://localhost/api/auth/signin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          identifier: seed.credentials.bloodCentre.email,
          password: seed.credentials.bloodCentre.password,
          accountType: "blood_centre",
        }),
      })
    );
    assert.equal(bcSignin.status, 200);
    const bcCookie = extractCookie(bcSignin);

    const listRes = await listRequestsGet(
      new Request("http://localhost/api/coordination/requests", { headers: { Cookie: bcCookie } })
    );
    assert.equal(listRes.status, 200);
    const listData = await listRes.json();
    assert.ok(listData.requests.some((r) => r.requestId === DEMO_REQUEST_ID));

    const getRes = await getRequestByIdGet(
      new Request(`http://localhost/api/coordination/requests/${DEMO_REQUEST_ID}`, {
        headers: { Cookie: bcCookie },
      }),
      { params: Promise.resolve({ requestId: DEMO_REQUEST_ID }) }
    );
    assert.equal(getRes.status, 200);

    // Patient PAT-DEMO-001 cannot read another patient's timeline
    const patSignin = await signinPost(
      new Request("http://localhost/api/auth/signin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          identifier: seed.credentials.patient.email,
          password: seed.credentials.patient.password,
          accountType: "patient",
        }),
      })
    );
    assert.equal(patSignin.status, 200);
    const patCookie = extractCookie(patSignin);

    const otherTlRes = await timelineGet(
      new Request("http://localhost/api/patient/PAT-OTHER-999/timeline", {
        headers: { Cookie: patCookie },
      }),
      { params: Promise.resolve({ patientId: "PAT-OTHER-999" }) }
    );
    assert.ok(otherTlRes.status === 403 || otherTlRes.status === 404);

    // Demo-run scoping hides prior replay audit events without deleting auditTrail, and never affects real requests
    const demoReqWithRun = {
      ...seededReq,
      isDemo: true,
      demoRunStartedAt: "2026-12-06T10:00:00.000Z",
      auditTrail: [
        {
          eventId: "EVT-OLD-RUN",
          timestamp: "2026-12-06T09:00:00.000Z",
          fromStatus: "ACCEPTED_FULFILLED",
          toStatus: "ACCEPTED_FULFILLED",
          action: "COORDINATOR_ASSIGNED",
          actorRole: "coordinator",
          actorId: "COORD-DEMO-01",
        },
        {
          eventId: "EVT-NEW-RUN",
          timestamp: "2026-12-06T10:05:00.000Z",
          fromStatus: "ACCEPTED_FULFILLED",
          toStatus: "COMPLETED",
          action: "REQUEST_COMPLETED",
          actorRole: "coordinator",
          actorId: "COORD-DEMO-01",
        },
      ],
      clinicalEvents: [],
    };
    const scopedTl = buildSanitizedTimelineForRequest(demoReqWithRun);
    assert.equal(scopedTl.events.length, 1);
    assert.equal(scopedTl.events[0].eventId, "EVT-NEW-RUN");
    assert.equal(demoReqWithRun.auditTrail.length, 2);

    const realReqSameTrail = { ...demoReqWithRun, isDemo: false };
    const realTl = buildSanitizedTimelineForRequest(realReqSameTrail);
    assert.equal(realTl.events.length, 2);
    assert.equal(realTl.demoRunId, undefined);
    assert.equal(realTl.demoRunStartedAt, undefined);

    // Deterministic partition places latest persisted demoRunStartedAt first and excludes it from previousRuns
    const partitioned = partitionDemoTimelineRequests([
      {
        requestId: "REQ-OLDER-1",
        bloodGroup: "B+",
        hospital: "Demo Academic Medical Centre (Simulated)",
        urgency: "ROUTINE",
        status: "COMPLETED",
        createdAt: "2026-12-06T09:15:00.000Z",
        updatedAt: "2026-12-06T09:15:00.000Z",
        events: [],
      },
      {
        requestId: "REQ-DEMO-C1C4-001",
        bloodGroup: "B+",
        hospital: "Demo Academic Medical Centre (Simulated)",
        urgency: "URGENT",
        status: "COMPLETED",
        createdAt: "2026-12-06T08:00:00.000Z",
        updatedAt: "2026-12-06T10:10:00.000Z",
        demoRunId: "DEMO-RUN-LATEST",
        demoRunStartedAt: "2026-12-06T10:05:00.000Z",
        events: [],
      },
      {
        requestId: "REQ-OLDER-2",
        bloodGroup: "B+",
        hospital: "Demo Academic Medical Centre (Simulated)",
        urgency: "ROUTINE",
        status: "COMPLETED",
        createdAt: "2026-12-06T09:20:00.000Z",
        updatedAt: "2026-12-06T09:20:00.000Z",
        events: [],
      },
    ]);
    assert.equal(partitioned.latestRun?.requestId, "REQ-DEMO-C1C4-001");
    assert.deepEqual(
      partitioned.previousRuns.map((r) => r.requestId),
      ["REQ-OLDER-2", "REQ-OLDER-1"]
    );
  } finally {
    setCoordinationEngineForTesting(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (prevDemo === undefined) delete process.env.ENABLE_DEMO_MODE;
    else process.env.ENABLE_DEMO_MODE = prevDemo;
  }
});
