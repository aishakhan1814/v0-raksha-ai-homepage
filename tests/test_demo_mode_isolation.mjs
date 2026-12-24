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
import { GET as listRequestsGet, POST as createRequestPost } from "../app/api/coordination/requests/route.ts";
import { POST as matchesPost } from "../app/api/coordination/requests/[requestId]/matches/route.ts";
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

test("Demo Portals navigation hub and portal shells keep Donor/Coordinator/Lab entry points, role labels, Sign Out, and isolation intact", () => {
  const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
  const demoPageSrc = fs.readFileSync(path.join(repoRoot, "app/demo/page.tsx"), "utf8");
  const shellSrc = fs.readFileSync(path.join(repoRoot, "components/demo/demo-workspace-shell.tsx"), "utf8");
  const donorPageSrc = fs.readFileSync(path.join(repoRoot, "app/dashboard/donor/page.tsx"), "utf8");
  const coordPageSrc = fs.readFileSync(path.join(repoRoot, "app/demo/coordinator/page.tsx"), "utf8");
  const labPageSrc = fs.readFileSync(path.join(repoRoot, "app/demo/lab/page.tsx"), "utf8");
  const navbarSrc = fs.readFileSync(path.join(repoRoot, "components/raksha/navbar.tsx"), "utf8");
  const signinSrc = fs.readFileSync(path.join(repoRoot, "app/signin/page.tsx"), "utf8");
  const notifPanelSrc = fs.readFileSync(
    path.join(repoRoot, "components/notifications/in-app-notification-panel.tsx"),
    "utf8"
  );

  // 1. Primary Demo Portals chooser defines Donor, Coordinator, and Lab cards without leaking passwords
  assert.match(demoPageSrc, /<h1[^>]*>Demo Portals<\/h1>/);
  assert.match(demoPageSrc, /PRIMARY_DEMO_PORTALS/);
  for (const roleKey of ['key: "donor"', 'key: "coordinator"', 'key: "lab"']) {
    assert.ok(shellSrc.includes(roleKey), `PRIMARY_DEMO_PORTALS missing ${roleKey}`);
  }
  for (const label of ["Donor Portal", "Coordinator Portal", "Lab Portal", "/signin?accountType=donor", "/demo/coordinator", "/demo/lab"]) {
    assert.ok(shellSrc.includes(label), `demo-workspace-shell missing ${label}`);
  }

  // 2. Role, Portal Name, consistent Sign Out, and Demo Portals return links visible in all 3 portals
  assert.match(shellSrc, /Current Role:/);
  assert.match(shellSrc, /href="\/demo"/);
  assert.match(shellSrc, /Sign Out/);
  assert.match(shellSrc, /user\.role !== requiredRole/);

  assert.match(donorPageSrc, /Donor Portal/);
  assert.match(donorPageSrc, /Role: donor/);
  assert.match(donorPageSrc, /href="\/demo"/);
  assert.match(donorPageSrc, /Sign Out/);
  assert.match(donorPageSrc, /Notifications \(\{unreadCount\} unread\)/);
  assert.match(donorPageSrc, /pollIntervalMs:\s*5000/);

  // 3. Coordinator and Lab next-action clarity, queue refactor, Donor clean layout, and Notification unread badge
  assert.match(coordPageSrc, /Next Action:/);
  assert.match(coordPageSrc, /pollIntervalMs:\s*5000/);
  assert.match(coordPageSrc, /Back to Queue/);
  assert.match(coordPageSrc, /COORDINATOR_QUEUES/);
  assert.match(coordPageSrc, /Shortlist & Gate 2/);
  assert.match(coordPageSrc, /Appointment & Prep/);
  assert.match(coordPageSrc, /Pre-Lab & Decision/);
  assert.match(labPageSrc, /Next Action:/);
  assert.match(notifPanelSrc, /\{unreadCount\} unread/);
  assert.match(notifPanelSrc, /Auto-sync 5s/);
  assert.match(donorPageSrc, /Action required/);
  assert.match(donorPageSrc, /Notification History/);
  assert.match(donorPageSrc, /from "lucide-react"/);
  assert.equal(donorPageSrc.includes("ðŸ"), false, "Donor dashboard must not contain UTF-8 mojibake");
  assert.equal(donorPageSrc.includes("â†"), false, "Donor dashboard must not contain mojibake arrows");

  // 4. Homepage navbar and Sign-In gate Demo Portals link strictly behind isLocalDemoClientEnabled
  assert.match(navbarSrc, /isLocalDemoClientEnabled/);
  assert.match(navbarSrc, /href="\/demo"/);
  assert.match(navbarSrc, /Demo Portals/);
  assert.match(signinSrc, /isLocalDemoClientEnabled/);
  assert.match(signinSrc, /accountType/);
  assert.match(signinSrc, /href="\/demo"/);

  // 5. Never expose demo account password in any modified client component
  for (const src of [demoPageSrc, shellSrc, donorPageSrc, coordPageSrc, labPageSrc, navbarSrc, signinSrc]) {
    assert.equal(src.includes("RakshAI-LocalDemo"), false);
  }
});

test("Demo patient blood-request creation preserves demo scope, ownership, coordinator queue visibility, timeline history, and Gate 2 verification", async () => {
  process.env.ENABLE_DEMO_MODE = "true";
  const db = await getPersistentDb();
  const store = new CoordinationStore({ dataDir: testDataDir, dbProvider: async () => db });
  const engine = new CoordinationEngine(store, new NotificationDispatcher({ provider: new MockNotificationProvider(), store }));
  setCoordinationEngineForTesting(engine);

  const demoPassword = "TestOnlyDemoPassword123!";
  await seedDemoData({ db, demoPassword });

  // Seed one eligible Hyderabad demo donor matching O+
  await db.collection("donors").updateOne(
    { donorId: "DNR-DEMO-HYD-101" },
    {
      $set: {
        donorId: "DNR-DEMO-HYD-101",
        firstName: "Aarav",
        lastName: "Sharma",
        phone: "+919000010199",
        email: "demo.hyd101@demo.rakshai.local",
        bloodType: "O+",
        bloodGroup: "O+",
        city: "Jubilee Hills, Hyderabad",
        latitude: 17.4165,
        longitude: 78.4382,
        hasConditions: "no",
        donationHistoryType: "FIRST_TIME",
        consentNotify: true,
        organizationId: DEMO_ORG_ID,
        orgId: DEMO_ORG_ID,
        siteId: DEMO_SITE_ID,
        isDemo: true,
        demoLabel: "SIMULATED_ACADEMIC_DEMO",
      },
    },
    { upsert: true }
  );

  const signInRes = await signinPost(
    new Request("http://local/api/auth/signin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        identifier: "demo.patient@demo.rakshai.local",
        password: demoPassword,
        accountType: "patient",
      }),
    })
  );
  assert.equal(signInRes.status, 200);
  const patCookie = extractCookie(signInRes);

  const coordSignInRes = await signinPost(
    new Request("http://local/api/auth/signin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        identifier: "demo.coordinator@demo.rakshai.local",
        password: demoPassword,
        accountType: "coordinator",
      }),
    })
  );
  assert.equal(coordSignInRes.status, 200);
  const coordCookie = extractCookie(coordSignInRes);

  // Patient cannot spoof another patientId on POST /api/coordination/requests -> 403
  const spoofPatientRes = await createRequestPost(
    new Request("http://local/api/coordination/requests", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: patCookie },
      body: JSON.stringify({
        patientId: "PAT-OTHER-999",
        patientName: "Demo Patient (Simulated)",
        bloodGroup: "O+",
        city: "Jubilee Hills, Hyderabad",
        hospital: "Apollo Hospitals Jubilee Hills",
      }),
    })
  );
  assert.equal(spoofPatientRes.status, 403);

  // Demo patient creates a valid blood request reusing POST /api/coordination/requests
  const createRes = await createRequestPost(
    new Request("http://local/api/coordination/requests", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: patCookie },
      body: JSON.stringify({
        patientId: "PAT-DEMO-001",
        patientName: "Demo Patient (Simulated)",
        bloodGroup: "O+",
        city: "Jubilee Hills, Hyderabad",
        latitude: 17.4165,
        longitude: 78.4382,
        hospital: "Apollo Hospitals Jubilee Hills",
        unitsRequired: 1,
        urgency: "URGENT",
        diagnosis: "Beta Thalassemia Major",
      }),
    })
  );
  assert.equal(createRes.status, 201);
  const createdBody = await createRes.json();
  assert.equal(createdBody.success, true);
  assert.equal(createdBody.request.isDemo, true);
  assert.equal(createdBody.request.organizationId, DEMO_ORG_ID);
  assert.equal(createdBody.request.siteId, DEMO_SITE_ID);
  assert.equal(createdBody.request.input.patientId, "PAT-DEMO-001");
  assert.equal(createdBody.request.input.antibodyHistoryStatus, "not_recorded");
  const createdId = createdBody.request.requestId;

  // Request appears in Demo Coordinator queue and is hidden from real coordinator
  const coordListRes = await listRequestsGet(
    new Request("http://local/api/coordination/requests", { headers: { Cookie: coordCookie } })
  );
  assert.equal(coordListRes.status, 200);
  const coordList = await coordListRes.json();
  assert.ok(coordList.requests.some((r) => r.requestId === createdId));

  const realCoordToken = signJWT(
    { userId: "COORD-REAL", role: "coordinator", organizationId: "ORG-REAL", siteId: "SITE-REAL", isDemo: false },
    JWT_SECRET
  );
  const realListRes = await listRequestsGet(
    new Request("http://local/api/coordination/requests", { headers: { Authorization: `Bearer ${realCoordToken}` } })
  );
  assert.equal(realListRes.status, 200);
  const realList = await realListRes.json();
  assert.equal(realList.requests.some((r) => r.requestId === createdId), false);

  // Request becomes Latest Demo Run in patient timeline while preserving REQ-DEMO-C1C4-001 in previousRuns
  const tlRes = await timelineGet(
    new Request("http://local/api/patient/PAT-DEMO-001/timeline", { headers: { Cookie: patCookie } }),
    { params: Promise.resolve({ patientId: "PAT-DEMO-001" }) }
  );
  assert.equal(tlRes.status, 200);
  const tlBody = await tlRes.json();
  const partitioned = partitionDemoTimelineRequests(tlBody.requests);
  assert.equal(partitioned.latestRun?.requestId, createdId);
  assert.ok(partitioned.previousRuns.some((r) => r.requestId === DEMO_REQUEST_ID));

  // Patient cannot assert negative antibody status via /matches -> 403
  const patVerifyAttempt = await matchesPost(
    new Request(`http://local/api/coordination/requests/${createdId}/matches`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: patCookie },
      body: JSON.stringify({ antibodyHistoryStatus: "negative", antibodyHistory: [] }),
    }),
    { params: Promise.resolve({ requestId: createdId }) }
  );
  assert.equal(patVerifyAttempt.status, 403);

  // Coordinator matches without verification -> fail-closed Gate 2 review (0 shortlisted)
  const unverifiedMatch = await matchesPost(
    new Request(`http://local/api/coordination/requests/${createdId}/matches`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: coordCookie },
      body: JSON.stringify({ maxCandidates: 5, maxDistanceKm: 100 }),
    }),
    { params: Promise.resolve({ requestId: createdId }) }
  );
  assert.equal(unverifiedMatch.status, 200);
  const unverifiedBody = await unverifiedMatch.json();
  assert.equal(unverifiedBody.request.candidates.length, 0);
  assert.equal(unverifiedBody.request.clinicalMatchingStatus?.status, "REVIEW");

  // Coordinator verifies negative antibody screen and reruns matching -> DNR-DEMO-HYD-101 shortlisted
  const verifiedMatch = await matchesPost(
    new Request(`http://local/api/coordination/requests/${createdId}/matches`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: coordCookie },
      body: JSON.stringify({
        maxCandidates: 5,
        maxDistanceKm: 100,
        antibodyHistoryStatus: "negative",
        antibodyHistory: [],
      }),
    }),
    { params: Promise.resolve({ requestId: createdId }) }
  );
  assert.equal(verifiedMatch.status, 200);
  const verifiedBody = await verifiedMatch.json();
  assert.equal(verifiedBody.request.clinicalMatchingStatus?.status, "READY");
  assert.ok(verifiedBody.request.candidates.some((c) => c.donorId === "DNR-DEMO-HYD-101"));

  // UI integration check on demo patient dashboard & reusable form
  const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
  const patientDemoPageSrc = fs.readFileSync(path.join(repoRoot, "app/demo/patient/page.tsx"), "utf8");
  const formSrc = fs.readFileSync(path.join(repoRoot, "components/patient/patient-blood-request-form.tsx"), "utf8");
  assert.match(patientDemoPageSrc, /Create Blood Request/);
  assert.match(patientDemoPageSrc, /PatientBloodRequestForm/);
  assert.match(patientDemoPageSrc, /Request History/);
  assert.match(patientDemoPageSrc, /Open Timeline/);
  assert.match(formSrc, /\/api\/coordination\/requests/);
  assert.match(formSrc, /ABO_COMPATIBILITY_TABLE/);

  const origPatientPageSrc = fs.readFileSync(path.join(repoRoot, "app/dashboard/patient/page.tsx"), "utf8");
  assert.match(origPatientPageSrc, /Create Blood Request/);
  assert.match(origPatientPageSrc, /PatientBloodRequestForm/);
  assert.match(origPatientPageSrc, /from "lucide-react"/);
  assert.equal(origPatientPageSrc.includes("ðŸ"), false, "Original patient dashboard must not contain mojibake");
  assert.equal(origPatientPageSrc.includes("âŠž"), false, "Original patient dashboard must not contain mojibake");
});
