import test, { afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";

// Keep this suite on the in-process test adapter even if a developer or CI
// environment exports an Atlas or local MongoDB URI.
process.env.MONGODB_URI = "mongodb://127.0.0.1:1/rakshai_patient_history_test?serverSelectionTimeoutMS=200";

const { GET: historyGet, POST: historyPost } = await import("../app/api/patient/[patientId]/history/route.ts");
const patientHistoryRoute = await import("../app/api/patient/[patientId]/history/route.ts");
const { GET: patientProfileGet } = await import("../app/api/patient/[patientId]/route.ts");
const { GET: donorTransfusionsGet } = await import("../app/api/transfusions/route.ts");
const { getDb } = await import("../lib/mongodb.ts");
const { signJWT } = await import("../lib/auth.ts");

let suffix;
let patientA;
let patientB;
let db;
const coordinatorId = "SYNTH-COORD-CLINICAL-HISTORY";

function token(userId, role) {
  return signJWT({
    userId,
    role,
    email: `${userId}@example.test`,
    ...(role === "coordinator" ? { orgId: "SYNTH-ORG-HISTORY" } : {}),
  });
}

function request(url, sessionToken, method = "GET", body) {
  return new Request(url, {
    method,
    headers: {
      ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

function context(patientId) {
  return { params: Promise.resolve({ patientId }) };
}

beforeEach(async () => {
  suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  patientA = `SYNTH-PATIENT-HISTORY-A-${suffix}`;
  patientB = `SYNTH-PATIENT-HISTORY-B-${suffix}`;
  db = await getDb();
  await db.collection("patients").insertMany([
    { patientId: patientA, organizationId: "SYNTH-ORG-HISTORY", hemoglobinHistory: [{ hb: 7.4, measurementDate: null, recordedAt: "2026-01-02T00:00:00.000Z", source: "patient_self_reported", verified: false }] },
    { patientId: patientB, organizationId: "SYNTH-ORG-HISTORY", hemoglobinHistory: [] },
  ]);
  await db.collection("transfusions").insertMany([
    { transfusionId: `SYNTH-TX-A-${suffix}`, patientId: patientA, date: "2026-01-01T00:00:00.000Z", hemoglobinBefore: 7.2, units: 1, reaction: null },
    { transfusionId: `SYNTH-TX-B-${suffix}`, patientId: patientB, date: "2026-01-03T00:00:00.000Z", hemoglobinBefore: 8.1, units: 2, reaction: false },
  ]);
});

afterEach(async () => {
  if (!db) return;
  await db.collection("patients").deleteMany({ patientId: { $in: [patientA, patientB] } });
  await db.collection("transfusions").deleteMany({
    transfusionId: { $in: [`SYNTH-TX-A-${suffix}`, `SYNTH-TX-B-${suffix}`] },
  });
  await db.collection("transfusions").deleteMany({ patientId: { $in: [patientA, patientB] } });
});

test("own history is private, session-bound, and excludes another patient's records", async () => {
  const unauthenticated = await historyGet(request("http://local/history"), context(patientA));
  assert.equal(unauthenticated.status, 401);
  assert.match(unauthenticated.headers.get("cache-control") || "", /no-store/);

  const crossPatient = await historyGet(request("http://local/history", token(patientA, "patient")), context(patientB));
  assert.equal(crossPatient.status, 403);
  assert.deepEqual(await crossPatient.json(), { success: false, error: "Forbidden" });

  const own = await historyGet(request("http://local/history", token(patientA, "patient")), context(patientA));
  assert.equal(own.status, 200);
  const body = await own.json();
  assert.deepEqual(body.records.map((record) => record.id), [`SYNTH-TX-A-${suffix}`]);
  assert.equal(body.records[0].reaction, null, "Missing reaction must not be rendered as no reaction");
  assert.equal(body.records[0].hemoglobinAfter, null);
  assert.deepEqual(body.hemoglobinHistory, [{
    id: "hemoglobin-1", category: "hemoglobin_measurement", value: 7.4, measurementDate: null,
    recordedAt: "2026-01-02T00:00:00.000Z", source: "patient_self_reported", verification: "unverified",
  }]);
  assert.equal(JSON.stringify(body).includes(`SYNTH-TX-B-${suffix}`), false);
  assert.equal(own.headers.get("cache-control"), "private, no-store, max-age=0, must-revalidate");
});

test("coordinator can read a patient's history while donor and patient roles cannot", async () => {
  const coordinator = await historyGet(request("http://local/history", token(coordinatorId, "coordinator")), context(patientB));
  assert.equal(coordinator.status, 200);
  assert.deepEqual((await coordinator.json()).records.map((record) => record.id), [`SYNTH-TX-B-${suffix}`]);
  const donor = await historyGet(request("http://local/history", token("SYNTH-DONOR-HISTORY", "donor")), context(patientA));
  assert.equal(donor.status, 403);
});

test("coordinator creates a patient-owned unverified transfusion; patients cannot write under another identity", async () => {
  const input = {
    date: "2026-02-01T10:30:00.000Z", units: 2, hemoglobinBefore: 7.1,
    hemoglobinAfter: 9.2, reaction: null, center: "Synthetic Clinic",
    patientId: patientB, verified: true,
  };
  const forbidden = await historyPost(request("http://local/history", token(patientA, "patient"), "POST", input), context(patientB));
  assert.equal(forbidden.status, 403);

  const created = await historyPost(request("http://local/history", token(coordinatorId, "coordinator"), "POST", input), context(patientB));
  assert.equal(created.status, 201);
  const responseBody = await created.json();
  assert.equal(responseBody.success, true);
  assert.equal(responseBody.record.verified, false, "Request data cannot self-assert clinical verification");
  assert.equal(responseBody.record.source, "coordinator_entered");
  const stored = await db.collection("transfusions").findOne({ transfusionId: responseBody.record.id });
  assert.equal(stored.patientId, patientB, "Server path identity is authoritative");
  assert.equal(stored.recordedBy, coordinatorId);
  assert.equal(stored.verified, false);

  const freshDatabaseHandle = await getDb();
  const recovered = await freshDatabaseHandle.collection("transfusions").findOne({ transfusionId: responseBody.record.id });
  assert.equal(recovered.patientId, patientB, "Record is visible through a fresh database handle");
});

test("empty history and omitted clinical fields remain empty or unavailable", async () => {
  const empty = await historyGet(request("http://local/history", token(patientB, "patient")), context(patientB));
  const body = await empty.json();
  assert.deepEqual(body.records, [{
    id: `SYNTH-TX-B-${suffix}`, category: "transfusion", date: "2026-01-03T00:00:00.000Z",
    units: 2, hemoglobinBefore: 8.1, hemoglobinAfter: null, donorId: null, reaction: false,
    center: null, outcome: null, recordedAt: null, recordedBy: null, source: "legacy_source_unknown", verified: false,
  }]);
  await db.collection("transfusions").deleteMany({ patientId: patientB });
  const noRecords = await historyGet(request("http://local/history", token(patientB, "patient")), context(patientB));
  assert.deepEqual((await noRecords.json()).records, []);
  assert.deepEqual((await (await historyGet(request("http://local/history", token(patientB, "patient")), context(patientB))).json()).hemoglobinHistory, []);
});

test("invalid dates and clinical values are rejected without inserting records", async () => {
  const beforeCount = await db.collection("transfusions").countDocuments({ patientId: patientA });
  const badDate = await historyPost(request("http://local/history", token(coordinatorId, "coordinator"), "POST", { date: "not-a-date" }), context(patientA));
  assert.equal(badDate.status, 400);
  const badValue = await historyPost(request("http://local/history", token(coordinatorId, "coordinator"), "POST", { date: "2026-02-01", hemoglobinBefore: "7.1" }), context(patientA));
  assert.equal(badValue.status, 400);
  assert.equal(await db.collection("transfusions").countDocuments({ patientId: patientA }), beforeCount);
});

test("database read and write failures return generic errors without false success", async () => {
  const collection = db.collection("transfusions");
  const originalFind = collection.find;
  const originalInsert = collection.insertOne;
  try {
    collection.find = () => { throw new Error("synthetic read failure detail"); };
    const readFailure = await historyGet(request("http://local/history", token(patientA, "patient")), context(patientA));
    assert.equal(readFailure.status, 500);
    assert.deepEqual(await readFailure.json(), { success: false, error: "Patient history is temporarily unavailable" });

    collection.insertOne = async () => { throw new Error("synthetic write failure detail"); };
    const writeFailure = await historyPost(request("http://local/history", token(coordinatorId, "coordinator"), "POST", { date: "2026-02-01" }), context(patientA));
    assert.equal(writeFailure.status, 500);
    assert.deepEqual(await writeFailure.json(), { success: false, error: "Patient history could not be saved" });
  } finally {
    collection.find = originalFind;
    collection.insertOne = originalInsert;
  }
});

test("patient profile route is authenticated, ownership-bound, and private", async () => {
  assert.equal((await patientProfileGet(request("http://local/profile"), context(patientA))).status, 401);
  const tampered = await patientProfileGet(request("http://local/profile", token(patientA, "patient")), context(patientB));
  assert.equal(tampered.status, 403);
  const own = await patientProfileGet(request("http://local/profile", token(patientA, "patient")), context(patientA));
  assert.equal(own.status, 200);
  assert.match(own.headers.get("cache-control") || "", /no-store/);
});

test("legacy donor transfusion endpoint requires identity and never returns patient clinical fields or seeds samples", async () => {
  assert.equal((await donorTransfusionsGet(request("http://local/api/transfusions?donorId=anything"))).status, 401);
  const tampered = await donorTransfusionsGet(request(`http://local/api/transfusions?donorId=${patientB}`, token("SYNTH-DONOR-HISTORY", "donor")));
  assert.equal(tampered.status, 403);
  const donorId = `SYNTH-DONOR-HISTORY-${suffix}`;
  await db.collection("transfusions").insertOne({
    transfusionId: `SYNTH-DONOR-TX-${suffix}`, donorId, patientId: patientA,
    date: "2026-01-04", units: 1, hemoglobinBefore: 7.0, hemoglobinAfter: 9.0,
    reaction: true, outcome: "completed", hospitalName: "Synthetic Clinic",
  });
  const owned = await donorTransfusionsGet(request(`http://local/api/transfusions?donorId=${donorId}`, token(donorId, "donor")));
  assert.equal(owned.status, 200);
  const donorBody = await owned.json();
  assert.equal(donorBody.records.length, 1);
  assert.equal(donorBody.records[0].transfusionId, `SYNTH-DONOR-TX-${suffix}`);
  for (const field of ["patientId", "hemoglobinBefore", "hemoglobinAfter", "reaction"]) {
    assert.equal(Object.hasOwn(donorBody.records[0], field), false, `donor projection must omit ${field}`);
  }
  const source = await (await import("node:fs/promises")).readFile(new URL("../app/api/transfusions/route.ts", import.meta.url), "utf8");
  assert.equal(source.includes("TX-001"), false);
  assert.equal(source.includes("hemoglobinBefore"), false);
});

test("dashboard contains no fabricated passport, antibody, reaction, or sample Hb values", async () => {
  const source = await (await import("node:fs/promises")).readFile(new URL("../app/dashboard/patient/page.tsx", import.meta.url), "utf8");
  for (const forbidden of ["TXP-489A-09", "Anti-Kell (K), Anti-E", "Febrile Non-Hemolytic", "[\"C+\", \"c+\", \"E-\"", "6.8", "10.4"]) {
    assert.equal(source.includes(forbidden), false, `dashboard must not contain sample clinical value ${forbidden}`);
  }
  assert.match(source, /No persisted transfusion records are available/);
  assert.match(source, /History is unavailable/);
});

test("patient signup Hb input is stored as self-reported without inventing a measurement date", async () => {
  const source = await (await import("node:fs/promises")).readFile(new URL("../app/api/blood/request/route.ts", import.meta.url), "utf8");
  assert.match(source, /measurementDate: null, hb: Number\(lastHb\), recordedAt: new Date\(\)\.toISOString\(\), source: "patient_self_reported", verified: false/);
  assert.doesNotMatch(source, /hemoglobinHistory:.*date: new Date\(\)\.toISOString\(\)\.split/);
});

test("patient search starts with unknown clinical values instead of fabricated defaults", async () => {
  const source = await (await import("node:fs/promises")).readFile(new URL("../app/patient/search/page.tsx", import.meta.url), "utf8");
  assert.match(source, /transfusion_count:\s*null as number \| null/);
  assert.match(source, /diagnosis:\s*""/);
  assert.match(source, /Self-reported diagnosis \(optional\)/);
  assert.match(source, /Prior transfusions \(optional; self-reported\)/);
});

test("history API exposes no update or delete handlers that could bypass record ownership", () => {
  assert.equal(patientHistoryRoute.PUT, undefined);
  assert.equal(patientHistoryRoute.PATCH, undefined);
  assert.equal(patientHistoryRoute.DELETE, undefined);
});
