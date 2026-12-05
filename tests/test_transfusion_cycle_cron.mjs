import test from "node:test";
import assert from "node:assert/strict";
import { afterEach, beforeEach } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { signJWT, JWT_SECRET } from "../lib/auth.ts";
import { CoordinationStore } from "../lib/coordination/store.ts";
import {
  TransfusionCycleService,
  setTransfusionCycleServiceForTesting,
  addDaysToIsoDate,
  getTodayUtcIsoDate,
} from "../lib/coordination/cycles.ts";
import {
  GET as cronGet,
  POST as cronPost,
} from "../app/api/cron/transfusion-cycles/route.ts";

let testDataDir;
let store;
let service;
let prevCronSecret;

beforeEach(() => {
  prevCronSecret = process.env.CRON_SECRET;
  process.env.CRON_SECRET = "test-cron-secret-value-123456";
  testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rakshai-b23-cron-"));
  store = new CoordinationStore({ dataDir: testDataDir, useMongo: false });
  service = new TransfusionCycleService(store);
  setTransfusionCycleServiceForTesting(service);
});

afterEach(() => {
  setTransfusionCycleServiceForTesting(null);
  if (prevCronSecret === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = prevCronSecret;
  if (testDataDir) fs.rmSync(testDataDir, { recursive: true, force: true });
  testDataDir = undefined;
});

function cookieFor(payload) {
  return `raksha_token=${signJWT(payload, JWT_SECRET, 3600)}`;
}

const COORD_APOLLO = {
  userId: "coord-apollo",
  role: "coordinator",
  email: "coord@apollo.test",
  organizationId: "ORG-APOLLO",
  siteId: "SITE-HYD",
};

const COORD_OTHER = {
  userId: "coord-other",
  role: "coordinator",
  email: "coord@other.test",
  organizationId: "ORG-OTHER",
  siteId: "SITE-BLR",
};

test("B2.3 Authentication: GET/POST fail closed on missing/invalid CRON_SECRET, patient, or unscoped/unauthorized coordinator", async () => {
  // Missing CRON_SECRET env -> 500 fail closed
  const saved = process.env.CRON_SECRET;
  delete process.env.CRON_SECRET;
  const noEnvGet = await cronGet(
    new Request("http://localhost:3000/api/cron/transfusion-cycles", {
      headers: { Authorization: "Bearer anything" },
    })
  );
  assert.equal(noEnvGet.status, 500);
  process.env.CRON_SECRET = saved;

  // Unauthenticated GET -> 401
  const unauthGet = await cronGet(new Request("http://localhost:3000/api/cron/transfusion-cycles"));
  assert.equal(unauthGet.status, 401);

  // Wrong Bearer secret -> 401
  const badSecretGet = await cronGet(
    new Request("http://localhost:3000/api/cron/transfusion-cycles", {
      headers: { Authorization: "Bearer wrong-secret" },
    })
  );
  assert.equal(badSecretGet.status, 401);

  // Patient POST -> 403
  const patPost = await cronPost(
    new Request("http://localhost:3000/api/cron/transfusion-cycles", {
      method: "POST",
      headers: { Cookie: cookieFor({ userId: "PAT-1", role: "patient", email: "p@test" }) },
    })
  );
  assert.equal(patPost.status, 403);

  // Unscoped coordinator POST -> 403
  const unscopedPost = await cronPost(
    new Request("http://localhost:3000/api/cron/transfusion-cycles", {
      method: "POST",
      headers: { Cookie: cookieFor({ userId: "coord-unscoped", role: "coordinator", email: "c@test" }) },
    })
  );
  assert.equal(unscopedPost.status, 403);
});

test("B2.3 GET & POST Cron Processing: due-window selection, deterministic CREATED drafts, schedule advancement, idempotency, and no outreach", async () => {
  const today = getTodayUtcIsoDate();
  const dueIn3Days = addDaysToIsoDate(today, 3);
  const dueIn12Days = addDaysToIsoDate(today, 12);

  store.setPatientsForTesting([
    {
      patientId: "PAT-DUE-1",
      firstName: "Aarav",
      lastName: "Sharma",
      bloodGroup: "B+",
      city: "Hyderabad",
      hospital: "Apollo Hospitals Jubilee Hills",
      hospitalId: "HOSP-APOLLO-1",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    },
    {
      patientId: "PAT-NOT-DUE",
      firstName: "Diya",
      lastName: "Rao",
      bloodGroup: "O+",
      city: "Hyderabad",
      hospital: "Apollo Hospitals Jubilee Hills",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    },
    {
      patientId: "PAT-PAUSED",
      firstName: "Kiran",
      lastName: "Kumar",
      bloodGroup: "A+",
      city: "Hyderabad",
      hospital: "Apollo Hospitals Jubilee Hills",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    },
  ]);

  const cDue = await service.createCycle(
    {
      patientId: "PAT-DUE-1",
      frequencyDays: 21,
      unitsRequired: 2,
      nextTransfusionDate: dueIn3Days,
      hospitalId: "HOSP-APOLLO-1",
      urgency: "URGENT",
    },
    COORD_APOLLO,
    { requireCanonicalPatient: true }
  );
  await service.createCycle(
    { patientId: "PAT-NOT-DUE", frequencyDays: 28, nextTransfusionDate: dueIn12Days },
    COORD_APOLLO,
    { requireCanonicalPatient: true }
  );
  const cPaused = await service.createCycle(
    { patientId: "PAT-PAUSED", frequencyDays: 21, nextTransfusionDate: dueIn3Days },
    COORD_APOLLO,
    { requireCanonicalPatient: true }
  );
  await service.updateCycle(cPaused.cycleId, { status: "PAUSED" }, COORD_APOLLO);

  // GET with valid CRON_SECRET processes only ACTIVE due cycle (PAT-DUE-1)
  const getRes = await cronGet(
    new Request("http://localhost:3000/api/cron/transfusion-cycles", {
      headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` },
    })
  );
  assert.equal(getRes.status, 200);
  const getData = await getRes.json();
  assert.equal(getData.success, true);
  assert.equal(getData.summary.processed, 1);
  assert.equal(getData.summary.created, 1);
  assert.equal(getData.summary.failed, 0);
  assert.equal(getData.results[0].patientId, undefined, "Cron summary must not expose patientId PII");

  const expectedReqId = `REQ-CYCLE-PAT-DUE-1-${dueIn3Days}`;
  assert.equal(getData.results[0].requestId, expectedReqId);

  const draftedReq = await store.getRequest(expectedReqId);
  assert.ok(draftedReq);
  assert.equal(draftedReq.status, "CREATED");
  assert.equal(draftedReq.candidates.length, 0, "Cron must not run donor matching");
  assert.equal(draftedReq.approvedCandidateIds.length, 0, "Cron must not auto-approve");
  assert.equal(draftedReq.notifications.length, 0, "Cron must not dispatch outreach");
  assert.equal(draftedReq.organizationId, "ORG-APOLLO");
  assert.equal(draftedReq.siteId, "SITE-HYD");

  // Cycle nextTransfusionDate advanced from previous dueDate + frequencyDays (not from today)
  const updatedCycle = await store.getCycle(cDue.cycleId);
  assert.equal(updatedCycle.nextTransfusionDate, addDaysToIsoDate(dueIn3Days, 21));
  assert.equal(updatedCycle.lastDraftedDueDate, dueIn3Days);
  assert.equal(updatedCycle.lastDraftRequestId, expectedReqId);
  assert.ok(updatedCycle.lastDraftedAt);

  // Re-running POST with CRON_SECRET is idempotent (0 created)
  const repeatPost = await cronPost(
    new Request("http://localhost:3000/api/cron/transfusion-cycles", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` },
    })
  );
  assert.equal(repeatPost.status, 200);
  const repeatData = await repeatPost.json();
  assert.equal(repeatData.summary.created, 0);
});

test("B2.3 Scoped coordinator POST, concurrent cron runs, existing request preservation, and isolated per-cycle failure", async () => {
  store.setPatientsForTesting([
    {
      patientId: "PAT-APOLLO-CRON",
      firstName: "Aarav",
      lastName: "Sharma",
      bloodGroup: "B+",
      city: "Hyderabad",
      hospital: "Apollo Hospitals Jubilee Hills",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    },
    {
      patientId: "PAT-OTHER-CRON",
      firstName: "Rohan",
      lastName: "Verma",
      bloodGroup: "O+",
      city: "Bengaluru",
      hospital: "Care Bengaluru",
      organizationId: "ORG-OTHER",
      siteId: "SITE-BLR",
    },
    {
      patientId: "PAT-BAD-DATA",
      firstName: "Missing",
      lastName: "Blood",
      bloodGroup: "B+",
      city: "Hyderabad",
      hospital: "Apollo Hospitals Jubilee Hills",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    },
    {
      patientId: "PAT-HOSP-MISMATCH",
      firstName: "Hospital",
      lastName: "Changed",
      bloodGroup: "B+",
      city: "Hyderabad",
      hospital: "Apollo Hospitals Jubilee Hills",
      hospitalId: "HOSP-OLD",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    },
  ]);

  const cApollo = await service.createCycle(
    { patientId: "PAT-APOLLO-CRON", frequencyDays: 21, nextTransfusionDate: "2026-12-10" },
    COORD_APOLLO,
    { requireCanonicalPatient: true }
  );
  const cOther = await service.createCycle(
    { patientId: "PAT-OTHER-CRON", frequencyDays: 21, nextTransfusionDate: "2026-12-10" },
    COORD_OTHER,
    { requireCanonicalPatient: true }
  );
  const cBad = await service.createCycle(
    { patientId: "PAT-BAD-DATA", frequencyDays: 21, nextTransfusionDate: "2026-12-10" },
    COORD_APOLLO,
    { requireCanonicalPatient: true }
  );
  const cHospMismatch = await service.createCycle(
    { patientId: "PAT-HOSP-MISMATCH", frequencyDays: 21, nextTransfusionDate: "2026-12-10", hospitalId: "HOSP-OLD" },
    COORD_APOLLO,
    { requireCanonicalPatient: true }
  );

  // Now corrupt PAT-BAD-DATA (remove bloodGroup) and change PAT-HOSP-MISMATCH hospitalId -> both fail closed without blocking cApollo!
  store.setPatientsForTesting([
    {
      patientId: "PAT-APOLLO-CRON",
      firstName: "Aarav",
      lastName: "Sharma",
      bloodGroup: "B+",
      city: "Hyderabad",
      hospital: "Apollo Hospitals Jubilee Hills",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    },
    {
      patientId: "PAT-OTHER-CRON",
      firstName: "Rohan",
      lastName: "Verma",
      bloodGroup: "O+",
      city: "Bengaluru",
      hospital: "Care Bengaluru",
      organizationId: "ORG-OTHER",
      siteId: "SITE-BLR",
    },
    {
      patientId: "PAT-BAD-DATA",
      firstName: "Missing",
      lastName: "Blood",
      bloodGroup: "",
      city: "Hyderabad",
      hospital: "Apollo Hospitals Jubilee Hills",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    },
    {
      patientId: "PAT-HOSP-MISMATCH",
      firstName: "Hospital",
      lastName: "Changed",
      bloodGroup: "B+",
      city: "Hyderabad",
      hospital: "Apollo Hospitals Jubilee Hills",
      hospitalId: "HOSP-NEW",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    },
  ]);

  // Coordinator POST (with spoofed org in body) only processes ORG-APOLLO cycles, not ORG-OTHER
  const [run1, run2] = await Promise.all([
    cronPost(
      new Request("http://localhost:3000/api/cron/transfusion-cycles", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookieFor(COORD_APOLLO) },
        body: JSON.stringify({ asOfDate: "2026-12-05", windowDays: 7, organizationId: "ORG-OTHER" }),
      })
    ),
    cronPost(
      new Request("http://localhost:3000/api/cron/transfusion-cycles", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookieFor(COORD_APOLLO) },
        body: JSON.stringify({ asOfDate: "2026-12-05", windowDays: 7, organizationId: "ORG-OTHER" }),
      })
    ),
  ]);
  assert.equal(run1.status, 200);
  assert.equal(run2.status, 200);
  const data1 = await run1.json();
  const data2 = await run2.json();

  // Across concurrent runs, cApollo was created exactly once, cBad & cHospMismatch failed without advancing, cOther untouched
  assert.equal(data1.summary.created + data2.summary.created, 1);
  assert.equal(data1.summary.failed, 2);
  assert.equal((await store.getCycle(cApollo.cycleId)).nextTransfusionDate, "2026-12-31");
  assert.equal((await store.getCycle(cBad.cycleId)).nextTransfusionDate, "2026-12-10");
  assert.equal((await store.getCycle(cHospMismatch.cycleId)).nextTransfusionDate, "2026-12-10");
  assert.equal(await store.getRequest("REQ-CYCLE-PAT-HOSP-MISMATCH-2026-12-10"), null);
  assert.equal((await store.getCycle(cOther.cycleId)).nextTransfusionDate, "2026-12-10");
  assert.equal(await store.getRequest("REQ-CYCLE-PAT-OTHER-CRON-2026-12-10"), null);

  // Verify vercel.json cron configuration exists for GET /api/cron/transfusion-cycles
  const vercelCfg = JSON.parse(fs.readFileSync(path.join(process.cwd(), "vercel.json"), "utf8"));
  assert.ok(
    Array.isArray(vercelCfg.crons) &&
      vercelCfg.crons.some((c) => c.path === "/api/cron/transfusion-cycles" && typeof c.schedule === "string")
  );
});
