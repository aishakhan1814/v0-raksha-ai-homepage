import test, { afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { GET as consoleDataGet } from "../app/api/console/data/route.ts";
import { signJWT, JWT_SECRET } from "../lib/auth.ts";
import { getPersistentDb } from "../lib/mongodb.ts";
import { CoordinationEngine, setCoordinationEngineForTesting } from "../lib/coordination/engine.ts";
import { CoordinationStore } from "../lib/coordination/store.ts";
import { NotificationDispatcher } from "../lib/coordination/notifications/dispatcher.ts";
import { MockNotificationProvider } from "../lib/coordination/notifications/mock-provider.ts";

let dataDir;
let store;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rakshai-console-test-"));
  store = new CoordinationStore({ dataDir, useMongo: false });
  const dispatcher = new NotificationDispatcher({
    provider: new MockNotificationProvider(),
    maxRetries: 0,
    store,
  });
  setCoordinationEngineForTesting(new CoordinationEngine(store, dispatcher));
});

afterEach(() => {
  setCoordinationEngineForTesting(null);
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  dataDir = undefined;
});

function getConsoleData(token) {
  return consoleDataGet(
    new Request("http://localhost/api/console/data", {
      method: "GET",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
  );
}

async function seedCoordinator(db, suffix, orgId = null, siteId = null) {
  const coordinatorId = `COORD-CONS-${suffix}`;
  const email = `console.${suffix}@raksha.ai`;
  await db.collection("coordinators").insertOne({
    coordinatorId,
    email,
    role: "coordinator",
    ...(orgId ? { orgId } : {}),
    ...(siteId ? { siteId } : {}),
  });
  return signJWT({ userId: coordinatorId, email, role: "coordinator" }, JWT_SECRET);
}

test("1. Rejects unauthenticated, non-coordinator, and unscoped/mismatched coordinator requests", async () => {
  const unauth = await getConsoleData();
  assert.equal(unauth.status, 401);

  const donorToken = signJWT({ userId: "DNR-1", role: "donor" }, JWT_SECRET);
  const donorRes = await getConsoleData(donorToken);
  assert.equal(donorRes.status, 403);

  const db = await getPersistentDb();
  const suffix = Date.now();

  // Missing coordinator record in DB -> 403
  const missingCoordToken = signJWT(
    { userId: `COORD-MISSING-${suffix}`, email: "missing@raksha.ai", role: "coordinator" },
    JWT_SECRET
  );
  assert.equal((await getConsoleData(missingCoordToken)).status, 403);

  // Unscoped coordinator record -> 403
  const unscopedToken = await seedCoordinator(db, `unscoped-${suffix}`, null, null);
  assert.equal((await getConsoleData(unscopedToken)).status, 403);
});

test("2. Returns honest empty states with zero fabricated sample data or seeding", async () => {
  const db = await getPersistentDb();
  const suffix = Date.now();
  const coordToken = await seedCoordinator(db, `empty-${suffix}`, "ORG-EMPTY", null);

  const res = await getConsoleData(coordToken);
  assert.equal(res.status, 200);
  const data = await res.json();

  assert.equal(data.success, true);
  assert.deepEqual(data.bloodRequests, []);
  assert.deepEqual(data.bridges, []);
  assert.deepEqual(data.inactiveUsers, []);
  assert.deepEqual(data.donors, []);
  assert.deepEqual(data.eligibleDonors, []);
  assert.deepEqual(data.stepFunctions, []);
  assert.deepEqual(data.logActivity, []);
  assert.equal(data.stats.activeMatchEvents, "0");
  assert.equal(data.stats.criticalPatients, "0");
  assert.equal(data.stats.activeDonorBridgePool, "0");
  assert.equal(data.stats.avgBridgeResponse, "—");

  for (const cityEntry of data.demandCities) {
    assert.equal(cityEntry.requests, 0);
    assert.equal(cityEntry.donors, 0);
    assert.equal(cityEntry.status, "No Data");
    assert.equal(cityEntry.ratio, 0);
  }

  // Verify no fabricated seeding occurred in collections
  assert.equal((await db.collection("blood_requests").find({}).toArray()).length, 0);
  assert.equal((await db.collection("bridges").find({}).toArray()).length, 0);
  assert.equal((await db.collection("inactive_users").find({}).toArray()).length, 0);
});

test("3. Enforces organization and site isolation on CoordinationStore requests and console collections", async () => {
  const db = await getPersistentDb();
  const suffix = Date.now();

  const orgACoordToken = await seedCoordinator(db, `orgA-${suffix}`, "ORG-A", null);
  const siteA1CoordToken = await seedCoordinator(db, `siteA1-${suffix}`, "ORG-A", "SITE-A1");

  // Seed canonical CoordinationStore requests across scopes
  await store.saveRequest({
    requestId: `REQ-A1-${suffix}`,
    status: "OUTREACH_IN_PROGRESS",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    input: {
      patientId: "PAT-A1",
      patientName: "Patient A1",
      bloodGroup: "O+",
      city: "Hyderabad",
      hospital: "Apollo Hyd",
      urgency: "CRITICAL",
      orgId: "ORG-A",
      siteId: "SITE-A1",
    },
    candidates: [],
    auditHistory: [
      {
        eventId: "EVT-1",
        timestamp: new Date().toISOString(),
        fromStatus: "CREATED",
        toStatus: "OUTREACH_IN_PROGRESS",
        action: "OUTREACH_STARTED",
        actorRole: "coordinator",
        actorId: "COORD-1",
      },
    ],
  });

  await store.saveRequest({
    requestId: `REQ-A2-${suffix}`,
    status: "CREATED",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    input: {
      patientId: "PAT-A2",
      patientName: "Patient A2",
      bloodGroup: "A+",
      city: "Mumbai",
      hospital: "Apollo Mum",
      urgency: "ROUTINE",
      orgId: "ORG-A",
      siteId: "SITE-A2",
    },
    candidates: [],
    auditHistory: [],
  });

  await store.saveRequest({
    requestId: `REQ-B1-${suffix}`,
    status: "ESCALATED",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    input: {
      patientId: "PAT-B1",
      patientName: "Patient B1",
      bloodGroup: "B+",
      city: "Delhi",
      hospital: "Other Hosp",
      urgency: "CRITICAL",
      orgId: "ORG-B",
      siteId: "SITE-B1",
    },
    candidates: [],
    auditHistory: [],
  });

  // Unscoped request (must be excluded from all coordinators)
  await store.saveRequest({
    requestId: `REQ-UNSCOPED-${suffix}`,
    status: "CREATED",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    input: {
      patientId: "PAT-U",
      patientName: "Unscoped Patient",
      bloodGroup: "AB+",
      city: "Chennai",
      hospital: "Unknown",
      urgency: "ROUTINE",
    },
    candidates: [],
    auditHistory: [],
  });

  // Seed donors across scopes
  await db.collection("donors").insertMany([
    { donorId: `D-A1-${suffix}`, firstName: "Donor", lastName: "A1", bloodGroup: "O+", city: "Hyderabad", orgId: "ORG-A", siteId: "SITE-A1" },
    { donorId: `D-A2-${suffix}`, firstName: "Donor", lastName: "A2", bloodGroup: "A+", city: "Mumbai", orgId: "ORG-A", siteId: "SITE-A2" },
    { donorId: `D-B1-${suffix}`, firstName: "Donor", lastName: "B1", bloodGroup: "B+", city: "Delhi", orgId: "ORG-B", siteId: "SITE-B1" },
  ]);

  // Org-A coordinator sees A1 + A2, NOT B1 or Unscoped
  const orgARes = await getConsoleData(orgACoordToken);
  assert.equal(orgARes.status, 200);
  const orgAData = await orgARes.json();
  const orgARequestIds = orgAData.bloodRequests.map((r) => r.requestId).sort();
  assert.deepEqual(orgARequestIds, [`REQ-A1-${suffix}`, `REQ-A2-${suffix}`].sort());
  assert.equal(orgAData.donors.length, 2);

  // Site-A1 coordinator sees ONLY A1 (not A2 despite matching ORG-A)
  const siteA1Res = await getConsoleData(siteA1CoordToken);
  assert.equal(siteA1Res.status, 200);
  const siteA1Data = await siteA1Res.json();
  assert.deepEqual(
    siteA1Data.bloodRequests.map((r) => r.requestId),
    [`REQ-A1-${suffix}`]
  );
  assert.equal(siteA1Data.donors.length, 1);
  assert.equal(siteA1Data.donors[0].id, `D-A1-${suffix}`);
});

test("4. Strict org+site matching rejects missing-org and mismatched-org records even when siteId matches", async () => {
  const db = await getPersistentDb();
  const suffix = Date.now();

  const orgASiteA1Token = await seedCoordinator(db, `strict-${suffix}`, "ORG-A", "SITE-A1");

  // Valid matching ORG-A + SITE-A1
  await store.saveRequest({
    requestId: `REQ-VALID-${suffix}`,
    status: "CREATED",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    input: {
      patientId: "PAT-V",
      patientName: "Valid Patient",
      bloodGroup: "O+",
      city: "Hyderabad",
      hospital: "Apollo",
      urgency: "ROUTINE",
      orgId: "ORG-A",
      siteId: "SITE-A1",
    },
    candidates: [],
    auditHistory: [],
  });

  // SITE-A1 without orgId -> MUST be rejected for ORG-A/SITE-A1 coordinator
  await store.saveRequest({
    requestId: `REQ-NOORG-${suffix}`,
    status: "CREATED",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    input: {
      patientId: "PAT-NOORG",
      patientName: "NoOrg Patient",
      bloodGroup: "O+",
      city: "Hyderabad",
      hospital: "Apollo",
      urgency: "ROUTINE",
      siteId: "SITE-A1",
    },
    candidates: [],
    auditHistory: [],
  });

  // ORG-B + SITE-A1 -> MUST be rejected for ORG-A/SITE-A1 coordinator
  await store.saveRequest({
    requestId: `REQ-ORGB-${suffix}`,
    status: "CREATED",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    input: {
      patientId: "PAT-ORGB",
      patientName: "OrgB Patient",
      bloodGroup: "O+",
      city: "Hyderabad",
      hospital: "Other",
      urgency: "ROUTINE",
      orgId: "ORG-B",
      siteId: "SITE-A1",
    },
    candidates: [],
    auditHistory: [],
  });

  const res = await getConsoleData(orgASiteA1Token);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.deepEqual(
    data.bloodRequests.map((r) => r.requestId),
    [`REQ-VALID-${suffix}`]
  );
});

test("5. Donor eligibility date validation handles >90d, <90d, Never/absent, and rejects invalid dates fail-closed", async () => {
  const db = await getPersistentDb();
  const suffix = Date.now();
  const coordToken = await seedCoordinator(db, `elig-${suffix}`, "ORG-ELIG", "SITE-ELIG");

  const dayMs = 24 * 60 * 60 * 1000;
  const oldDate = new Date(Date.now() - 120 * dayMs).toISOString().split("T")[0];
  const recentDate = new Date(Date.now() - 30 * dayMs).toISOString().split("T")[0];

  await db.collection("donors").insertMany([
    { donorId: `D-OLD-${suffix}`, firstName: "Old", lastName: "Donor", bloodGroup: "O+", city: "Hyderabad", lastDonated: oldDate, orgId: "ORG-ELIG", siteId: "SITE-ELIG" },
    { donorId: `D-RECENT-${suffix}`, firstName: "Recent", lastName: "Donor", bloodGroup: "O+", city: "Hyderabad", lastDonated: recentDate, orgId: "ORG-ELIG", siteId: "SITE-ELIG" },
    { donorId: `D-NEVER-${suffix}`, firstName: "Never", lastName: "Donor", bloodGroup: "A+", city: "Hyderabad", lastDonated: "Never", orgId: "ORG-ELIG", siteId: "SITE-ELIG" },
    { donorId: `D-ABSENT-${suffix}`, firstName: "Absent", lastName: "Donor", bloodGroup: "B+", city: "Hyderabad", orgId: "ORG-ELIG", siteId: "SITE-ELIG" },
    { donorId: `D-BAD1-${suffix}`, firstName: "BadStr", lastName: "Donor", bloodGroup: "AB+", city: "Hyderabad", lastDonated: "not-a-date", orgId: "ORG-ELIG", siteId: "SITE-ELIG" },
    { donorId: `D-BAD2-${suffix}`, firstName: "BadCal", lastName: "Donor", bloodGroup: "O-", city: "Hyderabad", lastDonated: "2025-02-30", orgId: "ORG-ELIG", siteId: "SITE-ELIG" },
  ]);

  const res = await getConsoleData(coordToken);
  assert.equal(res.status, 200);
  const data = await res.json();

  const eligibleNames = data.eligibleDonors.map((d) => d.name).sort();
  assert.deepEqual(eligibleNames, ["Absent Donor", "Never Donor", "Old Donor"]);

  const statusById = Object.fromEntries(data.donors.map((d) => [d.id, d.status]));
  assert.equal(statusById[`D-OLD-${suffix}`], "eligible");
  assert.equal(statusById[`D-NEVER-${suffix}`], "eligible");
  assert.equal(statusById[`D-ABSENT-${suffix}`], "eligible");
  assert.equal(statusById[`D-RECENT-${suffix}`], "deferred");
  assert.equal(statusById[`D-BAD1-${suffix}`], "deferred");
  assert.equal(statusById[`D-BAD2-${suffix}`], "deferred");
});

test("6. Donor eligibility rejects future dates, ambiguous strings, and invalid ISO timestamps while accepting valid ISO timestamps", async () => {
  const db = await getPersistentDb();
  const suffix = Date.now();
  const coordToken = await seedCoordinator(db, `iso-${suffix}`, "ORG-ISO", "SITE-ISO");

  const dayMs = 24 * 60 * 60 * 1000;
  const validOldIso = new Date(Date.now() - 100 * dayMs).toISOString();
  const futureDate = new Date(Date.now() + 10 * dayMs).toISOString().split("T")[0];

  await db.collection("donors").insertMany([
    { donorId: `D-ISO-OK-${suffix}`, firstName: "IsoOk", lastName: "Donor", bloodGroup: "O+", city: "Hyderabad", lastDonated: validOldIso, orgId: "ORG-ISO", siteId: "SITE-ISO" },
    { donorId: `D-FUTURE-${suffix}`, firstName: "Future", lastName: "Donor", bloodGroup: "O+", city: "Hyderabad", lastDonated: futureDate, orgId: "ORG-ISO", siteId: "SITE-ISO" },
    { donorId: `D-AMBIG-${suffix}`, firstName: "Ambig", lastName: "Donor", bloodGroup: "A+", city: "Hyderabad", lastDonated: "01/02/2024", orgId: "ORG-ISO", siteId: "SITE-ISO" },
    { donorId: `D-BAD-ISO-${suffix}`, firstName: "BadIso", lastName: "Donor", bloodGroup: "B+", city: "Hyderabad", lastDonated: "2024-02-30T10:00:00Z", orgId: "ORG-ISO", siteId: "SITE-ISO" },
  ]);

  const res = await getConsoleData(coordToken);
  assert.equal(res.status, 200);
  const data = await res.json();

  assert.deepEqual(
    data.eligibleDonors.map((d) => d.name),
    ["IsoOk Donor"]
  );

  const statusById = Object.fromEntries(data.donors.map((d) => [d.id, d.status]));
  assert.equal(statusById[`D-ISO-OK-${suffix}`], "eligible");
  assert.equal(statusById[`D-FUTURE-${suffix}`], "deferred");
  assert.equal(statusById[`D-AMBIG-${suffix}`], "deferred");
  assert.equal(statusById[`D-BAD-ISO-${suffix}`], "deferred");
});
