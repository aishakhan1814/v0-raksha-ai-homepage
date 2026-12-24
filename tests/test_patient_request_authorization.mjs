import test from "node:test";
import { afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { POST as bloodRequestPost, GET as bloodRequestGet } from "../app/api/blood/request/route.ts";
import { POST as emergencyPost } from "../app/api/request-donor/route.ts";
import { CoordinationEngine, getCoordinationEngine, setCoordinationEngineForTesting } from "../lib/coordination/engine.ts";
import { CoordinationStore } from "../lib/coordination/store.ts";
import { signJWT, verifyJWT, verifyPassword, JWT_SECRET } from "../lib/auth.ts";
import { POST as signinPost } from "../app/api/auth/signin/route.ts";
import { getDb } from "../lib/mongodb.ts";

let testDataDir;
beforeEach(() => {
  testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rakshai-patient-auth-tests-"));
  setCoordinationEngineForTesting(new CoordinationEngine(new CoordinationStore({ dataDir: testDataDir })));
});
afterEach(() => {
  setCoordinationEngineForTesting(null);
  if (testDataDir) fs.rmSync(testDataDir, { recursive: true, force: true });
  testDataDir = undefined;
});

const patientPayload = (overrides = {}) => ({
  firstName: "Synthetic",
  lastName: "Patient",
  phone: "+919000000001",
  email: "synthetic.patient@example.test",
  password: "SyntheticPass2026!",
  dob: "2001-01-01",
  address: "Synthetic Road, Hyderabad",
  bloodGroup: "O+",
  hospital: "Synthetic Hospital",
  diagnosis: "Synthetic test diagnosis",
  ...overrides,
});

async function request(url, method, payload, token) {
  return new Request(url, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(payload ? { body: JSON.stringify(payload) } : {}),
  });
}

test("patient signup creates a hashed account and an authenticated session", async () => {
  const payload = patientPayload({
    phone: `+91900${Date.now().toString().slice(-7)}`,
    email: `patient-${Date.now()}@example.test`,
  });
  const missingPassword = await bloodRequestPost(await request("http://localhost/api/blood/request", "POST", { ...payload, password: undefined }));
  assert.equal(missingPassword.status, 400);
  const res = await bloodRequestPost(await request("http://localhost/api/blood/request", "POST", payload));
  assert.equal(res.status, 201);
  const data = await res.json();
  assert.equal(data.user.role, "patient");
  assert.equal(data.user.userId, data.patientId);
  const setCookie = res.headers.get("set-cookie");
  assert.match(setCookie || "", /HttpOnly/);
  assert.ok(setCookie?.startsWith("raksha_token="));
  const token = setCookie?.match(/^raksha_token=([^;]+)/)?.[1];
  assert.equal(verifyJWT(token || "").userId, data.patientId);

  const db = await getDb();
  const stored = await db.collection("patients").findOne({ patientId: data.patientId });
  assert.ok(stored.passwordHash);
  assert.equal(stored.password, undefined);
  assert.equal(await verifyPassword(payload.password, stored.passwordHash), true);

  const duplicate = await bloodRequestPost(await request("http://localhost/api/blood/request", "POST", payload));
  assert.equal(duplicate.status, 409);
  const badLogin = await signinPost(await request("http://localhost/api/auth/signin", "POST", {
    email: payload.email,
    password: "WrongSyntheticPassword!",
    accountType: "patient",
  }));
  assert.equal(badLogin.status, 401);
  const login = await signinPost(await request("http://localhost/api/auth/signin", "POST", {
    email: payload.email,
    password: payload.password,
    accountType: "patient",
  }));
  assert.equal(login.status, 200);
  assert.equal((await login.json()).userId, data.patientId);
});

test("failed initial request leaves a resumable pending signup and retry persists exactly one request", async () => {
  const payload = patientPayload({
    phone: `+91902${Date.now().toString().slice(-7)}`,
    email: `retry-${Date.now()}@example.test`,
  });
  const engine = getCoordinationEngine();
  const store = engine.getStore();
  const saveRequest = store.saveRequest.bind(store);
  let failFirstRequestWrite = true;
  store.saveRequest = async (record) => {
    if (failFirstRequestWrite) {
      failFirstRequestWrite = false;
      throw new Error("synthetic request persistence failure");
    }
    return saveRequest(record);
  };

  const failed = await bloodRequestPost(await request("http://localhost/api/blood/request", "POST", payload));
  assert.equal(failed.status, 503);
  assert.equal((await failed.json()).success, false);

  const db = await getDb();
  const pendingPatients = await db.collection("patients").find({ email: payload.email }).toArray();
  assert.equal(pendingPatients.length, 1);
  assert.equal(pendingPatients[0].signupStatus, "request_pending");
  assert.equal(await store.getRequest(pendingPatients[0].initialRequestId), null);

  const retried = await bloodRequestPost(await request("http://localhost/api/blood/request", "POST", payload));
  assert.equal(retried.status, 201);
  const result = await retried.json();
  assert.equal(result.patientId, pendingPatients[0].patientId);
  assert.equal(result.request.requestId, pendingPatients[0].initialRequestId);
  assert.equal((await db.collection("patients").find({ email: payload.email }).toArray()).length, 1);
  assert.equal((await store.listRequests()).filter((item) => item.requestId === result.requestId).length, 1);
  const completedPatient = await db.collection("patients").findOne({ patientId: result.patientId });
  assert.equal(completedPatient.signupStatus, "complete");

  const duplicate = await bloodRequestPost(await request("http://localhost/api/blood/request", "POST", payload));
  assert.equal(duplicate.status, 409);
});

test("blood request routes require authentication for reads and bind patient identity", async () => {
  const db = await getDb();
  const patientId = `PAT-AUTH-${Date.now()}`;
  await db.collection("patients").insertOne({
    patientId,
    firstName: "Synthetic",
    lastName: "Owner",
    email: `owner-${Date.now()}@example.test`,
    phone: `+91901${Date.now().toString().slice(-7)}`,
    bloodGroup: "B+",
    city: "Hyderabad",
    hospital: "Owner Hospital",
    diagnosis: "Synthetic diagnosis",
    antibodyHistory: [],
  });
  const patientToken = await signJWT({ userId: patientId, role: "patient" }, JWT_SECRET);
  const otherPatientToken = await signJWT({ userId: `${patientId}-OTHER`, role: "patient" }, JWT_SECRET);
  const donorToken = await signJWT({ userId: "DONOR-TEST", role: "donor" }, JWT_SECRET);
  const coordToken = await signJWT({ userId: "COORD-TEST", role: "coordinator" }, JWT_SECRET);

  assert.equal((await bloodRequestGet(new Request("http://localhost/api/blood/request"))).status, 401);
  assert.equal((await bloodRequestGet(await request("http://localhost/api/blood/request", "GET", null, donorToken))).status, 403);
  assert.equal((await bloodRequestGet(await request(`http://localhost/api/blood/request?patientId=${patientId}`, "GET", null, otherPatientToken))).status, 403);

  const createSpoofed = await bloodRequestPost(await request("http://localhost/api/blood/request", "POST", patientPayload({ patientId, phone: "+919999999999" }), donorToken));
  assert.equal(createSpoofed.status, 403);
  const coordinatorAttempt = await bloodRequestPost(await request("http://localhost/api/blood/request", "POST", patientPayload({ patientId }), coordToken));
  assert.equal(coordinatorAttempt.status, 403);
  const spoofed = await bloodRequestPost(await request("http://localhost/api/blood/request", "POST", patientPayload({ patientId: `${patientId}-OTHER` }), patientToken));
  assert.equal(spoofed.status, 403);

  const valid = await bloodRequestPost(await request("http://localhost/api/blood/request", "POST", patientPayload({ patientId, bloodGroup: "O+", hospital: "Forged Hospital" }), patientToken));
  assert.equal(valid.status, 201);
  const created = await valid.json();
  assert.equal(created.patientId, patientId);
  assert.equal(created.request.input.patientName, "Synthetic Owner");
  assert.equal(created.request.input.bloodGroup, "B+");
  assert.equal(created.request.input.hospital, "Owner Hospital");

  const ownList = await bloodRequestGet(await request(`http://localhost/api/blood/request?patientId=${patientId}`, "GET", null, patientToken));
  assert.equal(ownList.status, 200);
  const ownData = await ownList.json();
  assert.ok(ownData.requests.every((item) => item.input.patientId === patientId));
  const coordList = await bloodRequestGet(await request("http://localhost/api/blood/request", "GET", null, coordToken));
  assert.equal(coordList.status, 200);
});

test("SOS requires a patient or coordinator session and uses the stored patient identity", async () => {
  const db = await getDb();
  const patientId = `PAT-SOS-${Date.now()}`;
  await db.collection("patients").insertOne({
    patientId,
    firstName: "Synthetic",
    lastName: "SOS",
    bloodGroup: "A+",
    city: "Hyderabad",
    hospital: "SOS Hospital",
    diagnosis: "Synthetic emergency test",
    antibodyHistory: ["Kell"],
    antibodyHistorySource: "coordinator_recorded",
  });
  const patientToken = await signJWT({ userId: patientId, role: "patient" }, JWT_SECRET);
  const otherPatientToken = await signJWT({ userId: `${patientId}-OTHER`, role: "patient" }, JWT_SECRET);
  const donorToken = await signJWT({ userId: "DONOR-SOS-TEST", role: "donor" }, JWT_SECRET);

  const before = (await getCoordinationEngine().getStore().listRequests()).length;
  assert.equal((await emergencyPost(await request("http://localhost/api/request-donor", "POST", { patientBloodGroup: "A+", patientCity: "Hyderabad" }))).status, 401);
  assert.equal((await emergencyPost(await request("http://localhost/api/request-donor", "POST", {}, donorToken))).status, 403);
  const spoofed = await emergencyPost(await request("http://localhost/api/request-donor", "POST", { patientId: `${patientId}-OTHER` }, patientToken));
  assert.equal(spoofed.status, 403);
  assert.equal((await getCoordinationEngine().getStore().listRequests()).length, before);

  const valid = await emergencyPost(await request("http://localhost/api/request-donor", "POST", { patientId }, patientToken));
  assert.equal(valid.status, 201);
  const data = await valid.json();
  assert.equal(data.patientId, patientId);
  assert.equal(data.request.input.patientName, "Synthetic SOS");
  assert.equal(data.request.input.bloodGroup, "A+");
  assert.deepEqual(data.request.input.antibodyHistory, ["Kell"]);
  assert.equal(data.notification.notifiedCount, 0);
});

test("SOS forwards demo/org/site scope, resolves supplied valid city/coords, and never remains stuck in MATCHING", async () => {
  const prevDemoMode = process.env.ENABLE_DEMO_MODE;
  process.env.ENABLE_DEMO_MODE = "true";
  try {
    const db = await getDb();
    const patientId = `PAT-DEMO-SOS-${Date.now()}`;
    await db.collection("patients").insertOne({
      patientId,
      firstName: "Demo",
      lastName: "Patient",
      bloodGroup: "B+",
      city: "Demo City",
      hospital: "Demo Centre",
      isDemo: true,
      organizationId: "ORG-DEMO-LOCAL",
      orgId: "ORG-DEMO-LOCAL",
      siteId: "SITE-DEMO-01",
      antibodyHistory: [],
      antibodyHistoryStatus: "not_recorded",
    });
    const demoPatientToken = await signJWT(
      {
        userId: patientId,
        role: "patient",
        isDemo: true,
        organizationId: "ORG-DEMO-LOCAL",
        orgId: "ORG-DEMO-LOCAL",
        siteId: "SITE-DEMO-01",
      },
      JWT_SECRET
    );

    // Without valid coords ("Demo City"), matching error must NOT leave request stuck in MATCHING
    const fallbackRes = await emergencyPost(
      await request(
        "http://localhost/api/request-donor",
        "POST",
        { patientId },
        demoPatientToken
      )
    );
    assert.equal(fallbackRes.status, 201);
    const fallbackBody = await fallbackRes.json();
    assert.equal(fallbackBody.status, "PENDING_COORDINATOR_REVIEW");
    assert.equal(fallbackBody.request.isDemo, true);
    assert.equal(fallbackBody.request.organizationId, "ORG-DEMO-LOCAL");
    assert.equal(fallbackBody.request.siteId, "SITE-DEMO-01");
    assert.equal(fallbackBody.notification.notifiedCount, 0);

    // Cross-boundary real patient token targeting demo patient must fail closed
    const realPatientToken = await signJWT({ userId: patientId, role: "patient" }, JWT_SECRET);
    const mismatchRes = await emergencyPost(
      await request("http://localhost/api/request-donor", "POST", { patientId }, realPatientToken)
    );
    assert.equal(mismatchRes.status, 403);
  } finally {
    if (prevDemoMode === undefined) delete process.env.ENABLE_DEMO_MODE;
    else process.env.ENABLE_DEMO_MODE = prevDemoMode;
  }
});

test("recovery repairs pending signup when initial request already persisted before completion update", async () => {
  const payload = patientPayload({
    phone: `+91903${Date.now().toString().slice(-7)}`,
    email: `orphan-repair-${Date.now()}@example.test`,
  });
  const db = await getDb();
  const patientsCol = db.collection("patients");
  const origUpdateOne = patientsCol.updateOne.bind(patientsCol);
  let failCompletionUpdate = true;

  patientsCol.updateOne = async (filter, update, options) => {
    if (failCompletionUpdate && update?.$set?.signupStatus === "complete") {
      failCompletionUpdate = false;
      throw new Error("synthetic completion update failure");
    }
    return origUpdateOne(filter, update, options);
  };

  try {
    const failed = await bloodRequestPost(await request("http://localhost/api/blood/request", "POST", payload));
    assert.equal(failed.status, 503);
  } finally {
    patientsCol.updateOne = origUpdateOne;
  }

  const pending = await patientsCol.findOne({ email: payload.email });
  assert.equal(pending.signupStatus, "request_pending");
  const existingReq = await getCoordinationEngine().getStore().getRequest(pending.initialRequestId);
  assert.ok(existingReq, "Initial request should already be persisted");

  // Retry must recover the existing request and complete signup without duplicates
  const retried = await bloodRequestPost(await request("http://localhost/api/blood/request", "POST", payload));
  assert.equal(retried.status, 201);
  const data = await retried.json();
  assert.equal(data.patientId, pending.patientId);
  assert.equal(data.requestId, pending.initialRequestId);
  assert.equal((await patientsCol.find({ email: payload.email }).toArray()).length, 1);
  assert.equal((await getCoordinationEngine().getStore().listRequests()).filter((r) => r.requestId === pending.initialRequestId).length, 1);
  const completed = await patientsCol.findOne({ email: payload.email });
  assert.equal(completed.signupStatus, "complete");
});

test("authenticated patient with request_pending status recovers deterministic initialRequestId", async () => {
  const payload = patientPayload({
    phone: `+91904${Date.now().toString().slice(-7)}`,
    email: `auth-recover-${Date.now()}@example.test`,
  });
  const store = getCoordinationEngine().getStore();
  const origSaveRequest = store.saveRequest.bind(store);
  let failOnce = true;
  store.saveRequest = async (record) => {
    if (failOnce) {
      failOnce = false;
      throw new Error("synthetic initial request failure");
    }
    return origSaveRequest(record);
  };

  const failed = await bloodRequestPost(await request("http://localhost/api/blood/request", "POST", payload));
  assert.equal(failed.status, 503);

  const db = await getDb();
  const pending = await db.collection("patients").findOne({ email: payload.email });
  assert.equal(pending.signupStatus, "request_pending");

  // Patient signs in despite partial failure, then submits request authenticated
  const loginRes = await signinPost(await request("http://localhost/api/auth/signin", "POST", {
    email: payload.email,
    password: payload.password,
    accountType: "patient",
  }));
  assert.equal(loginRes.status, 200);
  const loginCookie = loginRes.headers.get("set-cookie")?.match(/raksha_token=([^;]+)/)?.[1];
  assert.ok(loginCookie);

  const recovered = await bloodRequestPost(await request("http://localhost/api/blood/request", "POST", payload, loginCookie));
  assert.equal(recovered.status, 201);
  const recData = await recovered.json();
  assert.equal(recData.requestId, pending.initialRequestId);

  const completed = await db.collection("patients").findOne({ patientId: pending.patientId });
  assert.equal(completed.signupStatus, "complete");
});

test("concurrent identical signup requests allow only one reservation and return 409 for the race loser", async () => {
  const payload = patientPayload({
    phone: `+91905${Date.now().toString().slice(-7)}`,
    email: `race-${Date.now()}@example.test`,
  });

  const [r1, r2] = await Promise.all([
    bloodRequestPost(await request("http://localhost/api/blood/request", "POST", payload)),
    bloodRequestPost(await request("http://localhost/api/blood/request", "POST", payload)),
  ]);

  const statuses = [r1.status, r2.status].sort();
  assert.deepEqual(statuses, [201, 409]);

  const db = await getDb();
  const patients = await db.collection("patients").find({ email: payload.email }).toArray();
  assert.equal(patients.length, 1);
  const requests = (await getCoordinationEngine().getStore().listRequests()).filter((r) => r.input.patientId === patients[0].patientId);
  assert.equal(requests.length, 1);
});

test("duplicate key error (E11000) during patient reservation returns 409 without creating a request", async () => {
  const payload = patientPayload({
    phone: `+91906${Date.now().toString().slice(-7)}`,
    email: `dupkey-${Date.now()}@example.test`,
  });
  const db = await getDb();
  const patientsCol = db.collection("patients");
  const origUpdateOne = patientsCol.updateOne.bind(patientsCol);
  patientsCol.updateOne = async (filter, update, options) => {
    if (options?.upsert) {
      const err = new Error("E11000 duplicate key error collection: raksha.patients index: email_1");
      err.code = 11000;
      throw err;
    }
    return origUpdateOne(filter, update, options);
  };

  try {
    const res = await bloodRequestPost(await request("http://localhost/api/blood/request", "POST", payload));
    assert.equal(res.status, 409);
    const body = await res.json();
    assert.equal(body.success, false);
  } finally {
    patientsCol.updateOne = origUpdateOne;
  }

  assert.equal((await patientsCol.find({ email: payload.email }).toArray()).length, 0);
});

test("verification email dispatch failure after signup completion still returns 201 and prevents duplicate lockout", async () => {
  const payload = patientPayload({
    phone: `+91907${Date.now().toString().slice(-7)}`,
    email: `verif-fail-${Date.now()}@example.test`,
  });
  const db = await getDb();
  const verifCol = db.collection("email_verifications");
  const origInsertOne = verifCol.insertOne.bind(verifCol);
  const origUpdateOne = verifCol.updateOne.bind(verifCol);
  verifCol.insertOne = async () => { throw new Error("synthetic verification store outage"); };
  verifCol.updateOne = async () => { throw new Error("synthetic verification store outage"); };

  let res;
  try {
    res = await bloodRequestPost(await request("http://localhost/api/blood/request", "POST", payload));
  } finally {
    verifCol.insertOne = origInsertOne;
    verifCol.updateOne = origUpdateOne;
  }

  assert.equal(res.status, 201);
  assert.ok(res.headers.get("set-cookie")?.includes("raksha_token="));
  const data = await res.json();
  assert.equal(data.success, true);
  assert.equal(data.emailVerification?.deliveryDeferred, true);
  const patient = await db.collection("patients").findOne({ email: payload.email });
  assert.equal(patient.signupStatus, "complete");

  const dup = await bloodRequestPost(await request("http://localhost/api/blood/request", "POST", payload));
  assert.equal(dup.status, 409);
});

test("concurrent retry of request_pending signup creates at most one initial request and returns 409 for loser", async () => {
  const payload = patientPayload({
    phone: `+91908${Date.now().toString().slice(-7)}`,
    email: `concurrent-retry-${Date.now()}@example.test`,
  });
  const store = getCoordinationEngine().getStore();
  const origSaveRequest = store.saveRequest.bind(store);
  let failFirst = true;
  store.saveRequest = async (record) => {
    if (failFirst) {
      failFirst = false;
      throw new Error("synthetic transient request outage");
    }
    return origSaveRequest(record);
  };

  try {
    const failed = await bloodRequestPost(await request("http://localhost/api/blood/request", "POST", payload));
    assert.equal(failed.status, 503);
  } finally {
    store.saveRequest = origSaveRequest;
  }

  const db = await getDb();
  const pending = await db.collection("patients").findOne({ email: payload.email });
  assert.equal(pending.signupStatus, "request_pending");

  const [r1, r2] = await Promise.all([
    bloodRequestPost(await request("http://localhost/api/blood/request", "POST", payload)),
    bloodRequestPost(await request("http://localhost/api/blood/request", "POST", payload)),
  ]);

  assert.deepEqual([r1.status, r2.status].sort(), [201, 409]);
  const completed = await db.collection("patients").findOne({ email: payload.email });
  assert.equal(completed.signupStatus, "complete");
  const createdRequests = (await store.listRequests()).filter((r) => r.requestId === pending.initialRequestId);
  assert.equal(createdRequests.length, 1);
});
