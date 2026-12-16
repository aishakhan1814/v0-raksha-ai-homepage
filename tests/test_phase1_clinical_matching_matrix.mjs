import test, { afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { CoordinationEngine, DEFAULT_MIN_DONATION_INTERVAL_DAYS, setCoordinationEngineForTesting } from "../lib/coordination/engine.ts";
import { CoordinationStore } from "../lib/coordination/store.ts";
import { buildDonorStatusFeatures } from "../lib/ml/donor-status.ts";
import { POST as matchPost } from "../app/api/match/route.ts";
import { POST as coordMatchesPost } from "../app/api/coordination/requests/[requestId]/matches/route.ts";
import { signJWT, JWT_SECRET } from "../lib/auth.ts";
import { getPersistentDb } from "../lib/mongodb.ts";

let dataDir;
const originalFetch = globalThis.fetch;
const originalUrl = process.env.FASTAPI_BACKEND_URL;
const originalKey = process.env.RAKSHAI_ML_API_KEY;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rakshai-phase1-matrix-"));
});

afterEach(() => {
  setCoordinationEngineForTesting(null);
  globalThis.fetch = originalFetch;
  if (originalUrl === undefined) delete process.env.FASTAPI_BACKEND_URL;
  else process.env.FASTAPI_BACKEND_URL = originalUrl;
  if (originalKey === undefined) delete process.env.RAKSHAI_ML_API_KEY;
  else process.env.RAKSHAI_ML_API_KEY = originalKey;
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  dataDir = undefined;
});

function makeDonor(overrides = {}) {
  return {
    donorId: "DNR-BASE",
    firstName: "Synth",
    lastName: "Donor",
    bloodType: "O+",
    city: "Jubilee Hills, Hyderabad",
    latitude: 17.4165,
    longitude: 78.4382,
    phone: "+919000077001",
    hasConditions: "no",
    eligibilityStatus: "eligible",
    donationHistoryType: "FIRST_TIME",
    lastDonated: null,
    extendedAntigens: ["K-", "E-"],
    consentNotify: true,
    ...overrides,
  };
}

function createHarness(donors = []) {
  const store = new CoordinationStore({ dataDir, useMongo: false });
  store.setDonors(donors);
  const engine = new CoordinationEngine(store);
  return { store, engine };
}

test("Cases 1-3: Gate 1 ABO/RhD red-cell compatibility and malformed/missing blood group handling", async () => {
  const donors = [
    makeDonor({ donorId: "D-ABO-COMPAT", bloodType: "O-" }),
    makeDonor({ donorId: "D-ABO-INCOMPAT", bloodType: "AB+" }),
    makeDonor({ donorId: "D-ABO-MISSING", bloodType: "" }),
    makeDonor({ donorId: "D-ABO-BADTYPE", bloodType: 12345 }),
    makeDonor({ donorId: "D-ABO-INVALID", bloodType: "Z+" }),
  ];
  const { engine } = createHarness(donors);
  const res = await engine.evaluateClinicalCandidates(donors, {
    patientBlood: "A+",
    patientCity: "Hyderabad",
    antibodyHistoryStatus: "recorded",
    antibodyHistory: [],
  });

  assert.deepEqual(res.eligibleEntries.map((e) => e.candidate.donorId), ["D-ABO-COMPAT"]);
  assert.equal(res.excluded.abo_fail, 1);
  assert.equal(res.excluded.incomplete, 3);
  assert.equal(res.reviewEntries.length, 0);
});

test("Cases 4-8: Gate 2 & 2A Antibody history states and donor antigen profile rules", async () => {
  const donors = [
    makeDonor({ donorId: "D-AG-OK", extendedAntigens: ["K-", "E-"] }),
    makeDonor({ donorId: "D-AG-CONFLICT", extendedAntigens: ["K+", "E-"] }),
    makeDonor({ donorId: "D-AG-MISSING", extendedAntigens: null }),
    makeDonor({ donorId: "D-AG-PARTIAL", extendedAntigens: ["K-"] }),
  ];
  const { engine } = createHarness(donors);

  // Case 4: Documented negative / no relevant antibody history proceeds cleanly
  const negRes = await engine.evaluateClinicalCandidates(donors, {
    patientBlood: "O+",
    patientCity: "Hyderabad",
    antibodyHistoryStatus: "recorded",
    antibodyHistory: [],
  });
  assert.equal(negRes.eligibleEntries.length, 4);

  // Cases 5-7: Known specificity (Anti-K & Anti-E)
  const abRes = await engine.evaluateClinicalCandidates(donors, {
    patientBlood: "O+",
    patientCity: "Hyderabad",
    antibodyHistoryStatus: "recorded",
    antibodyHistory: ["Anti-K", "Anti-E"],
  });
  assert.deepEqual(abRes.eligibleEntries.map((e) => e.candidate.donorId), ["D-AG-OK"]);
  assert.equal(abRes.excluded.antigen_fail, 1);
  assert.deepEqual(abRes.reviewEntries.map((r) => r.donorId).sort(), ["D-AG-MISSING", "D-AG-PARTIAL"]);
  assert.ok(abRes.reviewEntries.every((r) => r.reviewReasons.includes("UNKNOWN_DONOR_ANTIGENS")));

  // Case 8: Unknown / unresolved antibody specificity or status marks request for review
  for (const status of ["not_recorded", "unknown", "unresolved"]) {
    const revRes = await engine.evaluateClinicalCandidates(donors, {
      patientBlood: "O+",
      patientCity: "Hyderabad",
      antibodyHistoryStatus: status,
      antibodyHistory: [],
    });
    assert.equal(revRes.eligibleEntries.length, 0);
    assert.equal(revRes.reviewRequired, true);
    assert.equal(revRes.reviewReason, "UNRESOLVED_PATIENT_ANTIBODY_HISTORY");
  }

  await assert.rejects(
    () =>
      engine.evaluateClinicalCandidates(donors, {
        patientBlood: "O+",
        patientCity: "Hyderabad",
        antibodyHistoryStatus: "recorded",
        antibodyHistory: ["Unresolved-Ab"],
      }),
    /Malformed antibody/
  );
});

test("Cases 9-11: Gate 3 Preliminary donor eligibility (pass, explicit ineligible, missing screening)", async () => {
  const donors = [
    makeDonor({ donorId: "D-PRELIM-OK", hasConditions: "no", eligibilityStatus: "eligible" }),
    makeDonor({ donorId: "D-PRELIM-COND-YES", hasConditions: "yes", eligibilityStatus: "eligible" }),
    makeDonor({ donorId: "D-PRELIM-NOT-ELIG", hasConditions: "no", eligibilityStatus: "not eligible" }),
    makeDonor({ donorId: "D-PRELIM-MISSING-COND", hasConditions: null, eligibilityStatus: "eligible" }),
    makeDonor({ donorId: "D-PRELIM-PENDING-STATUS", hasConditions: "no", eligibilityStatus: "pending" }),
  ];
  const { engine } = createHarness(donors);
  const res = await engine.evaluateClinicalCandidates(donors, {
    patientBlood: "O+",
    patientCity: "Hyderabad",
    antibodyHistoryStatus: "recorded",
    antibodyHistory: [],
  });

  assert.deepEqual(res.eligibleEntries.map((e) => e.candidate.donorId), ["D-PRELIM-OK"]);
  assert.equal(res.excluded.conditions, 2);
  assert.deepEqual(res.reviewEntries.map((r) => r.donorId).sort(), ["D-PRELIM-MISSING-COND", "D-PRELIM-PENDING-STATUS"]);
  assert.ok(res.reviewEntries.every((r) => r.reviewReasons.includes("MISSING_PRELIMINARY_ELIGIBILITY")));
});

test("Cases 12-15: Gate 4 Donation interval policy, first-time, unknown history, and calendar rollover dates", async () => {
  const validOld = new Date(Date.now() - (DEFAULT_MIN_DONATION_INTERVAL_DAYS + 15) * 86400000).toISOString().split("T")[0];
  const recent = new Date(Date.now() - 15 * 86400000).toISOString().split("T")[0];
  const donors = [
    makeDonor({ donorId: "D-INT-SATISFIED", donationHistoryType: "PREVIOUS_DONOR", lastDonated: validOld }),
    makeDonor({ donorId: "D-INT-RECENT", donationHistoryType: "PREVIOUS_DONOR", lastDonated: recent }),
    makeDonor({ donorId: "D-INT-FIRST", donationHistoryType: "FIRST_TIME", lastDonated: null }),
    makeDonor({ donorId: "D-INT-UNKNOWN", donationHistoryType: undefined, lastDonated: null }),
    makeDonor({ donorId: "D-INT-ROLLOVER", donationHistoryType: "PREVIOUS_DONOR", lastDonated: "2026-02-31" }),
  ];
  const { engine } = createHarness(donors);
  const res = await engine.evaluateClinicalCandidates(donors, {
    patientBlood: "O+",
    patientCity: "Hyderabad",
    antibodyHistoryStatus: "recorded",
    antibodyHistory: [],
  });

  assert.deepEqual(res.eligibleEntries.map((e) => e.candidate.donorId).sort(), ["D-INT-FIRST", "D-INT-SATISFIED"]);
  assert.equal(res.excluded.inactive, 1);
  const byReviewId = new Map(res.reviewEntries.map((r) => [r.donorId, r.reviewReasons]));
  assert.deepEqual(byReviewId.get("D-INT-UNKNOWN"), ["MISSING_DONATION_HISTORY"]);
  assert.deepEqual(byReviewId.get("D-INT-ROLLOVER"), ["INVALID_DONATION_HISTORY"]);
});

test("Cases 16-18: Gate 5 Notification consent granted, denied/opted-out, and missing/unknown consent review", async () => {
  const donors = [
    makeDonor({ donorId: "D-CONS-TRUE", phone: "+919000066001", consentNotify: true }),
    makeDonor({ donorId: "D-CONS-FALSE", phone: "+919000066002", consentNotify: false }),
    makeDonor({ donorId: "D-CONS-OPTEDOUT", phone: "+919000066003", consentNotify: true }),
    makeDonor({ donorId: "D-CONS-MISSING", phone: "+919000066004", consentNotify: undefined }),
    makeDonor({ donorId: "D-CONS-NULL", phone: "+919000066005", consentNotify: null }),
  ];
  const { store, engine } = createHarness(donors);
  await store.saveDonorOptOut({
    donorId: "D-CONS-OPTEDOUT",
    phoneNormalized: "+919000066003",
    optedOutAt: new Date().toISOString(),
    channel: "SMS",
    reason: "STOP",
  });

  const res = await engine.evaluateClinicalCandidates(donors, {
    patientBlood: "O+",
    patientCity: "Hyderabad",
    antibodyHistoryStatus: "recorded",
    antibodyHistory: [],
  });

  assert.deepEqual(res.eligibleEntries.map((e) => e.candidate.donorId), ["D-CONS-TRUE"]);
  assert.equal(res.excluded.consent_blocked, 1);
  assert.equal(res.excluded.opted_out, 1);
  assert.deepEqual(res.reviewEntries.map((r) => r.donorId).sort(), ["D-CONS-MISSING", "D-CONS-NULL"]);
  assert.ok(res.reviewEntries.every((r) => r.reviewReasons.includes("UNKNOWN_DONOR_CONSENT")));
});

test("Cases 19-27: Gate 6 Location, permitted radius R boundaries, zero/missing/invalid radius, and coordinate precedence", async () => {
  // Patient in Jubilee Hills (17.4165, 78.4382)
  // D-ZERO: exact same coords -> 0 km -> P = 100
  // D-IN: Banjara Hills (17.4150, 78.4400) -> ~0.3 km -> inside R
  // D-BOUNDARY: Kokapet/far coord -> check exact boundary with custom R
  const donors = [
    makeDonor({ donorId: "D-ZERO", city: "Jubilee Hills, Hyderabad", latitude: 17.4165, longitude: 78.4382 }),
    makeDonor({ donorId: "D-TIE-2", city: "Jubilee Hills, Hyderabad", latitude: 17.4165, longitude: 78.4382 }),
    makeDonor({ donorId: "D-TIE-1", city: "Jubilee Hills, Hyderabad", latitude: 17.4165, longitude: 78.4382 }),
    makeDonor({ donorId: "D-MID", city: "Uppal, Hyderabad", latitude: 17.3800, longitude: 78.5500 }),
    makeDonor({ donorId: "D-OUT", city: "Pune", latitude: 18.5204, longitude: 73.8567 }),
    makeDonor({ donorId: "D-NO-COORDS", city: "UnknownPlace", latitude: undefined, longitude: undefined }),
  ];
  const { engine } = createHarness(donors);

  // Measure Uppal exact distance first
  const probe = await engine.evaluateClinicalCandidates([donors[3]], {
    patientBlood: "O+",
    patientCity: "Hyderabad",
    patientLatitude: 17.4165,
    patientLongitude: 78.4382,
    antibodyHistoryStatus: "recorded",
    antibodyHistory: [],
    maxDistanceKm: 100,
  });
  const exactUppalKm = probe.eligibleEntries[0].candidate.distanceKm;

  // Case 24: Exact boundary R === exactUppalKm -> D-MID passes with score 0; D-OUT excluded
  const boundaryRes = await engine.evaluateClinicalCandidates(donors, {
    patientBlood: "O+",
    patientCity: "Hyderabad",
    patientLatitude: 17.4165,
    patientLongitude: 78.4382,
    antibodyHistoryStatus: "recorded",
    antibodyHistory: [],
    maxDistanceKm: exactUppalKm,
  });
  assert.deepEqual(
    boundaryRes.eligibleEntries.map((e) => e.candidate.donorId),
    ["D-TIE-1", "D-TIE-2", "D-ZERO", "D-MID"]
  );
  assert.equal(boundaryRes.eligibleEntries[0].candidate.operationalPriorityScore, 100);
  assert.equal(boundaryRes.eligibleEntries[3].candidate.operationalPriorityScore, 0);
  assert.equal(boundaryRes.excluded.distance, 1);
  assert.equal(boundaryRes.excluded.incomplete, 1);

  // Case 22: Missing patient coordinates
  await assert.rejects(
    () =>
      engine.evaluateClinicalCandidates(donors, {
        patientBlood: "O+",
        patientCity: "UnknownCity",
        antibodyHistoryStatus: "recorded",
        antibodyHistory: [],
      }),
    /Patient location is unavailable/
  );

  // Case 27: Invalid or zero permitted radius rejected across engine and APIs
  for (const badRadius of [0, -10, Number.NaN]) {
    await assert.rejects(
      () =>
        engine.evaluateClinicalCandidates(donors, {
          patientBlood: "O+",
          patientCity: "Hyderabad",
          antibodyHistoryStatus: "recorded",
          antibodyHistory: [],
          maxDistanceKm: badRadius,
        }),
      /maxDistanceKm must be a positive finite number/
    );
  }

  // Verify API rejection of maxDistanceKm: 0
  const db = await getPersistentDb();
  const coordId = `COORD-RAD-${Date.now()}`;
  const coordEmail = `rad.${Date.now()}@raksha.ai`;
  await db.collection("coordinators").insertOne({ coordinatorId: coordId, email: coordEmail, role: "coordinator", orgId: "ORG-RAD", siteId: "SITE-RAD" });
  const token = signJWT({ userId: coordId, email: coordEmail, role: "coordinator", orgId: "ORG-RAD", siteId: "SITE-RAD" }, JWT_SECRET);

  setCoordinationEngineForTesting(engine);
  const badApiMatch = await matchPost(
    new Request("http://localhost/api/match", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ blood_group: "O+", city: "Hyderabad", antibodyHistoryStatus: "negative", maxDistanceKm: 0 }),
    })
  );
  assert.equal(badApiMatch.status, 400);

  const reqRec = await engine.createRequest({
    patientId: "PAT-RAD", patientName: "Rad", bloodGroup: "O+", city: "Hyderabad", hospital: "Apollo",
    antibodyHistoryStatus: "negative", antibodyHistory: [],
  }, { userId: coordId, role: "coordinator", orgId: "ORG-RAD", siteId: "SITE-RAD" });
  const badCoordMatches = await coordMatchesPost(
    new Request(`http://localhost/api/coordination/requests/${reqRec.requestId}/matches`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ maxDistanceKm: 0 }),
    }),
    { params: Promise.resolve({ requestId: reqRec.requestId }) }
  );
  assert.equal(badCoordMatches.status, 400);
});

test("Cases 28-30: Shortlist rules (5 primary, 10 backup, <5 and >15 counts)", async () => {
  // Fewer than 5 eligible candidates (3)
  const threeDonors = Array.from({ length: 3 }, (_, i) =>
    makeDonor({ donorId: `D-FEW-${i + 1}`, phone: `+91900005500${i + 1}` })
  );
  const { engine: fewEngine } = createHarness(threeDonors);
  const reqFew = await fewEngine.createRequest({
    patientId: "PAT-FEW", patientName: "Few", bloodGroup: "O+", city: "Hyderabad", hospital: "Apollo",
    antibodyHistoryStatus: "negative", antibodyHistory: [],
  }, { userId: "PAT-FEW", role: "patient" });
  const resFew = await fewEngine.generateMatches(reqFew.requestId, { userId: "COORD-1", role: "coordinator" });
  assert.equal(resFew.candidates.length, 3);
  assert.equal(resFew.backupCandidates.length, 0);

  // More than 15 eligible candidates (18)
  const eighteenDonors = Array.from({ length: 18 }, (_, i) =>
    makeDonor({ donorId: `D-MANY-${String(i + 1).padStart(2, "0")}`, phone: `+9190000440${String(i + 1).padStart(2, "0")}` })
  );
  const { engine: manyEngine } = createHarness(eighteenDonors);
  const reqMany = await manyEngine.createRequest({
    patientId: "PAT-MANY", patientName: "Many", bloodGroup: "O+", city: "Hyderabad", hospital: "Apollo",
    antibodyHistoryStatus: "negative", antibodyHistory: [],
  }, { userId: "PAT-MANY", role: "patient" });
  const resMany = await manyEngine.generateMatches(reqMany.requestId, { userId: "COORD-1", role: "coordinator" });
  assert.equal(resMany.candidates.length, 5);
  assert.equal(resMany.backupCandidates.length, 10);
  assert.deepEqual(resMany.candidates.map((c) => c.donorId), ["D-MANY-01", "D-MANY-02", "D-MANY-03", "D-MANY-04", "D-MANY-05"]);
  assert.equal(resMany.backupCandidates[0].donorId, "D-MANY-06");
  assert.equal(resMany.backupCandidates[9].donorId, "D-MANY-15");
});

test("Cases 31-34: RAG cannot inject/override eligibility and XGBoost cannot alter eligibility or fabricate missing features", async () => {
  // Cases 33-34: XGBoost isolation + missing ML features
  process.env.FASTAPI_BACKEND_URL = "https://ml-isolated.example.test";
  process.env.RAKSHAI_ML_API_KEY = "synthetic-ml-key";
  globalThis.fetch = async () =>
    Response.json({
      is_inactive: 0,
      status_label: "Active",
      probabilities: { active: 0.99, inactive: 0.01 },
      model_version: "1.0.0",
    });

  const complete = makeDonor({
    donorId: "D-ML-FURTHER",
    city: "Uppal, Hyderabad",
    latitude: 17.3800,
    longitude: 78.5500,
    cycle_of_donations: 4,
    frequency_in_days: 120,
    registrationDate: "2024-01-01",
    role: "Donor",
    blood_group: "O Positive",
    gender: "Male",
    donorType: "Repeat",
    eligibilityStatus: "eligible",
  });
  const missingFeaturesCloser = makeDonor({
    donorId: "D-ML-MISSING-CLOSER",
    city: "Jubilee Hills, Hyderabad",
    latitude: 17.4165,
    longitude: 78.4382,
    cycle_of_donations: null,
    frequency_in_days: null,
  });
  const ineligibleWithMl = makeDonor({
    donorId: "D-ML-INELIGIBLE",
    bloodType: "AB+",
    cycle_of_donations: 8,
    frequency_in_days: 90,
    registrationDate: "2023-01-01",
    role: "Donor",
    blood_group: "AB Positive",
    gender: "Female",
    donorType: "Repeat",
    eligibilityStatus: "eligible",
  });

  assert.equal(buildDonorStatusFeatures(missingFeaturesCloser), null);
  assert.ok(buildDonorStatusFeatures(complete));

  const { engine } = createHarness([complete, missingFeaturesCloser, ineligibleWithMl]);
  const req = await engine.createRequest({
    patientId: "PAT-ML-ISO",
    patientName: "ML Iso",
    bloodGroup: "O+",
    city: "Hyderabad",
    latitude: 17.4165,
    longitude: 78.4382,
    hospital: "Apollo",
    antibodyHistoryStatus: "negative",
    antibodyHistory: [],
  }, { userId: "PAT-ML-ISO", role: "patient" });

  const matched = await engine.generateMatches(req.requestId, { userId: "COORD-1", role: "coordinator" });
  assert.deepEqual(matched.candidates.map((c) => c.donorId), ["D-ML-MISSING-CLOSER", "D-ML-FURTHER"]);
  assert.equal(matched.candidates[0].mlAssistiveApplied, false);
  assert.equal(matched.candidates[0].mlDonorStatusScore, undefined);
  assert.equal(matched.candidates[1].mlAssistiveApplied, true);
  assert.equal(matched.candidates[1].compositeScore, matched.candidates[1].operationalPriorityScore);

  // Cases 31-32: RAG cannot add excluded donor or override risk/score
  const db = await getPersistentDb();
  const suffix = Date.now();
  const coordId = `COORD-RAG-P1-${suffix}`;
  const coordEmail = `rag.p1.${suffix}@raksha.ai`;
  await db.collection("coordinators").insertOne({ coordinatorId: coordId, email: coordEmail, role: "coordinator", orgId: "ORG-RAG-P1", siteId: "SITE-RAG-P1" });
  await db.collection("donors").insertMany([
    { ...complete, donorId: `D-RAG-ELIG-${suffix}`, orgId: "ORG-RAG-P1", siteId: "SITE-RAG-P1" },
    { ...ineligibleWithMl, donorId: `D-RAG-EXCL-${suffix}`, orgId: "ORG-RAG-P1", siteId: "SITE-RAG-P1" },
  ]);
  const token = signJWT({ userId: coordId, email: coordEmail, role: "coordinator", orgId: "ORG-RAG-P1", siteId: "SITE-RAG-P1" }, JWT_SECRET);

  // Even when GEMINI/ANTHROPIC aren't configured, local RAG fallback adjusts score by -10 and sets Moderate risk
  // when antibodyHistory is non-empty; POST /api/match must still preserve canonical score & Low risk and never add D-RAG-EXCL.
  const apiRes = await matchPost(
    new Request("http://localhost/api/match", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ blood_group: "O+", city: "Hyderabad", antibody_history: ["Anti-K"], antibodyHistoryStatus: "recorded" }),
    })
  );
  assert.equal(apiRes.status, 200);
  const apiData = await apiRes.json();
  assert.deepEqual(apiData.top_matches.map((m) => m.donor_id), [`D-RAG-ELIG-${suffix}`]);
  assert.equal(apiData.top_matches[0].alloimmunization_risk, "Low");
});

test("Task 5 Regression A: Omitted, empty-without-status, unknown, unresolved, and patient-self-reported antibody histories fail closed to REVIEW", async () => {
  const { POST: coordRequestsPost } = await import("../app/api/coordination/requests/route.ts");
  const { POST: emergencyPost } = await import("../app/api/request-donor/route.ts");

  const donors = [makeDonor({ donorId: "D-SAFE-NEG", extendedAntigens: ["K-"] })];
  const { engine } = createHarness(donors);

  // 1. Both fields omitted -> REVIEW (never documented negative)
  const omittedEval = await engine.evaluateClinicalCandidates(donors, {
    patientBlood: "O+",
    patientCity: "Hyderabad",
  });
  assert.equal(omittedEval.eligibleEntries.length, 0);
  assert.equal(omittedEval.reviewRequired, true);
  assert.equal(omittedEval.reviewReason, "UNRESOLVED_PATIENT_ANTIBODY_HISTORY");

  // 2. Empty array without explicit negative/recorded status -> REVIEW
  const emptyWithoutStatus = await engine.evaluateClinicalCandidates(donors, {
    patientBlood: "O+",
    patientCity: "Hyderabad",
    antibodyHistory: [],
  });
  assert.equal(emptyWithoutStatus.eligibleEntries.length, 0);
  assert.equal(emptyWithoutStatus.reviewRequired, true);

  // 3. Unknown, unresolved, or patient_self_reported source -> REVIEW
  for (const extra of [
    { antibodyHistoryStatus: "unknown", antibodyHistory: [] },
    { antibodyHistoryStatus: "unresolved", antibodyHistory: [] },
    { antibodyHistoryStatus: "not_recorded", antibodyHistory: [] },
    { antibodyHistoryStatus: "negative", antibodyHistorySource: "patient_self_reported", antibodyHistory: [] },
  ]) {
    const res = await engine.evaluateClinicalCandidates(donors, {
      patientBlood: "O+",
      patientCity: "Hyderabad",
      ...extra,
    });
    assert.equal(res.eligibleEntries.length, 0);
    assert.equal(res.reviewRequired, true);
    assert.equal(res.reviewReason, "UNRESOLVED_PATIENT_ANTIBODY_HISTORY");
  }

  // 4. Explicitly documented negative history proceeds past Gate 2
  for (const negExtra of [
    { antibodyHistoryStatus: "negative" },
    { antibodyHistoryStatus: "none" },
    { antibodyHistoryStatus: "recorded", antibodyHistory: [] },
    { antibodyHistorySource: "coordinator_recorded", antibodyHistory: [] },
  ]) {
    const res = await engine.evaluateClinicalCandidates(donors, {
      patientBlood: "O+",
      patientCity: "Hyderabad",
      ...negExtra,
    });
    assert.equal(res.eligibleEntries.length, 1);
    assert.equal(res.reviewRequired, undefined);
  }

  // 5. Patient caller to POST /api/coordination/requests cannot spoof coordinator-verified antibody history
  setCoordinationEngineForTesting(engine);
  const patToken = signJWT({ userId: "PAT-SPOOF-AB", role: "patient", email: "pat.spoof@example.test" }, JWT_SECRET);
  const forgedSourceRes = await coordRequestsPost(
    new Request("http://localhost/api/coordination/requests", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `raksha_token=${patToken}` },
      body: JSON.stringify({
        patientId: "PAT-SPOOF-AB",
        patientName: "Spoof Test",
        bloodGroup: "O+",
        city: "Hyderabad",
        hospital: "Apollo",
        antibodyHistory: [],
        antibodyHistoryStatus: "recorded",
        antibodyHistorySource: "coordinator_recorded",
      }),
    })
  );
  assert.equal(forgedSourceRes.status, 403);

  // Even without explicit forged source string, patient cannot establish documented negative status on their own
  const patCreateRes = await coordRequestsPost(
    new Request("http://localhost/api/coordination/requests", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `raksha_token=${patToken}` },
      body: JSON.stringify({
        patientId: "PAT-SPOOF-AB",
        patientName: "Spoof Test",
        bloodGroup: "O+",
        city: "Hyderabad",
        hospital: "Apollo",
        antibodyHistory: [],
        antibodyHistoryStatus: "recorded",
      }),
    })
  );
  assert.equal(patCreateRes.status, 201);
  const patCreated = await patCreateRes.json();
  assert.equal(patCreated.request.input.antibodyHistoryStatus, "not_recorded");
  assert.equal(patCreated.request.input.antibodyHistorySource, "not_recorded");

  const matchedSpoofed = await engine.generateMatches(patCreated.request.requestId, { userId: "COORD-1", role: "coordinator" });
  assert.deepEqual(matchedSpoofed.candidates, []);
  assert.deepEqual(matchedSpoofed.clinicalMatchingStatus, {
    status: "REVIEW",
    reason: "unresolved_patient_antibody_history",
  });

  // 6. Emergency SOS (/api/request-donor) never treats missing patient.antibodyHistory / self-reported complication as documented negative
  const db = await getPersistentDb();
  const patSosId = `PAT-SOS-NOAB-${Date.now()}`;
  await db.collection("patients").insertOne({
    patientId: patSosId,
    firstName: "NoAb",
    lastName: "Emergency",
    bloodGroup: "O+",
    city: "Hyderabad",
    complication: [],
    antibodyHistory: null,
    antibodyHistorySource: "not_recorded",
  });
  const sosToken = signJWT({ userId: patSosId, role: "patient" }, JWT_SECRET);
  const sosRes = await emergencyPost(
    new Request("http://localhost/api/request-donor", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${sosToken}` },
      body: JSON.stringify({ patientId: patSosId }),
    })
  );
  assert.equal(sosRes.status, 201);
  const sosData = await sosRes.json();
  assert.equal(sosData.request.input.antibodyHistoryStatus, "not_recorded");
  assert.deepEqual(sosData.request.candidates, []);
  assert.deepEqual(sosData.request.clinicalMatchingStatus, {
    status: "REVIEW",
    reason: "unresolved_patient_antibody_history",
  });
});

test("Task 5 Regression B: External ML (NEXT_PUBLIC_MODEL_API) and RAG cannot change canonical proximity score, order, or inject excluded donors", async () => {
  const db = await getPersistentDb();
  const suffix = Date.now();
  const coordId = `COORD-ORDER-${suffix}`;
  const coordEmail = `order.${suffix}@raksha.ai`;
  await db.collection("coordinators").insertOne({ coordinatorId: coordId, email: coordEmail, role: "coordinator", orgId: "ORG-ORD", siteId: "SITE-ORD" });

  const closerId = `D-CLOSER-${suffix}`;
  const furtherId = `D-FURTHER-${suffix}`;
  const excludedId = `D-EXCL-${suffix}`;

  await db.collection("donors").insertMany([
    makeDonor({
      donorId: furtherId,
      city: "Uppal, Hyderabad",
      latitude: 17.3800,
      longitude: 78.5500,
      phone: "+919000088002",
      orgId: "ORG-ORD",
      siteId: "SITE-ORD",
    }),
    makeDonor({
      donorId: closerId,
      city: "Jubilee Hills, Hyderabad",
      latitude: 17.4165,
      longitude: 78.4382,
      phone: "+919000088001",
      orgId: "ORG-ORD",
      siteId: "SITE-ORD",
    }),
    makeDonor({
      donorId: excludedId,
      bloodType: "AB+",
      city: "Jubilee Hills, Hyderabad",
      latitude: 17.4165,
      longitude: 78.4382,
      phone: "+919000088003",
      orgId: "ORG-ORD",
      siteId: "SITE-ORD",
    }),
  ]);

  const token = signJWT({ userId: coordId, email: coordEmail, role: "coordinator", orgId: "ORG-ORD", siteId: "SITE-ORD" }, JWT_SECRET);
  const origModelApi = process.env.NEXT_PUBLIC_MODEL_API;
  process.env.NEXT_PUBLIC_MODEL_API = "https://external-ml.example.test";

  // External ML returns reversed order, inflated score 99 for furtherId, deflated score 12 for closerId, and injects excludedId & fakeId
  globalThis.fetch = async () =>
    Response.json({
      success: true,
      top_matches: [
        { donor_id: "D-INJECTED-FAKE", composite_score: 100 },
        { donor_id: excludedId, composite_score: 99 },
        { donor_id: furtherId, composite_score: 99 },
        { donor_id: closerId, composite_score: 12 },
      ],
    });

  try {
    const res = await matchPost(
      new Request("http://localhost/api/match", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          blood_group: "O+",
          city: "Hyderabad",
          latitude: 17.4165,
          longitude: 78.4382,
          antibodyHistoryStatus: "negative",
        }),
      })
    );
    assert.equal(res.status, 200);
    const data = await res.json();

    // Exact canonical order MUST remain [closerId, furtherId] despite external ML + RAG
    assert.deepEqual(data.top_matches.map((m) => m.donor_id), [closerId, furtherId]);
    assert.equal(data.top_matches[0].composite_score, 100);
    assert.equal(data.top_matches[0].external_ml_score, 12);
    assert.ok(data.top_matches[1].composite_score < 100);
    assert.equal(data.top_matches[1].external_ml_score, 99);
    assert.equal(data.top_matches[0].rag_explanation !== undefined, true);
  } finally {
    if (origModelApi === undefined) delete process.env.NEXT_PUBLIC_MODEL_API;
    else process.env.NEXT_PUBLIC_MODEL_API = origModelApi;
  }
});

test("Task 5 Regression C: Preliminary eligibility boundary distinguishes self-reported hasConditions from clinician-verified screening and requires clinical screening", async () => {
  const donors = [
    makeDonor({ donorId: "D-SELF-ONLY", hasConditions: "no", eligibilityStatus: undefined }),
    makeDonor({ donorId: "D-CLIN-VER", hasConditions: "no", eligibilityStatus: "eligible" }),
  ];
  const { engine } = createHarness(donors);
  const evalRes = await engine.evaluateClinicalCandidates(donors, {
    patientBlood: "O+",
    patientCity: "Hyderabad",
    antibodyHistoryStatus: "negative",
  });

  const byId = new Map(evalRes.eligibleEntries.map((e) => [e.candidate.donorId, e.candidate]));
  assert.equal(byId.get("D-SELF-ONLY").preliminaryEligibilitySource, "self_reported_only");
  assert.equal(byId.get("D-SELF-ONLY").requiresClinicalScreening, true);
  assert.equal(byId.get("D-CLIN-VER").preliminaryEligibilitySource, "clinician_verified");
  assert.equal(byId.get("D-CLIN-VER").requiresClinicalScreening, true);
});

test("Task 2 Sign-off: Unsupported valid antibody specificity routes to REVIEW while malformed inputs fail validation", async () => {
  const donors = [makeDonor({ donorId: "D-COMPAT-ONLY", bloodType: "O+", extendedAntigens: ["K-"] })];
  const { engine } = createHarness(donors);

  // Valid clinical antibody outside SUPPORTED_ANTIBODY_RULES -> REVIEW, never treated as compatible
  for (const unsupported of ["Anti-Fya", "Duffy", "Anti-Jka"]) {
    const rev = await engine.evaluateClinicalCandidates(donors, {
      patientBlood: "O+",
      patientCity: "Hyderabad",
      antibodyHistoryStatus: "positive",
      antibodyHistory: [unsupported],
    });
    assert.equal(rev.reviewRequired, true);
    assert.equal(rev.reviewReason, "UNRESOLVED_PATIENT_ANTIBODY_HISTORY");
    assert.deepEqual(rev.eligibleEntries, []);
    assert.deepEqual(rev.unsupportedAntibodies, [unsupported]);
  }

  // Malformed / ambiguous lowercase / empty / non-string inputs -> validation error
  for (const malformed of ["UnknownAntibody", "", 123, "anti-e", "anti-c"]) {
    await assert.rejects(() =>
      engine.evaluateClinicalCandidates(donors, {
        patientBlood: "O+",
        patientCity: "Hyderabad",
        antibodyHistoryStatus: "positive",
        antibodyHistory: [malformed],
      })
    );
  }
});

test("Task 3 Sign-off: Antibody provenance rejects forged or unpersisted coordinator_recorded / clinician_verified claims", async () => {
  const { POST: coordRequestsPost } = await import("../app/api/coordination/requests/route.ts");
  const { POST: emergencyPost } = await import("../app/api/request-donor/route.ts");
  const db = await getPersistentDb();
  const suffix = Date.now();
  const { engine } = createHarness([makeDonor({ donorId: `D-PROV-${suffix}` })]);
  setCoordinationEngineForTesting(engine);

  const patId = `PAT-PROV-${suffix}`;
  await db.collection("patients").insertOne({
    patientId: patId,
    firstName: "Prov",
    lastName: "Patient",
    bloodGroup: "O+",
    city: "Hyderabad",
    antibodyHistoryStatus: "not_recorded",
    antibodyHistorySource: "not_recorded",
  });
  const patToken = signJWT({ userId: patId, role: "patient", email: `prov.${suffix}@example.test` }, JWT_SECRET);

  // 1. Patient cannot claim coordinator_recorded or clinician_verified on /api/match
  for (const forgedSource of ["coordinator_recorded", "clinician_verified"]) {
    const res = await matchPost(
      new Request("http://localhost/api/match", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${patToken}` },
        body: JSON.stringify({
          patientId: patId,
          blood_group: "O+",
          city: "Hyderabad",
          antibodyHistoryStatus: "negative",
          antibodyHistorySource: forgedSource,
        }),
      })
    );
    assert.equal(res.status, 403, `Expected 403 on /api/match for patient forged source ${forgedSource}`);
  }

  // 2. Patient cannot claim coordinator_recorded or clinician_verified on /api/request-donor
  for (const forgedSource of ["coordinator_recorded", "clinician_verified"]) {
    const res = await emergencyPost(
      new Request("http://localhost/api/request-donor", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${patToken}` },
        body: JSON.stringify({
          patientId: patId,
          antibodyHistorySource: forgedSource,
        }),
      })
    );
    assert.equal(res.status, 403, `Expected 403 on /api/request-donor for patient forged source ${forgedSource}`);
  }

  // 3. Unpersisted coordinator (not present in db.collection("coordinators")) cannot verify antibody history
  const ghostCoordToken = signJWT(
    { userId: `GHOST-COORD-${suffix}`, role: "coordinator", email: `ghost.${suffix}@raksha.ai`, orgId: "ORG-X", siteId: "SITE-X" },
    JWT_SECRET
  );
  const ghostReqRes = await coordRequestsPost(
    new Request("http://localhost/api/coordination/requests", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `raksha_token=${ghostCoordToken}` },
      body: JSON.stringify({
        patientId: patId,
        patientName: "Prov Patient",
        bloodGroup: "O+",
        city: "Hyderabad",
        hospital: "Apollo",
        antibodyHistoryStatus: "negative",
        antibodyHistory: [],
        antibodyHistorySource: "coordinator_recorded",
      }),
    })
  );
  assert.equal(ghostReqRes.status, 403);

  // 4. Persisted coordinator claiming clinician_verified without a persisted clinician_verified patient doc -> 403
  const realCoordId = `REAL-COORD-${suffix}`;
  const realCoordEmail = `real.coord.${suffix}@raksha.ai`;
  await db.collection("coordinators").insertOne({
    coordinatorId: realCoordId,
    email: realCoordEmail,
    role: "coordinator",
    orgId: "ORG-PROV",
    siteId: "SITE-PROV",
  });
  await db.collection("patients").updateOne(
    { patientId: patId },
    { $set: { orgId: "ORG-PROV", siteId: "SITE-PROV" } }
  );
  const realCoordToken = signJWT(
    { userId: realCoordId, role: "coordinator", email: realCoordEmail, orgId: "ORG-PROV", siteId: "SITE-PROV" },
    JWT_SECRET
  );

  const unbackedClinRes = await coordRequestsPost(
    new Request("http://localhost/api/coordination/requests", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `raksha_token=${realCoordToken}` },
      body: JSON.stringify({
        patientId: patId,
        patientName: "Prov Patient",
        bloodGroup: "O+",
        city: "Hyderabad",
        hospital: "Apollo",
        antibodyHistoryStatus: "negative",
        antibodyHistory: [],
        antibodyHistorySource: "clinician_verified",
      }),
    })
  );
  assert.equal(unbackedClinRes.status, 403);

  const unbackedMatchClinRes = await matchPost(
    new Request("http://localhost/api/match", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${realCoordToken}` },
      body: JSON.stringify({
        patientId: patId,
        blood_group: "O+",
        city: "Hyderabad",
        antibodyHistoryStatus: "negative",
        antibodyHistorySource: "clinician_verified",
      }),
    })
  );
  assert.equal(unbackedMatchClinRes.status, 403);

  // 5. Once patient record is authoritatively clinician_verified in MongoDB, persisted coordinator succeeds
  await db.collection("patients").updateOne(
    { patientId: patId },
    { $set: { antibodyHistoryStatus: "negative", antibodyHistory: [], antibodyHistorySource: "clinician_verified" } }
  );
  const backedClinRes = await coordRequestsPost(
    new Request("http://localhost/api/coordination/requests", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `raksha_token=${realCoordToken}` },
      body: JSON.stringify({
        patientId: patId,
        patientName: "Prov Patient",
        bloodGroup: "O+",
        city: "Hyderabad",
        hospital: "Apollo",
        antibodyHistoryStatus: "negative",
        antibodyHistory: [],
        antibodyHistorySource: "clinician_verified",
      }),
    })
  );
  assert.equal(backedClinRes.status, 201);
  const backedData = await backedClinRes.json();
  assert.equal(backedData.request.input.antibodyHistorySource, "clinician_verified");
});
