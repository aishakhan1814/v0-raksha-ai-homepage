import test, { before } from "node:test";
import assert from "node:assert/strict";

// This route test seeds and updates synthetic records. Pin the DB adapter to an
// unreachable test-only URI before importing modules that initialize MongoDB.
process.env.MONGODB_URI = "mongodb://127.0.0.1:1/rakshai_authorization_test?serverSelectionTimeoutMS=200";

const { GET: historyGet } = await import("../app/api/patient/[patientId]/history/route.ts");
const { GET: appointmentsGet } = await import("../app/api/appointments/route.ts");
const { PUT: confirmPut } = await import("../app/api/appointments/[appointmentId]/confirm/route.ts");
const { POST: predictDonorPost } = await import("../app/api/ml/predict-donor/route.ts");
const { getDb } = await import("../lib/mongodb.ts");
const { signJWT } = await import("../lib/auth.ts");

const ids = {
  patientA: "SYNTH-PATIENT-A-AUTH",
  patientB: "SYNTH-PATIENT-B-AUTH",
  donorA: "SYNTH-DONOR-A-AUTH",
  donorB: "SYNTH-DONOR-B-AUTH",
};

function request(url, token, method = "GET") {
  return new Request(url, { method, headers: token ? { Authorization: `Bearer ${token}` } : {} });
}
function token(userId, role) {
  return signJWT({
    userId,
    role,
    email: `${userId}@example.test`,
    ...(role === "coordinator" ? { orgId: "SYNTH-ORG-AUTH" } : {}),
  });
}

before(async () => {
  const { db } = await (await import("../lib/mongodb.ts")).connectToDatabase();
  await db.collection("patients").deleteMany({ patientId: { $in: Object.values(ids).filter((id) => id.includes("PATIENT")) } });
  await db.collection("transfusions").deleteMany({ patientId: { $in: Object.values(ids).filter((id) => id.includes("PATIENT")) } });
  await db.collection("appointments").deleteMany({ appointmentId: { $in: ["SYNTH-APPT-AUTH-A", "SYNTH-APPT-AUTH-B"] } });
  await db.collection("patients").insertMany([
    { patientId: ids.patientA, firstName: "Synthetic A", email: `${ids.patientA}@example.test` },
    { patientId: ids.patientB, firstName: "Synthetic B", email: `${ids.patientB}@example.test` },
  ]);
  await db.collection("transfusions").insertMany([
    { transfusionId: "SYNTH-HISTORY-A", patientId: ids.patientA, date: "2025-01-01" },
    { transfusionId: "SYNTH-HISTORY-B", patientId: ids.patientB, date: "2025-01-02" },
  ]);
  await db.collection("appointments").insertMany([
    { appointmentId: "SYNTH-APPT-AUTH-A", donorId: ids.donorA, patientId: ids.patientA, organizationId: "SYNTH-ORG-AUTH", status: "pending" },
    { appointmentId: "SYNTH-APPT-AUTH-B", donorId: ids.donorB, patientId: ids.patientB, organizationId: "SYNTH-ORG-AUTH", status: "pending" },
  ]);
});

test("patient history requires authentication and prevents cross-account and requestId tampering", async () => {
  assert.equal((await historyGet(request("http://local/api/patient/x/history"), { params: Promise.resolve({ patientId: ids.patientA }) })).status, 401);
  const res = await historyGet(request("http://local/api/patient/x/history", token(ids.patientA, "patient")), { params: Promise.resolve({ patientId: ids.patientB }) });
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { success: false, error: "Forbidden" });
  const allowed = await historyGet(request("http://local/api/patient/x/history", token(ids.patientA, "patient")), { params: Promise.resolve({ patientId: ids.patientA }) });
  assert.equal(allowed.status, 200);
  assert.deepEqual((await allowed.json()).records.map((item) => item.id), ["SYNTH-HISTORY-A"]);
});

test("patient and donor appointment lists are session-scoped; coordinators retain review access", async () => {
  assert.equal((await appointmentsGet(request("http://local/api/appointments"))).status, 401);
  const donorTamper = await appointmentsGet(request(`http://local/api/appointments?donorId=${ids.donorB}`, token(ids.donorA, "donor")));
  assert.equal(donorTamper.status, 403);
  const patientTamper = await appointmentsGet(request(`http://local/api/appointments?patientId=${ids.patientB}`, token(ids.patientA, "patient")));
  assert.equal(patientTamper.status, 403);
  const donorOwn = await appointmentsGet(request("http://local/api/appointments", token(ids.donorA, "donor")));
  assert.deepEqual((await donorOwn.json()).map((item) => item.appointmentId), ["SYNTH-APPT-AUTH-A"]);
  const patientOwn = await appointmentsGet(request("http://local/api/appointments", token(ids.patientB, "patient")));
  assert.deepEqual((await patientOwn.json()).map((item) => item.appointmentId), ["SYNTH-APPT-AUTH-B"]);
  const coordinator = await appointmentsGet(request("http://local/api/appointments", token("SYNTH-COORD", "coordinator")));
  assert.equal((await coordinator.json()).length, 2);
});

test("donors cannot confirm another donor's appointment; owner and coordinator may confirm", async () => {
  const tampered = await confirmPut(request("http://local/api/appointments/SYNTH-APPT-AUTH-B/confirm", token(ids.donorA, "donor"), "PUT"), { params: Promise.resolve({ appointmentId: "SYNTH-APPT-AUTH-B" }) });
  assert.equal(tampered.status, 404);
  const owner = await confirmPut(request("http://local/api/appointments/SYNTH-APPT-AUTH-A/confirm", token(ids.donorA, "donor"), "PUT"), { params: Promise.resolve({ appointmentId: "SYNTH-APPT-AUTH-A" }) });
  assert.equal(owner.status, 200);
  const coordinator = await confirmPut(request("http://local/api/appointments/SYNTH-APPT-AUTH-B/confirm", token("SYNTH-COORD", "coordinator"), "PUT"), { params: Promise.resolve({ appointmentId: "SYNTH-APPT-AUTH-B" }) });
  assert.equal(coordinator.status, 200);
  const { db } = await (await import("../lib/mongodb.ts")).connectToDatabase();
  assert.equal((await db.collection("appointments").findOne({ appointmentId: "SYNTH-APPT-AUTH-B" })).donorConfirmed, true);
});

test("missing donor measurements do not become fabricated ML prediction inputs", async () => {
  const { db } = await (await import("../lib/mongodb.ts")).connectToDatabase();
  const donorId = "SYNTH-DONOR-UNKNOWN-ML-AUTH";
  await db.collection("donors").insertOne({ donorId, bloodType: "O+", city: "Hyderabad", donationCount: null, cycle_of_donations: null, frequency_in_days: null, registrationDate: null, gender: null, hasConditions: null, donorType: null });
  const req = new Request("http://local/api/ml/predict-donor", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token("SYNTH-COORD", "coordinator")}` },
    body: JSON.stringify({ donorId }),
  });
  const response = await predictDonorPost(req);
  assert.equal(response.status, 422);
  assert.equal((await response.json()).code, "donor_features_unavailable");
});
