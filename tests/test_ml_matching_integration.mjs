import test, { afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildDonorStatusFeatures } from "../lib/ml/donor-status.ts";
import { CoordinationEngine } from "../lib/coordination/engine.ts";
import { CoordinationStore } from "../lib/coordination/store.ts";

const SYNTHETIC_KEY = "synthetic-test-key-do-not-use";
const COORDINATOR = { userId: "SYNTH-COORD-ML", role: "coordinator" };
const PATIENT = { userId: "SYNTH-PATIENT-ML", role: "patient" };
const originalFetch = globalThis.fetch;
const originalUrl = process.env.FASTAPI_BACKEND_URL;
const originalKey = process.env.RAKSHAI_ML_API_KEY;
const originalConsole = { log: console.log, info: console.info, warn: console.warn, error: console.error };
let capturedLogs = [];
let dataDir;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rakshai-ml-matching-"));
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  console.log = originalConsole.log;
  console.info = originalConsole.info;
  console.warn = originalConsole.warn;
  console.error = originalConsole.error;
  if (originalUrl === undefined) delete process.env.FASTAPI_BACKEND_URL;
  else process.env.FASTAPI_BACKEND_URL = originalUrl;
  if (originalKey === undefined) delete process.env.RAKSHAI_ML_API_KEY;
  else process.env.RAKSHAI_ML_API_KEY = originalKey;
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  dataDir = undefined;
});

function completeDonor(donorId, cycle, options = {}) {
  return {
    donorId,
    firstName: "Synthetic",
    lastName: donorId,
    bloodType: options.bloodType || "B+",
    city: "Hyderabad",
    phone: `+91900000${String(cycle).padStart(4, "0")}`,
    hasConditions: options.hasConditions ?? "no",
    lastDonated: "2025-01-01T00:00:00.000Z",
    extendedAntigens: [],
    cycle_of_donations: cycle,
    frequency_in_days: 60 + cycle,
    registrationDate: "2025-12-02T00:00:00.000Z",
    role: "donor",
    blood_group: options.bloodType || "B+",
    gender: "Female",
    donorType: "regular",
    eligibilityStatus: "eligible",
    ...options,
  };
}

function createEngine(donors) {
  const store = new CoordinationStore({ dataDir, useMongo: false });
  store.setDonors(donors);
  return new CoordinationEngine(store);
}

async function generateFor(engine, maxCandidates = 5) {
  const created = await engine.createRequest({
    patientId: "SYNTH-PATIENT-ML",
    patientName: "Synthetic Patient",
    bloodGroup: "B+",
    city: "Hyderabad",
    hospital: "Synthetic Test Hospital",
  }, PATIENT);
  return engine.generateMatches(created.requestId, COORDINATOR, { maxCandidates });
}

function prediction(active, modelVersion = "1.0.0") {
  const inactive = Number((1 - active).toFixed(4));
  return Response.json({
    is_inactive: inactive >= 0.5 ? 1 : 0,
    status_label: inactive >= 0.5 ? "Inactive" : "Active",
    probabilities: { active, inactive },
    model_version: modelVersion,
  });
}

test("feature mapping uses all eight persisted fields and refuses missing or invented values", () => {
  const now = new Date("2026-01-01T00:00:00.000Z").getTime();
  const features = buildDonorStatusFeatures({
    cycle_of_donations: 2,
    frequency_in_days: 45,
    registrationDate: "2025-12-02T00:00:00.000Z",
    role: "donor",
    bloodType: "O+",
    gender: "Female",
    donorType: "regular",
    eligibilityStatus: "eligible",
    totalCalls: null,
  }, now);
  assert.deepEqual(features, {
    cycle_of_donations: 2,
    frequency_in_days: 45,
    registration_days: 30,
    role: "donor",
    blood_group: "O Positive",
    gender: "Female",
    donor_type: "regular",
    eligibility_status: "eligible",
  });
  assert.equal(buildDonorStatusFeatures({ cycle_of_donations: 2 }, now), null);
  assert.equal(buildDonorStatusFeatures({
    cycle_of_donations: 2, frequency_in_days: 45, registrationDate: "2025-12-02",
    role: "donor", bloodType: "O+", gender: "Female", donorType: "regular",
    hasConditions: "no",
  }, now), null, "Self-reported absence of conditions does not fabricate a clinical eligibility field");
  assert.equal(buildDonorStatusFeatures({
    cycle_of_donations: 2, frequency_in_days: 45, registrationDate: "2025-12-02",
    role: "donor", bloodType: "O+", gender: "Female", donorType: "regular",
    eligibilityStatus: "not eligible",
  }, now), null);
});

test("coordinator matching applies valid ML order only after deterministic filters", async () => {
  process.env.FASTAPI_BACKEND_URL = "https://synthetic-ml.example.test";
  process.env.RAKSHAI_ML_API_KEY = SYNTHETIC_KEY;
  let current = 0;
  let maximum = 0;
  const observedBodies = [];
  const observedHeaders = [];
  capturedLogs = [];
  for (const method of Object.keys(originalConsole)) {
    console[method] = (...args) => capturedLogs.push(args.map(String).join(" "));
  }
  globalThis.fetch = async (_url, init) => {
    current += 1;
    maximum = Math.max(maximum, current);
    try {
      const body = JSON.parse(init.body);
      observedBodies.push(body);
      observedHeaders.push(new Headers(init.headers).get("X-API-Key"));
      await new Promise((resolve) => setTimeout(resolve, 5));
      return prediction(({ 1: 0.2, 2: 0.8, 3: 0.9, 4: 0.7, 5: 0.1 })[body.cycle_of_donations]);
    } finally {
      current -= 1;
    }
  };

  const donors = [1, 2, 3, 4, 5].map((cycle) => completeDonor(`SYNTH-ELIGIBLE-${cycle}`, cycle));
  donors.push(completeDonor("SYNTH-INCOMPATIBLE", 6, { bloodType: "A+" }));
  donors.push(completeDonor("SYNTH-INELIGIBLE", 7, { hasConditions: "yes" }));
  donors.push(completeDonor("SYNTH-CLINICAL-DEFERRED", 8, { eligibilityStatus: "not eligible" }));
  const matched = await generateFor(createEngine(donors), 5);

  assert.deepEqual(matched.mlPrioritization, { status: "APPLIED", modelVersion: "1.0.0" });
  assert.deepEqual(matched.candidates.map((candidate) => candidate.donorId), [
    "SYNTH-ELIGIBLE-3", "SYNTH-ELIGIBLE-2", "SYNTH-ELIGIBLE-4", "SYNTH-ELIGIBLE-1", "SYNTH-ELIGIBLE-5",
  ]);
  assert.equal(new Set(matched.candidates.map((candidate) => candidate.donorId)).size, 5);
  assert.ok(matched.candidates.every((candidate) => candidate.isAboCompatible && candidate.isAntigenCompatible));
  assert.equal(observedBodies.length, 5, "Only the already-selected compatible shortlist is sent for engagement ranking");
  assert.ok(maximum <= 4, "Remote requests are concurrency bounded");
  assert.ok(observedHeaders.every((header) => header === SYNTHETIC_KEY));
  assert.equal(capturedLogs.some((line) => line.includes(SYNTHETIC_KEY)), false, "The API key is never logged");
  assert.deepEqual(Object.keys(observedBodies[0]).sort(), [
    "blood_group", "cycle_of_donations", "donor_type", "eligibility_status", "frequency_in_days", "gender", "registration_days", "role",
  ].sort());
  assert.equal(JSON.stringify(matched).includes(SYNTHETIC_KEY), false);
  assert.equal(JSON.stringify(matched).includes("activeProbability"), false, "Per-donor scores are not exposed in the request payload");
  assert.equal(JSON.stringify(observedBodies).includes("SYNTH-ELIGIBLE"), false, "Donor identity is not sent to the model");
  assert.ok(matched.candidates.every((candidate) => candidate.isAboCompatible));
});

test("missing model features skip remote calls and preserve deterministic shortlist", async () => {
  process.env.FASTAPI_BACKEND_URL = "https://synthetic-ml.example.test";
  process.env.RAKSHAI_ML_API_KEY = SYNTHETIC_KEY;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; return prediction(0.99); };
  const matched = await generateFor(createEngine([
    completeDonor("SYNTH-Z-FIRST", 2),
    completeDonor("SYNTH-A-SECOND", 1, { role: null }),
  ]), 2);

  assert.deepEqual(matched.mlPrioritization, { status: "UNAVAILABLE", reason: "features_missing" });
  assert.deepEqual(matched.candidates.map((candidate) => candidate.donorId), ["SYNTH-Z-FIRST", "SYNTH-A-SECOND"]);
  assert.equal(calls, 0);
});

test("missing server key keeps deterministic ordering without exposing or attempting a prediction", async () => {
  process.env.FASTAPI_BACKEND_URL = "https://synthetic-ml.example.test";
  delete process.env.RAKSHAI_ML_API_KEY;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; return prediction(0.99); };
  const matched = await generateFor(createEngine([completeDonor("SYNTH-KEY-MISSING", 1)]));
  assert.deepEqual(matched.mlPrioritization, { status: "UNAVAILABLE", reason: "key_unconfigured" });
  assert.equal(calls, 0);
});

test("authentication rejection and malformed predictions retain deterministic results", async () => {
  process.env.FASTAPI_BACKEND_URL = "https://synthetic-ml.example.test";
  process.env.RAKSHAI_ML_API_KEY = SYNTHETIC_KEY;
  globalThis.fetch = async () => new Response("{}", { status: 401 });
  const unauthorized = await generateFor(createEngine([completeDonor("SYNTH-AUTH-FAIL", 1)]));
  assert.deepEqual(unauthorized.mlPrioritization, { status: "UNAVAILABLE", reason: "authentication_rejected" });

  globalThis.fetch = async () => Response.json({
    is_inactive: 0,
    status_label: "Active",
    probabilities: { active: 0.9, inactive: 0.4 },
    model_version: "1.0.0",
  });
  const malformed = await generateFor(createEngine([completeDonor("SYNTH-INVALID-RESPONSE", 1)]));
  assert.deepEqual(malformed.mlPrioritization, { status: "UNAVAILABLE", reason: "invalid_response" });

  globalThis.fetch = async () => Response.json({
    is_inactive: 0,
    status_label: "Active",
    probabilities: { active: 0.2, inactive: 0.8 },
    model_version: "1.0.0",
  });
  const inconsistent = await generateFor(createEngine([completeDonor("SYNTH-INCONSISTENT-RESPONSE", 1)]));
  assert.deepEqual(inconsistent.mlPrioritization, { status: "UNAVAILABLE", reason: "invalid_response" });
});

test("timeout and network errors are unavailable, never false predictions", async () => {
  process.env.FASTAPI_BACKEND_URL = "https://synthetic-ml.example.test";
  process.env.RAKSHAI_ML_API_KEY = SYNTHETIC_KEY;
  const timeoutError = new Error("aborted");
  timeoutError.name = "AbortError";
  globalThis.fetch = async () => { throw timeoutError; };
  const timedOut = await generateFor(createEngine([completeDonor("SYNTH-TIMEOUT", 1)]));
  assert.deepEqual(timedOut.mlPrioritization, { status: "UNAVAILABLE", reason: "timeout" });

  globalThis.fetch = async () => { throw new Error("synthetic network failure"); };
  const networkFailure = await generateFor(createEngine([completeDonor("SYNTH-NETWORK", 1)]));
  assert.deepEqual(networkFailure.mlPrioritization, { status: "UNAVAILABLE", reason: "upstream_error" });
});
