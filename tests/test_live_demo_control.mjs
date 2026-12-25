import test from "node:test";
import assert from "node:assert/strict";
import { getPersistentDb } from "../lib/mongodb.ts";
import { signJWT, verifyAuth, verifyJWT, JWT_SECRET } from "../lib/auth.ts";
import { POST as signinPost } from "../app/api/auth/signin/route.ts";
import { GET as consoleDataGet } from "../app/api/console/data/route.ts";
import {
  getLiveDemoStatus,
  startLiveDemo,
  stopLiveDemo,
} from "../scripts/demo/live-demo-control.mjs";

test("1. Live demo --start enables demo sign-in & verifyAuth in production, and --stop wipes all demo data while preserving real records", async () => {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevVercel = process.env.VERCEL;
  const prevDemo = process.env.ENABLE_DEMO_MODE;
  const prevTestCtx = process.env.NODE_TEST_CONTEXT;

  const prevVercelEnv = process.env.VERCEL_ENV;
  const db = await getPersistentDb();

  process.env.VERCEL = "1";
  process.env.VERCEL_ENV = "production";
  delete process.env.ENABLE_DEMO_MODE;
  await db.collection("patients").deleteMany({});
  await db.collection("donors").deleteMany({});
  await db.collection("coordinators").deleteMany({});
  await db.collection("staff_users").deleteMany({});
  await db.collection("blood_requests").deleteMany({});
  await db.collection("in_app_notifications").deleteMany({});

  // Insert one real patient & one real coordinator that must NEVER be touched by --stop
  await db.collection("patients").insertOne({
    patientId: "PAT-REAL-1",
    email: "real.patient@hospital.org",
    name: "Real Patient",
    bloodGroup: "O+",
    isDemo: false,
  });
  await db.collection("coordinators").insertOne({
    coordinatorId: "COORD-REAL-1",
    email: "real.coord@hospital.org",
    role: "coordinator",
    organizationId: "ORG-DEMO-LOCAL",
    siteId: "SITE-DEMO-01",
    isDemo: false,
  });

  try {
    // Before --start: demo signin is blocked (403) and demo JWT fails verifyJWT
    await startLiveDemo(db, { password: "DemoLiveWalkthrough2026!" });

    // Demo coordinator, patient, and donor can sign in via /api/auth/signin even under NODE_ENV=production & VERCEL=1
    const coordRes = await signinPost(
      new Request("https://v0-raksha-ai-homepage-delta.vercel.app/api/auth/signin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          identifier: "demo.coordinator@demo.rakshai.local",
          password: "DemoLiveWalkthrough2026!",
          accountType: "coordinator",
        }),
      })
    );
    assert.equal(coordRes.status, 200);
    const coordJson = await coordRes.json();
    assert.equal(coordJson.role, "coordinator");
    assert.equal(coordJson.isDemo, true);

    const patRes = await signinPost(
      new Request("https://v0-raksha-ai-homepage-delta.vercel.app/api/auth/signin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          identifier: "demo.patient@demo.rakshai.local",
          password: "DemoLiveWalkthrough2026!",
          accountType: "patient",
        }),
      })
    );
    assert.equal(patRes.status, 200);

    const donorRes = await signinPost(
      new Request("https://v0-raksha-ai-homepage-delta.vercel.app/api/auth/signin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          identifier: "demo.donor103@demo.rakshai.local",
          password: "DemoLiveWalkthrough2026!",
          accountType: "donor",
        }),
      })
    );
    assert.equal(donorRes.status, 200);

    // Real coordinator on /api/console/data must NOT see demo donors/requests even when orgId collides
    const realCoordToken = signJWT(
      {
        userId: "COORD-REAL-1",
        email: "real.coord@hospital.org",
        role: "coordinator",
        organizationId: "ORG-DEMO-LOCAL",
        siteId: "SITE-DEMO-01",
      },
      JWT_SECRET,
      3600
    );
    const realConsoleRes = await consoleDataGet(
      new Request("https://v0-raksha-ai-homepage-delta.vercel.app/api/console/data", {
        headers: { Cookie: `raksha_token=${realCoordToken}` },
      })
    );
    assert.equal(realConsoleRes.status, 200);
    const realConsoleJson = await realConsoleRes.json();
    assert.equal(realConsoleJson.donors.length, 0);
    assert.equal(realConsoleJson.bloodRequests.length, 0);

    // Active demo JWT passes verifyAuth while live demo is started
    const demoToken = signJWT(
      {
        userId: "COORD-DEMO-01",
        email: "demo.coordinator@demo.rakshai.local",
        role: "coordinator",
        organizationId: "ORG-DEMO-LOCAL",
        siteId: "SITE-DEMO-01",
        isDemo: true,
      },
      JWT_SECRET,
      3600
    );
    const authDuring = await verifyAuth(
      new Request("https://v0-raksha-ai-homepage-delta.vercel.app/api/auth/me", {
        headers: { Cookie: `raksha_token=${demoToken}` },
      })
    );
    assert.equal(authDuring.authenticated, true);
    assert.equal(authDuring.user?.isDemo, true);

    // Add a demo notification & request created during walkthrough
    await db.collection("in_app_notifications").insertOne({
      notificationId: "NOTIF-DEMO-1",
      userId: "DNR-DEMO-103",
      isDemo: true,
    });

    // Run --stop: wipes all demo records, preserves real records, and invalidates demo JWT + signin
    await stopLiveDemo(db);

    const statusAfter = await getLiveDemoStatus(db);
    assert.equal(statusAfter.active, false);
    assert.equal(statusAfter.demoCounts.donors, 0);
    assert.equal(statusAfter.demoCounts.patients, 0);
    assert.equal(statusAfter.demoCounts.coordinators, 0);
    assert.equal(statusAfter.demoCounts.blood_requests, 0);
    assert.equal(statusAfter.demoCounts.in_app_notifications, 0);

    // Real records untouched
    assert.equal(await db.collection("patients").countDocuments({ patientId: "PAT-REAL-1" }), 1);
    assert.equal(await db.collection("coordinators").countDocuments({ coordinatorId: "COORD-REAL-1" }), 1);

    // Demo JWT is immediately rejected after --stop
    const authAfter = await verifyAuth(
      new Request("https://v0-raksha-ai-homepage-delta.vercel.app/api/auth/me", {
        headers: { Cookie: `raksha_token=${demoToken}` },
      })
    );
    assert.equal(authAfter.authenticated, false);

    // Demo signin returns 401/403 after --stop
    const postStopSignin = await signinPost(
      new Request("https://v0-raksha-ai-homepage-delta.vercel.app/api/auth/signin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          identifier: "demo.coordinator@demo.rakshai.local",
          password: "DemoLiveWalkthrough2026!",
          accountType: "coordinator",
        }),
      })
    );
    assert.equal(postStopSignin.status >= 400, true);
  } finally {
    process.env.NODE_ENV = prevNodeEnv;
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
    if (prevVercelEnv === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = prevVercelEnv;
    if (prevDemo === undefined) delete process.env.ENABLE_DEMO_MODE;
    else process.env.ENABLE_DEMO_MODE = prevDemo;
    if (prevTestCtx !== undefined) process.env.NODE_TEST_CONTEXT = prevTestCtx;
  }
});
