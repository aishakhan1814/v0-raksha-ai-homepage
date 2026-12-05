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
} from "../lib/coordination/cycles.ts";
import {
  POST as createCyclePost,
  GET as listCyclesGet,
} from "../app/api/coordination/cycles/route.ts";
import {
  GET as getCycleGet,
  PATCH as patchCyclePatch,
} from "../app/api/coordination/cycles/[cycleId]/route.ts";

let testDataDir;
let store;
let service;

beforeEach(() => {
  testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rakshai-b22-cycle-api-"));
  store = new CoordinationStore({ dataDir: testDataDir, useMongo: false });
  store.setPatientsForTesting([
    {
      patientId: "PAT-APOLLO-1",
      firstName: "Aarav",
      lastName: "Sharma",
      bloodGroup: "B+",
      city: "Hyderabad",
      hospital: "Apollo Hospitals Jubilee Hills",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    },
    {
      patientId: "PAT-APOLLO-2",
      firstName: "Diya",
      lastName: "Rao",
      bloodGroup: "O+",
      city: "Hyderabad",
      hospital: "Apollo Hospitals Jubilee Hills",
      hospitalId: "H1",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    },
    {
      patientId: "PAT-OTHER-1",
      firstName: "Rohan",
      lastName: "Verma",
      bloodGroup: "A+",
      city: "Bengaluru",
      hospital: "Care Bengaluru",
      hospitalId: "H2",
      organizationId: "ORG-OTHER",
      siteId: "SITE-BLR",
    },
  ]);
  service = new TransfusionCycleService(store);
  setTransfusionCycleServiceForTesting(service);
});

afterEach(() => {
  setTransfusionCycleServiceForTesting(null);
  if (testDataDir) fs.rmSync(testDataDir, { recursive: true, force: true });
  testDataDir = undefined;
});

async function cookieFor(payload) {
  const token = signJWT(payload, JWT_SECRET, 3600);
  return `raksha_token=${token}`;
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
const PATIENT_1 = {
  userId: "PAT-APOLLO-1",
  role: "patient",
  email: "pat1@apollo.test",
  organizationId: "ORG-APOLLO",
  siteId: "SITE-HYD",
};
const PATIENT_2 = {
  userId: "PAT-APOLLO-2",
  role: "patient",
  email: "pat2@apollo.test",
  organizationId: "ORG-APOLLO",
  siteId: "SITE-HYD",
};

test("B2.2 Creation: coordinator creates cycle, rejects unauth/patient/out-of-scope/invalid/duplicate, ignores forged scope", async () => {
  const coordCookie = await cookieFor(COORD_APOLLO);
  const patCookie = await cookieFor(PATIENT_1);

  // Unauthenticated -> 401
  const unauthRes = await createCyclePost(
    new Request("http://localhost:3000/api/coordination/cycles", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ patientId: "PAT-APOLLO-1", frequencyDays: 21, nextTransfusionDate: "2026-12-10" }),
    })
  );
  assert.equal(unauthRes.status, 401);

  // Patient -> 403
  const patRes = await createCyclePost(
    new Request("http://localhost:3000/api/coordination/cycles", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: patCookie },
      body: JSON.stringify({ patientId: "PAT-APOLLO-1", frequencyDays: 21, nextTransfusionDate: "2026-12-10" }),
    })
  );
  assert.equal(patRes.status, 403);

  // Patient outside coordinator scope -> 403
  const outScopeRes = await createCyclePost(
    new Request("http://localhost:3000/api/coordination/cycles", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: coordCookie },
      body: JSON.stringify({ patientId: "PAT-OTHER-1", frequencyDays: 21, nextTransfusionDate: "2026-12-10" }),
    })
  );
  assert.equal(outScopeRes.status, 403);

  // Missing canonical patient -> 404
  const missingPatRes = await createCyclePost(
    new Request("http://localhost:3000/api/coordination/cycles", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: coordCookie },
      body: JSON.stringify({ patientId: "PAT-NONEXISTENT", frequencyDays: 21, nextTransfusionDate: "2026-12-10" }),
    })
  );
  assert.equal(missingPatRes.status, 404);

  // Invalid frequency / calendar date / urgency -> 400
  const badDateRes = await createCyclePost(
    new Request("http://localhost:3000/api/coordination/cycles", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: coordCookie },
      body: JSON.stringify({ patientId: "PAT-APOLLO-1", frequencyDays: 21, nextTransfusionDate: "2026-02-30" }),
    })
  );
  assert.equal(badDateRes.status, 400);

  const badFreqRes = await createCyclePost(
    new Request("http://localhost:3000/api/coordination/cycles", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: coordCookie },
      body: JSON.stringify({ patientId: "PAT-APOLLO-1", frequencyDays: 0, nextTransfusionDate: "2026-12-10" }),
    })
  );
  assert.equal(badFreqRes.status, 400);

  // Mismatched hospitalName vs canonical patient.hospital -> 400
  const badHospitalRes = await createCyclePost(
    new Request("http://localhost:3000/api/coordination/cycles", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: coordCookie },
      body: JSON.stringify({
        patientId: "PAT-APOLLO-1",
        frequencyDays: 21,
        nextTransfusionDate: "2026-12-10",
        hospitalName: "Some Other Hospital",
      }),
    })
  );
  assert.equal(badHospitalRes.status, 400);

  // Arbitrary hospitalId rejected when canonical patient.hospitalId is absent -> 400
  const unverifiedHospIdRes = await createCyclePost(
    new Request("http://localhost:3000/api/coordination/cycles", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: coordCookie },
      body: JSON.stringify({
        patientId: "PAT-APOLLO-1",
        frequencyDays: 21,
        nextTransfusionDate: "2026-12-10",
        hospitalId: "HOSP-UNVERIFIED",
      }),
    })
  );
  assert.equal(unverifiedHospIdRes.status, 400);

  // Mismatched hospitalId rejected when canonical patient.hospitalId exists -> 400
  const mismatchedHospIdRes = await createCyclePost(
    new Request("http://localhost:3000/api/coordination/cycles", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: coordCookie },
      body: JSON.stringify({
        patientId: "PAT-APOLLO-2",
        frequencyDays: 21,
        nextTransfusionDate: "2026-12-10",
        hospitalId: "HOSP-WRONG",
      }),
    })
  );
  assert.equal(mismatchedHospIdRes.status, 400);

  // Valid creation with matching canonical hospitalName (when hospitalId is absent) and forged scope ignored -> 201
  const okRes = await createCyclePost(
    new Request("http://localhost:3000/api/coordination/cycles", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: coordCookie },
      body: JSON.stringify({
        patientId: "PAT-APOLLO-1",
        frequencyDays: 21,
        unitsRequired: 2,
        nextTransfusionDate: "2026-12-10",
        hospitalName: "Apollo Hospitals Jubilee Hills",
        urgency: "URGENT",
        organizationId: "ORG-FORGED",
        siteId: "SITE-FORGED",
      }),
    })
  );
  assert.equal(okRes.status, 201);
  const okData = await okRes.json();
  assert.equal(okData.success, true);
  assert.equal(okData.cycle.organizationId, "ORG-APOLLO");
  assert.equal(okData.cycle.siteId, "SITE-HYD");
  assert.equal(okData.cycle.hospitalName, "Apollo Hospitals Jubilee Hills");
  assert.equal(okData.cycle.status, "ACTIVE");

  // Duplicate cycle for same (patientId, org, site, hospitalId) -> 409
  const dupRes = await createCyclePost(
    new Request("http://localhost:3000/api/coordination/cycles", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: coordCookie },
      body: JSON.stringify({
        patientId: "PAT-APOLLO-1",
        frequencyDays: 28,
        nextTransfusionDate: "2026-12-15",
        hospitalName: "Apollo Hospitals Jubilee Hills",
      }),
    })
  );
  assert.equal(dupRes.status, 409);
});

test("B2.2 Listing & Retrieval: scoped coordinator list with pagination, patient own-only isolation, and 404/403", async () => {
  const coordApolloCookie = await cookieFor(COORD_APOLLO);
  const coordOtherCookie = await cookieFor(COORD_OTHER);
  const pat1Cookie = await cookieFor(PATIENT_1);
  const pat2Cookie = await cookieFor(PATIENT_2);

  const c1 = await service.createCycle(
    { patientId: "PAT-APOLLO-1", frequencyDays: 21, nextTransfusionDate: "2026-12-10", hospitalName: "Apollo Hospitals Jubilee Hills" },
    COORD_APOLLO,
    { requireCanonicalPatient: true }
  );
  const c2 = await service.createCycle(
    { patientId: "PAT-APOLLO-2", frequencyDays: 28, nextTransfusionDate: "2026-12-15", hospitalId: "H1" },
    COORD_APOLLO,
    { requireCanonicalPatient: true }
  );
  const cOther = await service.createCycle(
    { patientId: "PAT-OTHER-1", frequencyDays: 14, nextTransfusionDate: "2026-12-12", hospitalId: "H2" },
    COORD_OTHER,
    { requireCanonicalPatient: true }
  );

  // Coordinator sees only ORG-APOLLO/SITE-HYD cycles, supports pagination
  const coordListRes = await listCyclesGet(
    new Request("http://localhost:3000/api/coordination/cycles?limit=1&offset=0", {
      headers: { Cookie: coordApolloCookie },
    })
  );
  assert.equal(coordListRes.status, 200);
  const coordListData = await coordListRes.json();
  assert.equal(coordListData.total, 2);
  assert.equal(coordListData.count, 1);
  assert.equal(coordListData.cycles[0].cycleId, c1.cycleId);

  // Patient sees only own cycle even if ?patientId=PAT-APOLLO-2 is spoofed in query
  const patListRes = await listCyclesGet(
    new Request("http://localhost:3000/api/coordination/cycles?patientId=PAT-APOLLO-2", {
      headers: { Cookie: pat1Cookie },
    })
  );
  assert.equal(patListRes.status, 200);
  const patListData = await patListRes.json();
  assert.equal(patListData.total, 1);
  assert.equal(patListData.cycles[0].patientId, "PAT-APOLLO-1");

  // Patient cannot GET another patient's cycle -> 403
  const patOtherGet = await getCycleGet(
    new Request(`http://localhost:3000/api/coordination/cycles/${c2.cycleId}`, {
      headers: { Cookie: pat1Cookie },
    }),
    { params: Promise.resolve({ cycleId: c2.cycleId }) }
  );
  assert.equal(patOtherGet.status, 403);

  // Patient can GET own cycle -> 200
  const patOwnGet = await getCycleGet(
    new Request(`http://localhost:3000/api/coordination/cycles/${c2.cycleId}`, {
      headers: { Cookie: pat2Cookie },
    }),
    { params: Promise.resolve({ cycleId: c2.cycleId }) }
  );
  assert.equal(patOwnGet.status, 200);

  // Cross-org coordinator cannot GET ORG-OTHER cycle -> 403
  const crossCoordGet = await getCycleGet(
    new Request(`http://localhost:3000/api/coordination/cycles/${cOther.cycleId}`, {
      headers: { Cookie: coordApolloCookie },
    }),
    { params: Promise.resolve({ cycleId: cOther.cycleId }) }
  );
  assert.equal(crossCoordGet.status, 403);

  // Missing cycle -> 404
  const notFoundGet = await getCycleGet(
    new Request("http://localhost:3000/api/coordination/cycles/CYC-DOES-NOT-EXIST", {
      headers: { Cookie: coordOtherCookie },
    }),
    { params: Promise.resolve({ cycleId: "CYC-DOES-NOT-EXIST" }) }
  );
  assert.equal(notFoundGet.status, 404);
});

test("B2.2 Updates & Pause/Resume: mutable fields, immutable rejection, concurrency conflict, draft conflict, and auth", async () => {
  const coordCookie = await cookieFor(COORD_APOLLO);
  const coordOtherCookie = await cookieFor(COORD_OTHER);
  const patCookie = await cookieFor(PATIENT_1);

  const cycle = await service.createCycle(
    { patientId: "PAT-APOLLO-1", frequencyDays: 21, nextTransfusionDate: "2026-12-10", hospitalName: "Apollo Hospitals Jubilee Hills" },
    COORD_APOLLO,
    { requireCanonicalPatient: true }
  );

  // Draft once so lastDraftedDueDate ("2026-12-10"), lastDraftRequestId, and lastDraftedAt are populated
  await service.draftCycleById(cycle.cycleId, { asOfDate: "2026-12-05", windowDays: 7 });
  const draftedCycle = await store.getCycle(cycle.cycleId);
  assert.equal(draftedCycle.nextTransfusionDate, "2026-12-31");
  assert.equal(draftedCycle.lastDraftedDueDate, "2026-12-10");

  // Patient cannot PATCH -> 403
  const patPatchRes = await patchCyclePatch(
    new Request(`http://localhost:3000/api/coordination/cycles/${cycle.cycleId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: patCookie },
      body: JSON.stringify({ status: "PAUSED" }),
    }),
    { params: Promise.resolve({ cycleId: cycle.cycleId }) }
  );
  assert.equal(patPatchRes.status, 403);

  // Out-of-scope coordinator cannot PATCH -> 403
  const otherPatchRes = await patchCyclePatch(
    new Request(`http://localhost:3000/api/coordination/cycles/${cycle.cycleId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: coordOtherCookie },
      body: JSON.stringify({ status: "PAUSED" }),
    }),
    { params: Promise.resolve({ cycleId: cycle.cycleId }) }
  );
  assert.equal(otherPatchRes.status, 403);

  // Immutable fields rejected -> 400
  for (const immutableField of ["cycleId", "patientId", "organizationId", "siteId", "lastDraftedDueDate", "createdBy"]) {
    const immRes = await patchCyclePatch(
      new Request(`http://localhost:3000/api/coordination/cycles/${cycle.cycleId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: coordCookie },
        body: JSON.stringify({ [immutableField]: "TAMPERED", frequencyDays: 28 }),
      }),
      { params: Promise.resolve({ cycleId: cycle.cycleId }) }
    );
    assert.equal(immRes.status, 400, `Expected 400 when attempting to modify '${immutableField}'`);
  }

  // PATCH cannot introduce an unverified hospitalId when patient.hospitalId is absent -> 400
  const unverifiedPatchHosp = await patchCyclePatch(
    new Request(`http://localhost:3000/api/coordination/cycles/${cycle.cycleId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: coordCookie },
      body: JSON.stringify({ hospitalId: "HOSP-UNVERIFIED" }),
    }),
    { params: Promise.resolve({ cycleId: cycle.cycleId }) }
  );
  assert.equal(unverifiedPatchHosp.status, 400);

  // Schedule conflict with existing lastDraftedDueDate -> 409
  const draftConflictRes = await patchCyclePatch(
    new Request(`http://localhost:3000/api/coordination/cycles/${cycle.cycleId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: coordCookie },
      body: JSON.stringify({ nextTransfusionDate: "2026-12-10" }),
    }),
    { params: Promise.resolve({ cycleId: cycle.cycleId }) }
  );
  assert.equal(draftConflictRes.status, 409);

  // Stale expectedUpdatedAt concurrency conflict -> 409
  const staleRes = await patchCyclePatch(
    new Request(`http://localhost:3000/api/coordination/cycles/${cycle.cycleId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: coordCookie },
      body: JSON.stringify({ frequencyDays: 28, expectedUpdatedAt: "2020-01-01T00:00:00.000Z" }),
    }),
    { params: Promise.resolve({ cycleId: cycle.cycleId }) }
  );
  assert.equal(staleRes.status, 409);

  // Valid PATCH with matching expectedUpdatedAt updates mutable fields and preserves draft metadata
  const okPatchRes = await patchCyclePatch(
    new Request(`http://localhost:3000/api/coordination/cycles/${cycle.cycleId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: coordCookie },
      body: JSON.stringify({
        frequencyDays: 28,
        unitsRequired: 2,
        urgency: "CRITICAL",
        notes: "Updated protocol",
        expectedUpdatedAt: draftedCycle.updatedAt,
      }),
    }),
    { params: Promise.resolve({ cycleId: cycle.cycleId }) }
  );
  assert.equal(okPatchRes.status, 200);
  const okPatchData = await okPatchRes.json();
  assert.equal(okPatchData.cycle.frequencyDays, 28);
  assert.equal(okPatchData.cycle.unitsRequired, 2);
  assert.equal(okPatchData.cycle.urgency, "CRITICAL");
  assert.equal(okPatchData.cycle.lastDraftedDueDate, "2026-12-10");
  assert.equal(okPatchData.cycle.lastDraftRequestId, draftedCycle.lastDraftRequestId);

  // Invalid status transition -> 400
  const badStatusRes = await patchCyclePatch(
    new Request(`http://localhost:3000/api/coordination/cycles/${cycle.cycleId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: coordCookie },
      body: JSON.stringify({ status: "COMPLETED" }),
    }),
    { params: Promise.resolve({ cycleId: cycle.cycleId }) }
  );
  assert.equal(badStatusRes.status, 400);

  // Pause -> PAUSED and remains paused (skipped by draftDueCycles), then Resume -> ACTIVE
  const pauseRes = await patchCyclePatch(
    new Request(`http://localhost:3000/api/coordination/cycles/${cycle.cycleId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: coordCookie },
      body: JSON.stringify({ status: "PAUSED" }),
    }),
    { params: Promise.resolve({ cycleId: cycle.cycleId }) }
  );
  assert.equal(pauseRes.status, 200);
  assert.equal((await pauseRes.json()).cycle.status, "PAUSED");

  const pausedDraftCheck = await service.draftDueCycles({ asOfDate: "2026-12-28", windowDays: 7 });
  assert.equal(pausedDraftCheck.length, 0);

  // Concurrent PATCH requests with the same expectedUpdatedAt -> one succeeds (200), one fails (409), no silent overwrite
  const beforeConcurrent = await store.getCycle(cycle.cycleId);
  const [cPatch1, cPatch2] = await Promise.all([
    patchCyclePatch(
      new Request(`http://localhost:3000/api/coordination/cycles/${cycle.cycleId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: coordCookie },
        body: JSON.stringify({ notes: "Concurrent A", expectedUpdatedAt: beforeConcurrent.updatedAt }),
      }),
      { params: Promise.resolve({ cycleId: cycle.cycleId }) }
    ),
    patchCyclePatch(
      new Request(`http://localhost:3000/api/coordination/cycles/${cycle.cycleId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: coordCookie },
        body: JSON.stringify({ notes: "Concurrent B", expectedUpdatedAt: beforeConcurrent.updatedAt }),
      }),
      { params: Promise.resolve({ cycleId: cycle.cycleId }) }
    ),
  ]);
  const concurrentStatuses = [cPatch1.status, cPatch2.status].sort();
  assert.deepEqual(concurrentStatuses, [200, 409]);
  const winnerNotes = (await store.getCycle(cycle.cycleId)).notes;
  assert.ok(winnerNotes === "Concurrent A" || winnerNotes === "Concurrent B");

  const resumeRes = await patchCyclePatch(
    new Request(`http://localhost:3000/api/coordination/cycles/${cycle.cycleId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: coordCookie },
      body: JSON.stringify({ status: "ACTIVE" }),
    }),
    { params: Promise.resolve({ cycleId: cycle.cycleId }) }
  );
  assert.equal(resumeRes.status, 200);
  assert.equal((await resumeRes.json()).cycle.status, "ACTIVE");
});
