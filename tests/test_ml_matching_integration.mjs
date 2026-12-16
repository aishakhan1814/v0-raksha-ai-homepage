import test, { afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildDonorStatusFeatures, predictDonorStatus } from "../lib/ml/donor-status.ts";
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
    consentNotify: true,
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
    antibodyHistoryStatus: "recorded",
    antibodyHistory: [],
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

test("clinically incompatible donors are hard-filtered and never scored or promoted by ML", async () => {
  process.env.FASTAPI_BACKEND_URL = "https://synthetic-ml.example.test";
  process.env.RAKSHAI_ML_API_KEY = SYNTHETIC_KEY;
  const scoredPayloads = [];
  globalThis.fetch = async (_url, init) => {
    scoredPayloads.push(JSON.parse(String(init?.body || "{}")));
    return prediction(0.99);
  };

  const donors = [
    completeDonor("SYNTH-ELIGIBLE-1", 1),
    completeDonor("SYNTH-ELIGIBLE-2", 2),
    completeDonor("SYNTH-INCOMPATIBLE-ABO", 6, { bloodType: "A+" }),
    completeDonor("SYNTH-INELIGIBLE-COND", 7, { hasConditions: "yes" }),
    completeDonor("SYNTH-CLINICAL-DEFERRED", 8, { eligibilityStatus: "not eligible" }),
    completeDonor("SYNTH-ANTIGEN-CONFLICT", 9, { extendedAntigens: ["Kell"] }),
  ];

  const store = new CoordinationStore({ dataDir, useMongo: false });
  store.setDonors(donors);
  const engine = new CoordinationEngine(store);
  const created = await engine.createRequest({
    patientId: "SYNTH-PATIENT-ML",
    patientName: "Synthetic Patient",
    bloodGroup: "B+",
    city: "Hyderabad",
    hospital: "Synthetic Test Hospital",
    antibodyHistory: ["Kell"],
    antibodyHistoryStatus: "recorded",
  }, PATIENT);

  // Give eligible donors K- so only SYNTH-ANTIGEN-CONFLICT fails antigen match
  donors[0].extendedAntigens = ["K-"];
  donors[1].extendedAntigens = ["K-"];
  store.setDonors(donors);

  const matched = await engine.generateMatches(created.requestId, COORDINATOR, { maxCandidates: 5 });

  assert.deepEqual(
    matched.candidates.map((c) => c.donorId),
    ["SYNTH-ELIGIBLE-1", "SYNTH-ELIGIBLE-2"]
  );
  assert.equal(scoredPayloads.length, 2, "Only clinically compatible candidates should be sent to ML");
  assert.ok(matched.candidates.every((c) => c.isAboCompatible && c.isAntigenCompatible));
  assert.ok(matched.candidates.every((c) => c.mlAssistiveApplied === true));
});

test("ML unavailability degrades gracefully to pure deterministic clinical ranking", async () => {
  process.env.FASTAPI_BACKEND_URL = "https://synthetic-ml.example.test";
  process.env.RAKSHAI_ML_API_KEY = SYNTHETIC_KEY;
  globalThis.fetch = async () => new Response("Service Unavailable", { status: 503 });

  const donors = [
    completeDonor("SYNTH-CLOSER", 1, { lastDonated: "2024-01-01T00:00:00.000Z" }),
    completeDonor("SYNTH-FURTHER", 2, { city: "Secunderabad", lastDonated: "2025-06-01T00:00:00.000Z" }),
  ];
  const matched = await generateFor(createEngine(donors), 5);

  assert.equal(matched.candidates.length, 2);
  assert.equal(matched.candidates[0].donorId, "SYNTH-CLOSER");
  assert.equal(matched.candidates[0].mlAssistiveApplied, false);
  assert.equal(matched.candidates[0].compositeScore, matched.candidates[0].operationalPriorityScore);
});

test("when ML is available, experimental activity prediction is displayed separately without altering operational distance ranking", async () => {
  process.env.FASTAPI_BACKEND_URL = "https://synthetic-ml.example.test";
  process.env.RAKSHAI_ML_API_KEY = SYNTHETIC_KEY;

  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body || "{}"));
    if (body.cycle_of_donations === 1) return prediction(0.10);
    return prediction(0.95);
  };

  const donors = [
    completeDonor("SYNTH-CLOSER-LOW-ML", 1, { city: "Hyderabad", lastDonated: "2025-06-01T00:00:00.000Z" }),
    completeDonor("SYNTH-FURTHER-HIGH-ML", 2, { city: "Secunderabad", lastDonated: "2025-08-01T00:00:00.000Z" }),
  ];
  const matched = await generateFor(createEngine(donors), 5);

  assert.equal(matched.candidates.length, 2);
  // Closer donor (Hyderabad, 0 km -> P=100) must stay #1 even though further donor has higher ML active probability
  assert.equal(matched.candidates[0].donorId, "SYNTH-CLOSER-LOW-ML");
  assert.equal(matched.candidates[1].donorId, "SYNTH-FURTHER-HIGH-ML");
  assert.equal(matched.candidates[0].compositeScore, matched.candidates[0].operationalPriorityScore);
  assert.equal(matched.candidates[1].compositeScore, matched.candidates[1].operationalPriorityScore);
  assert.equal(matched.candidates[0].mlAssistiveApplied, true);
  assert.equal(matched.candidates[1].mlAssistiveApplied, true);
  assert.equal(matched.candidates[0].mlDonorStatusScore, 10);
  assert.equal(matched.candidates[1].mlDonorStatusScore, 95);
});

test("administrative ML predictor validates missing server key without exposing or attempting a prediction", async () => {
  process.env.FASTAPI_BACKEND_URL = "https://synthetic-ml.example.test";
  delete process.env.RAKSHAI_ML_API_KEY;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; return prediction(0.99); };
  const features = buildDonorStatusFeatures(completeDonor("SYNTH-KEY-MISSING", 1));
  assert.ok(features);
  const result = await predictDonorStatus(features);
  assert.deepEqual(result, { ok: false, reason: "key_unconfigured" });
  assert.equal(calls, 0);
});

test("administrative ML predictor handles authentication rejection and malformed predictions safely", async () => {
  process.env.FASTAPI_BACKEND_URL = "https://synthetic-ml.example.test";
  process.env.RAKSHAI_ML_API_KEY = SYNTHETIC_KEY;
  const features = buildDonorStatusFeatures(completeDonor("SYNTH-ADMIN-TEST", 1));
  assert.ok(features);

  globalThis.fetch = async () => new Response("{}", { status: 401 });
  const unauthorized = await predictDonorStatus(features);
  assert.deepEqual(unauthorized, { ok: false, reason: "authentication_rejected" });

  globalThis.fetch = async () => Response.json({
    is_inactive: 0,
    status_label: "Active",
    probabilities: { active: 0.9, inactive: 0.4 },
    model_version: "1.0.0",
  });
  const malformed = await predictDonorStatus(features);
  assert.deepEqual(malformed, { ok: false, reason: "invalid_response" });

  globalThis.fetch = async () => Response.json({
    is_inactive: 0,
    status_label: "Active",
    probabilities: { active: 0.2, inactive: 0.8 },
    model_version: "1.0.0",
  });
  const inconsistent = await predictDonorStatus(features);
  assert.deepEqual(inconsistent, { ok: false, reason: "invalid_response" });
});

test("administrative ML predictor maps timeout and network errors to unavailable reasons", async () => {
  process.env.FASTAPI_BACKEND_URL = "https://synthetic-ml.example.test";
  process.env.RAKSHAI_ML_API_KEY = SYNTHETIC_KEY;
  const features = buildDonorStatusFeatures(completeDonor("SYNTH-ADMIN-TEST", 1));
  assert.ok(features);

  const timeoutError = new Error("aborted");
  timeoutError.name = "AbortError";
  globalThis.fetch = async () => { throw timeoutError; };
  const timedOut = await predictDonorStatus(features);
  assert.deepEqual(timedOut, { ok: false, reason: "timeout" });

  globalThis.fetch = async () => { throw new Error("synthetic network failure"); };
  const networkFailure = await predictDonorStatus(features);
  assert.deepEqual(networkFailure, { ok: false, reason: "upstream_error" });
});
