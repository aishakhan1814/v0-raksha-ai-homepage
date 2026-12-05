import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { signJWT, JWT_SECRET } from "../lib/auth.ts";
import { getDb } from "../lib/mongodb.ts";
import { POST as consoleDonorsPost } from "../app/api/console/donors/route.ts";
import { POST as patientsPost } from "../app/api/patients/route.ts";
import { DELETE as patientDelete, GET as patientGet } from "../app/api/patient/[patientId]/route.ts";
import { getCoordinationEngine } from "../lib/coordination/engine.ts";

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const suffix = Date.now();

function makeToken(userId, role, extra = {}) {
  return signJWT({ userId, role, email: `${userId.toLowerCase()}@example.test`, ...extra }, JWT_SECRET);
}

function postReq(url, body, token = null) {
  return new Request(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

test("admin page removes legacy apiUrl and disables bulk outreach simulation", () => {
  const adminPage = fs.readFileSync(path.join(repoRoot, "app/admin/page.tsx"), "utf8");
  for (const forbidden of ["${apiUrl}", "bqg26gk0l4.execute-api", "Ramesh R.", "+919999999999", "Typewriting Logs", "Outreach Step Function orchestrator"]) {
    assert.equal(adminPage.includes(forbidden), false, `admin/page.tsx must not contain legacy string: ${forbidden}`);
  }
  assert.match(adminPage, /\/api\/console\/donors/);
  assert.match(adminPage, /\/api\/patients/);
  assert.match(adminPage, /Bulk Outreach Disabled \(Notifications Off\)/);
});

test("coordinator donor registration enforces auth, scope, validation, and duplicate rejection", async () => {
  const db = await getDb();
  const coordId = `COORD-DONOR-REG-${suffix}`;
  const unscopedId = `COORD-DONOR-UNSCOPED-${suffix}`;
  await db.collection("coordinators").insertOne({
    coordinatorId: coordId,
    role: "coordinator",
    organizationId: "ORG-ADMIN-A",
    siteId: "SITE-ADMIN-A1",
  });

  const coordToken = makeToken(coordId, "coordinator", { orgId: "ORG-ADMIN-A", siteId: "SITE-ADMIN-A1" });
  const unscopedToken = makeToken(unscopedId, "coordinator");
  const patientToken = makeToken(`PAT-DONOR-REG-${suffix}`, "patient");

  const validDonor = {
    firstName: "Kiran",
    lastName: "Reddy",
    phone: `+91988${String(suffix).slice(-7)}`,
    email: `kiran-${suffix}@example.test`,
    bloodType: "O+",
    city: "Hyderabad",
  };

  // Unauthorized & unscoped
  assert.equal((await consoleDonorsPost(postReq("http://local/api/console/donors", validDonor))).status, 401);
  assert.equal((await consoleDonorsPost(postReq("http://local/api/console/donors", validDonor, patientToken))).status, 403);
  assert.equal((await consoleDonorsPost(postReq("http://local/api/console/donors", validDonor, unscopedToken))).status, 403);

  // Validation failures
  assert.equal((await consoleDonorsPost(postReq("http://local/api/console/donors", { firstName: "Only" }, coordToken))).status, 400);
  assert.equal((await consoleDonorsPost(postReq("http://local/api/console/donors", { ...validDonor, bloodType: "Z+" }, coordToken))).status, 400);

  // Authorized success (does not overwrite coordinator session cookie)
  const created = await consoleDonorsPost(postReq("http://local/api/console/donors", validDonor, coordToken));
  assert.equal(created.status, 201);
  assert.equal(created.headers.get("set-cookie"), null);
  const createdBody = await created.json();
  assert.equal(createdBody.success, true);
  assert.equal(createdBody.donor.organizationId, "ORG-ADMIN-A");
  assert.equal(createdBody.donor.siteId, "SITE-ADMIN-A1");

  // Duplicate phone/email rejected with 409
  const dup = await consoleDonorsPost(postReq("http://local/api/console/donors", validDonor, coordToken));
  assert.equal(dup.status, 409);
});

test("coordinator patient registration creates patient record only, enforces auth/scope/validation, and rejects duplicates", async () => {
  const db = await getDb();
  const coordAToken = makeToken(`COORD-PAT-A-${suffix}`, "coordinator", { orgId: "ORG-PAT-A", siteId: "SITE-PAT-A1" });
  const unscopedToken = makeToken(`COORD-PAT-UNSCOPED-${suffix}`, "coordinator");
  const patientToken = makeToken(`PAT-ROLE-${suffix}`, "patient");
  const donorToken = makeToken(`DON-ROLE-${suffix}`, "donor");

  const validPatient = {
    firstName: "Sita",
    lastName: "Devi",
    phone: `+91977${String(suffix).slice(-7)}`,
    email: `sita-${suffix}@example.test`,
    address: "12-4, Banjara Hills, Hyderabad",
    bloodGroup: "B+",
    hospital: "Care Hospital",
    diagnosis: "Thalassemia Major",
    transfusionFreq: "Every 21 days",
    hematologist: "Dr. Rao",
    lastHb: "8.1",
  };

  // Unauthorized & non-coordinator & unscoped coordinator rejected
  assert.equal((await patientsPost(postReq("http://local/api/patients", validPatient))).status, 401);
  assert.equal((await patientsPost(postReq("http://local/api/patients", validPatient, patientToken))).status, 403);
  assert.equal((await patientsPost(postReq("http://local/api/patients", validPatient, donorToken))).status, 403);
  assert.equal((await patientsPost(postReq("http://local/api/patients", validPatient, unscopedToken))).status, 403);

  // Validation failures
  assert.equal((await patientsPost(postReq("http://local/api/patients", { firstName: "Only" }, coordAToken))).status, 400);
  assert.equal((await patientsPost(postReq("http://local/api/patients", { ...validPatient, bloodGroup: "X+" }, coordAToken))).status, 400);
  assert.equal((await patientsPost(postReq("http://local/api/patients", { ...validPatient, address: "UnknownVillage" }, coordAToken))).status, 400);

  const requestsBefore = (await getCoordinationEngine().getStore().listRequests()).length;

  // Authorized coordinator registration creates patient record ONLY
  const created = await patientsPost(postReq("http://local/api/patients", validPatient, coordAToken));
  assert.equal(created.status, 201);
  const createdBody = await created.json();
  assert.equal(createdBody.success, true);
  assert.ok(createdBody.patientId);
  assert.equal(createdBody.patient.organizationId, "ORG-PAT-A");
  assert.equal(createdBody.patient.siteId, "SITE-PAT-A1");
  assert.equal(createdBody.patient.hospital, "Care Hospital");
  assert.equal(createdBody.patient.hemoglobinHistory[0].hb, 8.1);
  assert.equal(createdBody.patient.hemoglobinHistory[0].source, "coordinator_entered");

  const stored = await db.collection("patients").findOne({ patientId: createdBody.patientId });
  assert.ok(stored);
  assert.equal(stored.email, validPatient.email);

  // No unintended blood_requests created
  const requestsAfter = (await getCoordinationEngine().getStore().listRequests()).length;
  assert.equal(requestsAfter, requestsBefore);

  // Duplicate phone/email rejected with 409
  const dupPhone = await patientsPost(postReq("http://local/api/patients", { ...validPatient, email: `other-${suffix}@example.test` }, coordAToken));
  assert.equal(dupPhone.status, 409);
  const dupEmail = await patientsPost(postReq("http://local/api/patients", { ...validPatient, phone: `+91966${String(suffix).slice(-7)}` }, coordAToken));
  assert.equal(dupEmail.status, 409);
});

test("coordinator patient deletion enforces auth and org/site scope", async () => {
  const db = await getDb();
  const coordAToken = makeToken(`COORD-DEL-A-${suffix}`, "coordinator", { orgId: "ORG-DEL-A", siteId: "SITE-DEL-A1" });
  const coordBToken = makeToken(`COORD-DEL-B-${suffix}`, "coordinator", { orgId: "ORG-DEL-B", siteId: "SITE-DEL-B1" });
  const patientToken = makeToken(`PAT-DEL-${suffix}`, "patient");

  // Seed patients in ORG-DEL-A and ORG-DEL-B
  const patA = `PAT-DEL-A-${suffix}`;
  const patB = `PAT-DEL-B-${suffix}`;
  await db.collection("patients").insertMany([
    { patientId: patA, firstName: "A", organizationId: "ORG-DEL-A", siteId: "SITE-DEL-A1" },
    { patientId: patB, firstName: "B", organizationId: "ORG-DEL-B", siteId: "SITE-DEL-B1" },
  ]);

  // Unauthenticated, patient role, and cross-org coordinator deletion denied
  assert.equal((await patientDelete(new Request(`http://local/api/patient/${patA}`, { method: "DELETE" }), { params: Promise.resolve({ patientId: patA }) })).status, 401);
  assert.equal((await patientDelete(new Request(`http://local/api/patient/${patA}`, { method: "DELETE", headers: { Authorization: `Bearer ${patientToken}` } }), { params: Promise.resolve({ patientId: patA }) })).status, 403);
  assert.equal((await patientDelete(new Request(`http://local/api/patient/${patB}`, { method: "DELETE", headers: { Authorization: `Bearer ${coordAToken}` } }), { params: Promise.resolve({ patientId: patB }) })).status, 403);
  assert.equal((await patientDelete(new Request(`http://local/api/patient/${patA}`, { method: "DELETE", headers: { Authorization: `Bearer ${coordBToken}` } }), { params: Promise.resolve({ patientId: patA }) })).status, 403);

  // Authorized in-scope deletion succeeds
  const delRes = await patientDelete(
    new Request(`http://local/api/patient/${patA}`, { method: "DELETE", headers: { Authorization: `Bearer ${coordAToken}` } }),
    { params: Promise.resolve({ patientId: patA }) }
  );
  assert.equal(delRes.status, 200);
  const afterGet = await patientGet(
    new Request(`http://local/api/patient/${patA}`, { headers: { Authorization: `Bearer ${coordAToken}` } }),
    { params: Promise.resolve({ patientId: patA }) }
  );
  assert.equal(afterGet.status, 404);
});
