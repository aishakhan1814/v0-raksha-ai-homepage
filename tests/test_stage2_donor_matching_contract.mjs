import test, { afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { POST as registerDonorPost } from "../app/api/donor/register/route.ts";
import { getPersistentDb } from "../lib/mongodb.ts";
import { CoordinationEngine, DEFAULT_MIN_DONATION_INTERVAL_DAYS } from "../lib/coordination/engine.ts";
import { CoordinationStore } from "../lib/coordination/store.ts";

let dataDir;
const originalFetch = globalThis.fetch;
const originalUrl = process.env.FASTAPI_BACKEND_URL;
const originalKey = process.env.RAKSHAI_ML_API_KEY;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rakshai-stage2-contract-"));
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalUrl === undefined) delete process.env.FASTAPI_BACKEND_URL;
  else process.env.FASTAPI_BACKEND_URL = originalUrl;
  if (originalKey === undefined) delete process.env.RAKSHAI_ML_API_KEY;
  else process.env.RAKSHAI_ML_API_KEY = originalKey;
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  dataDir = undefined;
});

function createEngine(donors) {
  const store = new CoordinationStore({ dataDir, useMongo: false });
  store.setDonors(donors);
  return new CoordinationEngine(store);
}

test("A1. hasConditions normalizes 'No', 'NO', 'Yes', 'YES' and rejects invalid or missing values", async () => {
  const db = await getPersistentDb();
  const baseTs = Date.now();
  const cases = [
    { input: "No", expected: "no", idx: 1 },
    { input: "NO", expected: "no", idx: 2 },
    { input: "Yes", expected: "yes", idx: 3 },
    { input: "YES", expected: "yes", idx: 4 },
  ];

  for (const c of cases) {
    const res = await registerDonorPost(new Request("http://localhost/api/donor/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        firstName: "Cond",
        lastName: `Case${c.idx}`,
        phone: `+9197000100${c.idx}${String(baseTs).slice(-2)}`,
        email: `cond.${c.idx}.${baseTs}@example.test`,
        password: "Password123!",
        bloodType: "O+",
        city: "Hyderabad",
        hasConditions: c.input,
        donationHistoryType: "FIRST_TIME",
      }),
    }));
    assert.equal(res.status, 200, `Expected 200 for hasConditions='${c.input}'`);
    const body = await res.json();
    const doc = await db.collection("donors").findOne({ donorId: body.donorId });
    assert.equal(doc.hasConditions, c.expected);
  }

  for (const invalidVal of [undefined, "", "maybe", null]) {
    const res = await registerDonorPost(new Request("http://localhost/api/donor/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        firstName: "Invalid",
        lastName: "Cond",
        phone: `+9197000200${String(baseTs).slice(-4)}`,
        password: "Password123!",
        bloodType: "O+",
        city: "Hyderabad",
        hasConditions: invalidVal,
        donationHistoryType: "FIRST_TIME",
      }),
    }));
    assert.equal(res.status, 400, `Expected 400 for invalid hasConditions='${String(invalidVal)}'`);
  }
});

test("A2. All eight blood groups including AB+ and AB- map accurately in bloodType, bloodGroup, and blood_group", async () => {
  const db = await getPersistentDb();
  const baseTs = Date.now();
  const groups = [
    ["A+", "A Positive"],
    ["A-", "A Negative"],
    ["B+", "B Positive"],
    ["B-", "B Negative"],
    ["AB+", "AB Positive"],
    ["AB-", "AB Negative"],
    ["O+", "O Positive"],
    ["O-", "O Negative"],
  ];

  for (let i = 0; i < groups.length; i++) {
    const [shortBg, fullBg] = groups[i];
    const res = await registerDonorPost(new Request("http://localhost/api/donor/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        firstName: "Blood",
        lastName: `Group${i}`,
        phone: `+9197100${i}${String(baseTs).slice(-4)}`,
        email: `bg.${i}.${baseTs}@example.test`,
        password: "Password123!",
        bloodType: shortBg,
        city: "Hyderabad",
        hasConditions: "no",
        donationHistoryType: "FIRST_TIME",
      }),
    }));
    assert.equal(res.status, 200, `Expected 200 for ${shortBg}`);
    const body = await res.json();
    const doc = await db.collection("donors").findOne({ donorId: body.donorId });
    assert.equal(doc.bloodType, shortBg);
    assert.equal(doc.bloodGroup, shortBg);
    assert.equal(doc.blood_group, fullBg);
  }
});

test("B. Explicit donation history: FIRST_TIME passes without lastDonated, PREVIOUS_DONOR enforces interval, missing/inconsistent goes to REVIEW", async () => {
  const oldDate = new Date(Date.now() - (DEFAULT_MIN_DONATION_INTERVAL_DAYS + 30) * 86400000).toISOString().split("T")[0];
  const recentDate = new Date(Date.now() - 20 * 86400000).toISOString().split("T")[0];
  const futureDate = new Date(Date.now() + 10 * 86400000).toISOString().split("T")[0];

  const engine = createEngine([
    { donorId: "D-FIRST", firstName: "First", lastName: "Time", bloodType: "O+", city: "Hyderabad", phone: "+919001", hasConditions: "no", donationHistoryType: "FIRST_TIME", lastDonated: null, consentNotify: true },
    { donorId: "D-PREV-OK", firstName: "Prev", lastName: "Ok", bloodType: "O+", city: "Hyderabad", phone: "+919002", hasConditions: "no", donationHistoryType: "PREVIOUS_DONOR", lastDonated: oldDate, consentNotify: true },
    { donorId: "D-PREV-RECENT", firstName: "Prev", lastName: "Recent", bloodType: "O+", city: "Hyderabad", phone: "+919003", hasConditions: "no", donationHistoryType: "PREVIOUS_DONOR", lastDonated: recentDate, consentNotify: true },
    { donorId: "D-MISSING-HIST", firstName: "Missing", lastName: "Hist", bloodType: "O+", city: "Hyderabad", phone: "+919004", hasConditions: "no", lastDonated: null, consentNotify: true },
    { donorId: "D-INCONSISTENT", firstName: "Inconsistent", lastName: "Hist", bloodType: "O+", city: "Hyderabad", phone: "+919005", hasConditions: "no", donationHistoryType: "FIRST_TIME", lastDonated: oldDate, consentNotify: true },
    { donorId: "D-FUTURE", firstName: "Future", lastName: "Hist", bloodType: "O+", city: "Hyderabad", phone: "+919006", hasConditions: "no", donationHistoryType: "PREVIOUS_DONOR", lastDonated: futureDate, consentNotify: true },
  ]);

  const req = await engine.createRequest({
    patientId: "PAT-HIST-01", patientName: "Hist Patient", bloodGroup: "O+", city: "Hyderabad", hospital: "Test Hospital",
    antibodyHistoryStatus: "recorded", antibodyHistory: [],
  }, { userId: "PAT-HIST-01", role: "patient" });

  const matched = await engine.generateMatches(req.requestId, { userId: "COORD-1", role: "coordinator" });
  assert.deepEqual(matched.candidates.map(c => c.donorId).sort(), ["D-FIRST", "D-PREV-OK"]);
  assert.deepEqual(matched.reviewCandidates.map(c => c.donorId).sort(), ["D-FUTURE", "D-INCONSISTENT", "D-MISSING-HIST"]);
});

test("C. Antibody & antigen handling: confirmed conflict EXCLUDE, missing/unknown donor antigens REVIEW, verified negative PASS", async () => {
  const oldDate = "2024-01-01";
  const engine = createEngine([
    { donorId: "D-AG-PASS", firstName: "Ag", lastName: "Pass", bloodType: "O+", city: "Hyderabad", phone: "+919101", hasConditions: "no", donationHistoryType: "PREVIOUS_DONOR", lastDonated: oldDate, extendedAntigens: ["K-", "E-"], consentNotify: true },
    { donorId: "D-AG-CONFLICT", firstName: "Ag", lastName: "Conflict", bloodType: "O+", city: "Hyderabad", phone: "+919102", hasConditions: "no", donationHistoryType: "PREVIOUS_DONOR", lastDonated: oldDate, extendedAntigens: ["K+", "E-"], consentNotify: true },
    { donorId: "D-AG-UNKNOWN", firstName: "Ag", lastName: "Unknown", bloodType: "O+", city: "Hyderabad", phone: "+919103", hasConditions: "no", donationHistoryType: "PREVIOUS_DONOR", lastDonated: oldDate, extendedAntigens: null, consentNotify: true },
  ]);

  const req = await engine.createRequest({
    patientId: "PAT-AG-01", patientName: "Ag Patient", bloodGroup: "O+", city: "Hyderabad", hospital: "Test Hospital",
    antibodyHistory: ["Kell"], antibodyHistoryStatus: "recorded",
  }, { userId: "PAT-AG-01", role: "patient" });

  const matched = await engine.generateMatches(req.requestId, { userId: "COORD-1", role: "coordinator" });
  assert.deepEqual(matched.candidates.map(c => c.donorId), ["D-AG-PASS"]);
  assert.equal(matched.reviewCandidates.length, 1);
  assert.equal(matched.reviewCandidates[0].donorId, "D-AG-UNKNOWN");
  assert.ok(matched.reviewCandidates[0].reviewReasons.includes("UNKNOWN_DONOR_ANTIGENS"));
});

test("D. Demo matching isolation: demo requests see only scoped demo donors, production requests never see demo donors", async () => {
  const oldDate = "2024-01-01";
  const donors = [
    { donorId: "D-PROD-1", firstName: "Prod", lastName: "Donor", bloodType: "B+", city: "Hyderabad", phone: "+919201", hasConditions: "no", donationHistoryType: "FIRST_TIME", consentNotify: true, isDemo: false },
    { donorId: "D-DEMO-ORG1", firstName: "Demo", lastName: "Org1", bloodType: "B+", city: "Hyderabad", phone: "+919202", hasConditions: "no", donationHistoryType: "FIRST_TIME", consentNotify: true, isDemo: true, organizationId: "ORG-DEMO-LOCAL", siteId: "SITE-DEMO-01" },
    { donorId: "D-DEMO-OTHER", firstName: "Demo", lastName: "Other", bloodType: "B+", city: "Hyderabad", phone: "+919203", hasConditions: "no", donationHistoryType: "FIRST_TIME", consentNotify: true, isDemo: true, organizationId: "ORG-OTHER", siteId: "SITE-OTHER" },
  ];

  const engine = createEngine(donors);
  const prodReq = await engine.createRequest({
    patientId: "PAT-PROD-1", patientName: "Prod Pat", bloodGroup: "B+", city: "Hyderabad", hospital: "Prod Hospital",
    antibodyHistoryStatus: "recorded", antibodyHistory: [],
  }, { userId: "PAT-PROD-1", role: "patient", isDemo: false });
  const prodMatched = await engine.generateMatches(prodReq.requestId, { userId: "COORD-PROD", role: "coordinator", isDemo: false });
  assert.deepEqual(prodMatched.candidates.map(c => c.donorId), ["D-PROD-1"]);

  const demoReq = await engine.createRequest({
    patientId: "PAT-DEMO-1", patientName: "Demo Pat", bloodGroup: "B+", city: "Hyderabad", hospital: "Demo Hospital",
    antibodyHistoryStatus: "recorded", antibodyHistory: [],
  }, { userId: "PAT-DEMO-1", role: "patient", isDemo: true, organizationId: "ORG-DEMO-LOCAL", siteId: "SITE-DEMO-01" });
  const demoMatched = await engine.generateMatches(demoReq.requestId, {
    userId: "COORD-DEMO", role: "coordinator", isDemo: true, organizationId: "ORG-DEMO-LOCAL", siteId: "SITE-DEMO-01",
  });
  assert.deepEqual(demoMatched.candidates.map(c => c.donorId), ["D-DEMO-ORG1"]);
});

test("E. Operational distance ranking P = 100 * (1 - d/R) clamped 0..100 with deterministic tie-breaking and zero ML influence", async () => {
  process.env.FASTAPI_BACKEND_URL = "https://synthetic-ml.example.test";
  process.env.RAKSHAI_ML_API_KEY = "synthetic-key";
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body || "{}"));
    const active = body.cycle_of_donations === 1 ? 0.1 : 0.99;
    return Response.json({
      is_inactive: active < 0.5 ? 1 : 0,
      status_label: active < 0.5 ? "Inactive" : "Active",
      probabilities: { active, inactive: Number((1 - active).toFixed(4)) },
      model_version: "1.0.0",
    });
  };

  const donors = [
    {
      donorId: "D-TIE-B", firstName: "Tie", lastName: "B", bloodType: "O+", city: "Hyderabad", phone: "+919301",
      hasConditions: "no", donationHistoryType: "FIRST_TIME", consentNotify: true,
      cycle_of_donations: 1, frequencyInDays: 60, registrationDate: "2025-01-01", role: "donor", gender: "Male", donorType: "regular", eligibilityStatus: "eligible",
    },
    {
      donorId: "D-TIE-A", firstName: "Tie", lastName: "A", bloodType: "O+", city: "Hyderabad", phone: "+919302",
      hasConditions: "no", donationHistoryType: "FIRST_TIME", consentNotify: true,
      cycle_of_donations: 2, frequencyInDays: 60, registrationDate: "2025-01-01", role: "donor", gender: "Male", donorType: "regular", eligibilityStatus: "eligible",
    },
    {
      donorId: "D-SECUNDERABAD", firstName: "Sec", lastName: "Donor", bloodType: "O+", city: "Secunderabad", phone: "+919303",
      hasConditions: "no", donationHistoryType: "FIRST_TIME", consentNotify: true,
      cycle_of_donations: 2, frequencyInDays: 60, registrationDate: "2025-01-01", role: "donor", gender: "Male", donorType: "regular", eligibilityStatus: "eligible",
    },
  ];

  const engine = createEngine(donors);
  const req = await engine.createRequest({
    patientId: "PAT-RANK-01", patientName: "Rank Patient", bloodGroup: "O+", city: "Hyderabad", hospital: "Test Hospital",
    antibodyHistoryStatus: "recorded", antibodyHistory: [],
  }, { userId: "PAT-RANK-01", role: "patient" });

  const matched = await engine.generateMatches(req.requestId, { userId: "COORD-1", role: "coordinator" }, { maxDistanceKm: 100 });
  assert.deepEqual(matched.candidates.map(c => c.donorId), ["D-TIE-A", "D-TIE-B", "D-SECUNDERABAD"]);
  assert.equal(matched.candidates[0].compositeScore, 100);
  assert.equal(matched.candidates[1].compositeScore, 100);
  const expectedSecScore = Math.round(100 * (1 - matched.candidates[2].distanceKm / 100));
  assert.equal(matched.candidates[2].compositeScore, expectedSecScore);
  assert.equal(matched.candidates[0].mlAssistiveApplied, true);
  assert.equal(matched.candidates[1].mlAssistiveApplied, true);
  assert.equal(matched.candidates[0].mlDonorStatusScore, 99);
  assert.equal(matched.candidates[1].mlDonorStatusScore, 10);
});

test("F. Patient coordinate precedence uses valid explicit coordinates first, falls back to city lookup, and preserves donor resolution", async () => {
  const { resolveMatchCoordinates, resolvePatientMatchCoordinates } = await import("../lib/coordination/engine.ts");
  const store = new CoordinationStore();
  const apolloCoords = { lat: 17.4156, lon: 78.4126 }; // Jubilee Hills / Apollo Hyderabad
  const jubileeDonor = {
    donorId: "D-JUBILEE",
    firstName: "Jubilee",
    lastName: "Donor",
    bloodType: "O+",
    city: "Jubilee Hills, Hyderabad",
    latitude: 17.4165,
    longitude: 78.4382,
    phone: "+919000088801",
    hasConditions: "no",
    donationHistoryType: "FIRST_TIME",
    lastDonated: null,
    consentNotify: true,
    extendedAntigens: ["K-"],
  };
  store.getDonors = async () => [jubileeDonor];
  const engine = new CoordinationEngine(store);

  // 1. Hyderabad city with explicit patient coordinates uses explicit coordinates first
  const withExplicit = resolvePatientMatchCoordinates("Hyderabad", apolloCoords.lat, apolloCoords.lon);
  assert.deepEqual(withExplicit, apolloCoords);

  const evalExplicit = await engine.evaluateClinicalCandidates([jubileeDonor], {
    patientBlood: "O+",
    patientCity: "Hyderabad",
    patientLatitude: apolloCoords.lat,
    patientLongitude: apolloCoords.lon,
    antibodyHistoryStatus: "recorded",
    antibodyHistory: [],
    maxDistanceKm: 100,
  });
  // Distance from Apollo (17.4156, 78.4126) to Jubilee Hills (17.4165, 78.4382) is ~2.7 km
  // (whereas Hyderabad center 17.385, 78.4867 would be ~6.2 km)
  assert.equal(evalExplicit.eligibleEntries.length, 1);
  assert.ok(evalExplicit.eligibleEntries[0].candidate.distanceKm < 3.5);

  // 2. Hyderabad city without explicit coordinates falls back to CITY_COORDS["hyderabad"]
  const withoutExplicit = resolvePatientMatchCoordinates("Hyderabad");
  assert.deepEqual(withoutExplicit, { lat: 17.385, lon: 78.4867 });

  const evalCityFallback = await engine.evaluateClinicalCandidates([jubileeDonor], {
    patientBlood: "O+",
    patientCity: "Hyderabad",
    antibodyHistoryStatus: "recorded",
    antibodyHistory: [],
    maxDistanceKm: 100,
  });
  assert.ok(evalCityFallback.eligibleEntries[0].candidate.distanceKm > 5.0);

  // 3. Locality-qualified city with explicit coordinates uses explicit coordinates
  assert.deepEqual(
    resolvePatientMatchCoordinates("Jubilee Hills, Hyderabad", apolloCoords.lat, apolloCoords.lon),
    apolloCoords
  );

  // 4. Missing or invalid coordinates: falls back to city if known, or returns null/throws if city unknown
  assert.deepEqual(resolvePatientMatchCoordinates("Hyderabad", 0, 0), { lat: 17.385, lon: 78.4867 });
  assert.deepEqual(resolvePatientMatchCoordinates("Hyderabad", Number.NaN, 78.4), { lat: 17.385, lon: 78.4867 });
  assert.deepEqual(resolvePatientMatchCoordinates("Hyderabad", 190, 78.4), { lat: 17.385, lon: 78.4867 });
  assert.equal(resolvePatientMatchCoordinates("Unknown Locality", undefined, undefined), null);
  assert.equal(resolvePatientMatchCoordinates("Unknown Locality", 95, 78.4), null);
  await assert.rejects(
    () =>
      engine.evaluateClinicalCandidates([jubileeDonor], {
        patientBlood: "O+",
        patientCity: "Unknown Locality",
        patientLatitude: 0,
        patientLongitude: 0,
        antibodyHistoryStatus: "recorded",
        antibodyHistory: [],
      }),
    /Patient location is unavailable/
  );

  // 5. Donor coordinate resolution behavior preserved (known city in CITY_COORDS still resolves city center; locality-qualified falls back to lat/lon)
  assert.deepEqual(resolveMatchCoordinates("Hyderabad", 17.4165, 78.4382), { lat: 17.385, lon: 78.4867 });
  assert.deepEqual(resolveMatchCoordinates("Jubilee Hills, Hyderabad", 17.4165, 78.4382), { lat: 17.4165, lon: 78.4382 });
});
