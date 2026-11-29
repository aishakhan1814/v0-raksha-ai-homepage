import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { getDb } from "../lib/mongodb.ts";
import { signJWT } from "../lib/auth.ts";
import { POST as predictDonor } from "../app/api/ml/predict-donor/route.ts";

const id = `SYNTH-DONOR-ML-${Date.now()}-${Math.random().toString(16).slice(2)}`;
const apiKey = "synthetic-ml-integration-test-key";
const originalFetch = globalThis.fetch;
const originalUrl = process.env.FASTAPI_BACKEND_URL;
const originalKey = process.env.RAKSHAI_ML_API_KEY;
const coordinatorToken = signJWT({ userId: `SYNTH-COORD-${id}`, email: "coord@example.test", role: "coordinator" });

before(async () => {
  const db = await getDb();
  await db.collection("donors").insertOne({
    donorId: id,
    cycle_of_donations: 2,
    frequency_in_days: 90,
    createdAt: "2025-01-01T00:00:00.000Z",
    role: "Regular Donor",
    blood_group: "O+",
    gender: "Male",
    donor_type: "Regular Donor",
    eligibility_status: "eligible",
    has_conditions: false,
  });
});

after(() => {
  globalThis.fetch = originalFetch;
  if (originalUrl === undefined) delete process.env.FASTAPI_BACKEND_URL;
  else process.env.FASTAPI_BACKEND_URL = originalUrl;
  if (originalKey === undefined) delete process.env.RAKSHAI_ML_API_KEY;
  else process.env.RAKSHAI_ML_API_KEY = originalKey;
});

function request() {
  return new Request("http://localhost/api/ml/predict-donor", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${coordinatorToken}` },
    body: JSON.stringify({ donorId: id, features: { fabricated: "ignored" } }),
  });
}

test("remote ML route fails honestly when server URL is missing or malformed", async () => {
  delete process.env.FASTAPI_BACKEND_URL;
  process.env.RAKSHAI_ML_API_KEY = apiKey;
  let response = await predictDonor(request());
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, "ml_url_unconfigured");

  process.env.FASTAPI_BACKEND_URL = "https://user:secret@example.test";
  response = await predictDonor(request());
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.code, "ml_url_invalid");
  assert.equal(JSON.stringify(body).includes("secret"), false);
});

test("remote ML route sends only persisted features with a server-side API key", async () => {
  process.env.FASTAPI_BACKEND_URL = "https://synthetic-model.example.test/";
  process.env.RAKSHAI_ML_API_KEY = apiKey;
  let observedUrl;
  let observedBody;
  let observedKey;
  globalThis.fetch = async (url, init) => {
    observedUrl = String(url);
    observedBody = JSON.parse(init.body);
    observedKey = new Headers(init.headers).get("X-API-Key");
    return Response.json({
      is_inactive: 0,
      status_label: "Active",
      probabilities: { active: 0.76, inactive: 0.24 },
      model_version: "synthetic-test-version",
    });
  };

  const response = await predictDonor(request());
  assert.equal(response.status, 200);
  assert.equal(observedUrl, "https://synthetic-model.example.test/predict/donor-status");
  assert.equal(observedKey, apiKey);
  assert.deepEqual(Object.keys(observedBody), [
    "cycle_of_donations",
    "frequency_in_days",
    "registration_days",
    "role",
    "blood_group",
    "gender",
    "donor_type",
    "eligibility_status",
  ]);
  assert.equal("fabricated" in observedBody, false);
  const body = await response.json();
  assert.equal(body.prediction.status_label, "Active");
  assert.equal(body.prediction.model_version, "synthetic-test-version");
  assert.match(body.disclaimer, /not a prospective forecast/i);
  assert.equal(JSON.stringify(body).includes(apiKey), false);
});

test("remote ML route rejects malformed successful responses and reports upstream outage", async () => {
  process.env.FASTAPI_BACKEND_URL = "https://synthetic-model.example.test";
  process.env.RAKSHAI_ML_API_KEY = apiKey;

  globalThis.fetch = async () => Response.json({ status_label: "Active", probabilities: {} });
  let response = await predictDonor(request());
  assert.equal(response.status, 502);
  assert.equal((await response.json()).code, "ml_response_invalid");

  globalThis.fetch = async () => Response.json({ detail: "temporarily unavailable" }, { status: 503 });
  response = await predictDonor(request());
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, "ml_service_unavailable");
});
