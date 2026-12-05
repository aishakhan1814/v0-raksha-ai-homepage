import test from "node:test";
import assert from "node:assert/strict";
import { signJWT, JWT_SECRET } from "../lib/auth.ts";
import { getDb } from "../lib/mongodb.ts";
import { GET as patientGet } from "../app/api/patient/[patientId]/route.ts";
import { GET as patientsListGet } from "../app/api/patients/route.ts";
import { GET as patientByEmailGet } from "../app/api/patient/by-email/[email]/route.ts";
import { GET as patientHistoryGet, POST as patientHistoryPost } from "../app/api/patient/[patientId]/history/route.ts";
import { GET as patientMatchesGet } from "../app/api/patient/[patientId]/matches/route.ts";
import { GET as appointmentsGet } from "../app/api/appointments/route.ts";
import { PUT as appointmentConfirmPut } from "../app/api/appointments/[appointmentId]/confirm/route.ts";

const suffix = Date.now();
const ids = {
  patientA: `PAT-OWN-A-${suffix}`,
  patientB: `PAT-OWN-B-${suffix}`,
  donorA: `DON-OWN-A-${suffix}`,
  donorB: `DON-OWN-B-${suffix}`,
  coordOrgA: `COORD-ORG-A-${suffix}`,
  coordSiteA1: `COORD-SITE-A1-${suffix}`,
  coordOrgB: `COORD-ORG-B-${suffix}`,
  coordUnscoped: `COORD-UNSCOPED-${suffix}`,
  patientLegacyUnscoped: `PAT-LEGACY-${suffix}`,
  apptLegacyUnscoped: `APPT-LEGACY-${suffix}`,
  apptA: `APPT-OWN-A-${suffix}`,
  apptB: `APPT-OWN-B-${suffix}`,
};

function makeToken(userId, role, extra = {}) {
  return signJWT({ userId, role, email: `${userId.toLowerCase()}@example.test`, ...extra }, JWT_SECRET);
}

function makeReq(url, { method = "GET", token = null, body = null } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== null) headers["Content-Type"] = "application/json";
  return new Request(url, {
    method,
    headers,
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
}

test("seed scoped patients, coordinators, and appointments for ownership tests", async () => {
  const db = await getDb();
  await db.collection("patients").insertMany([
    {
      patientId: ids.patientA,
      firstName: "Asha",
      lastName: "Patient",
      email: `${ids.patientA.toLowerCase()}@example.test`,
      phone: "+919000001001",
      passwordHash: "hashed_secret_should_never_leak",
      bloodGroup: "O+",
      city: "Hyderabad",
      organizationId: "ORG-A",
      siteId: "SITE-A1",
      antibodyHistory: [],
      antibodyHistorySource: "coordinator_recorded",
    },
    {
      patientId: ids.patientB,
      firstName: "Bala",
      lastName: "Patient",
      email: `${ids.patientB.toLowerCase()}@example.test`,
      phone: "+919000001002",
      passwordHash: "hashed_secret_b_should_never_leak",
      bloodGroup: "A+",
      city: "Hyderabad",
      organizationId: "ORG-B",
      siteId: "SITE-B1",
      antibodyHistory: [],
      antibodyHistorySource: "coordinator_recorded",
    },
    {
      patientId: ids.patientLegacyUnscoped,
      firstName: "Legacy",
      lastName: "Unscoped",
      email: `${ids.patientLegacyUnscoped.toLowerCase()}@example.test`,
      phone: "+919000001003",
      bloodGroup: "B+",
      city: "Hyderabad",
      antibodyHistory: [],
      antibodyHistorySource: "coordinator_recorded",
    },
  ]);

  await db.collection("coordinators").insertMany([
    { coordinatorId: ids.coordOrgA, role: "coordinator", organizationId: "ORG-A" },
    { coordinatorId: ids.coordSiteA1, role: "coordinator", organizationId: "ORG-A", siteId: "SITE-A1" },
    { coordinatorId: ids.coordOrgB, role: "coordinator", organizationId: "ORG-B", siteId: "SITE-B1" },
  ]);

  await db.collection("appointments").insertMany([
    {
      appointmentId: ids.apptA,
      patientId: ids.patientA,
      donorId: ids.donorA,
      organizationId: "ORG-A",
      siteId: "SITE-A1",
      donorConfirmed: false,
      status: "scheduled",
    },
    {
      appointmentId: ids.apptB,
      patientId: ids.patientB,
      donor_id: ids.donorB,
      organizationId: "ORG-B",
      siteId: "SITE-B1",
      donorConfirmed: false,
      status: "scheduled",
    },
    {
      appointmentId: ids.apptLegacyUnscoped,
      patientId: ids.patientLegacyUnscoped,
      donorId: ids.donorA,
      donorConfirmed: false,
      status: "scheduled",
    },
  ]);
});

test("unauthenticated requests are rejected with 401 across patient and appointment routes", async () => {
  assert.equal((await patientGet(makeReq(`http://local/api/patient/${ids.patientA}`), { params: Promise.resolve({ patientId: ids.patientA }) })).status, 401);
  assert.equal((await patientsListGet(makeReq("http://local/api/patients"))).status, 401);
  assert.equal((await patientByEmailGet(makeReq(`http://local/api/patient/by-email/${ids.patientA.toLowerCase()}@example.test`), { params: Promise.resolve({ email: `${ids.patientA.toLowerCase()}@example.test` }) })).status, 401);
  assert.equal((await patientHistoryGet(makeReq(`http://local/api/patient/${ids.patientA}/history`), { params: Promise.resolve({ patientId: ids.patientA }) })).status, 401);
  assert.equal((await patientMatchesGet(makeReq(`http://local/api/patient/${ids.patientA}/matches`), { params: Promise.resolve({ patientId: ids.patientA }) })).status, 401);
  assert.equal((await appointmentsGet(makeReq("http://local/api/appointments"))).status, 401);
  assert.equal((await appointmentConfirmPut(makeReq(`http://local/api/appointments/${ids.apptA}/confirm`, { method: "PUT" }), { params: Promise.resolve({ appointmentId: ids.apptA }) })).status, 401);
});

test("authorized patient owner access succeeds and never exposes passwordHash", async () => {
  const tokenA = makeToken(ids.patientA, "patient");

  const profileRes = await patientGet(makeReq(`http://local/api/patient/${ids.patientA}`, { token: tokenA }), { params: Promise.resolve({ patientId: ids.patientA }) });
  assert.equal(profileRes.status, 200);
  const profileBody = await profileRes.json();
  assert.equal(profileBody.patient.patientId, ids.patientA);
  assert.equal(profileBody.patient.passwordHash, undefined);

  const listRes = await patientsListGet(makeReq("http://local/api/patients", { token: tokenA }));
  assert.equal(listRes.status, 200);
  const listBody = await listRes.json();
  assert.deepEqual(listBody.map((p) => p.patientId), [ids.patientA]);
  assert.equal(listBody[0].passwordHash, undefined);

  const emailRes = await patientByEmailGet(
    makeReq(`http://local/api/patient/by-email/${ids.patientA.toLowerCase()}@example.test`, { token: tokenA }),
    { params: Promise.resolve({ email: `${ids.patientA.toLowerCase()}@example.test` }) }
  );
  assert.equal(emailRes.status, 200);
  assert.equal((await emailRes.json()).patient.passwordHash, undefined);

  const apptsRes = await appointmentsGet(makeReq("http://local/api/appointments", { token: tokenA }));
  assert.equal(apptsRes.status, 200);
  assert.deepEqual((await apptsRes.json()).map((a) => a.appointmentId), [ids.apptA]);
});

test("cross-patient read and write attempts are denied", async () => {
  const tokenA = makeToken(ids.patientA, "patient");
  const tokenNoEmail = signJWT({ userId: ids.patientA, role: "patient" }, JWT_SECRET);

  assert.equal((await patientGet(makeReq(`http://local/api/patient/${ids.patientB}`, { token: tokenA }), { params: Promise.resolve({ patientId: ids.patientB }) })).status, 403);
  assert.equal((await patientsListGet(makeReq(`http://local/api/patients?patientId=${ids.patientB}`, { token: tokenA }))).status, 403);
  assert.equal((await patientByEmailGet(makeReq(`http://local/api/patient/by-email/${ids.patientB.toLowerCase()}@example.test`, { token: tokenA }), { params: Promise.resolve({ email: `${ids.patientB.toLowerCase()}@example.test` }) })).status, 403);
  assert.equal((await patientByEmailGet(makeReq(`http://local/api/patient/by-email/${ids.patientA.toLowerCase()}@example.test`, { token: tokenNoEmail }), { params: Promise.resolve({ email: `${ids.patientA.toLowerCase()}@example.test` }) })).status, 403);
  assert.equal((await patientHistoryGet(makeReq(`http://local/api/patient/${ids.patientB}/history`, { token: tokenA }), { params: Promise.resolve({ patientId: ids.patientB }) })).status, 403);
  assert.equal((await patientHistoryPost(makeReq(`http://local/api/patient/${ids.patientB}/history`, { method: "POST", token: tokenA, body: { date: "2026-02-01" } }), { params: Promise.resolve({ patientId: ids.patientB }) })).status, 403);
  assert.equal((await patientMatchesGet(makeReq(`http://local/api/patient/${ids.patientB}/matches`, { token: tokenA }), { params: Promise.resolve({ patientId: ids.patientB }) })).status, 403);
  assert.equal((await appointmentsGet(makeReq(`http://local/api/appointments?patientId=${ids.patientB}`, { token: tokenA }))).status, 403);
  assert.equal((await appointmentConfirmPut(makeReq(`http://local/api/appointments/${ids.apptB}/confirm`, { method: "PUT", token: tokenA }), { params: Promise.resolve({ appointmentId: ids.apptB }) })).status, 403);
});

test("cross-donor appointment confirmation is denied while owner donor succeeds (including donor_id)", async () => {
  const donorAToken = makeToken(ids.donorA, "donor");
  const donorBToken = makeToken(ids.donorB, "donor");

  const crossConfirm = await appointmentConfirmPut(
    makeReq(`http://local/api/appointments/${ids.apptB}/confirm`, { method: "PUT", token: donorAToken }),
    { params: Promise.resolve({ appointmentId: ids.apptB }) }
  );
  assert.equal(crossConfirm.status, 404);

  const ownConfirmB = await appointmentConfirmPut(
    makeReq(`http://local/api/appointments/${ids.apptB}/confirm`, { method: "PUT", token: donorBToken }),
    { params: Promise.resolve({ appointmentId: ids.apptB }) }
  );
  assert.equal(ownConfirmB.status, 200);
});

test("coordinator clinical workflows respect organization and site boundaries", async () => {
  const coordOrgAToken = makeToken(ids.coordOrgA, "coordinator", { orgId: "ORG-A" });
  const coordSiteA1Token = makeToken(ids.coordSiteA1, "coordinator", { orgId: "ORG-A", siteId: "SITE-A1" });
  const coordOrgBToken = makeToken(ids.coordOrgB, "coordinator", { orgId: "ORG-B", siteId: "SITE-B1" });

  // In-scope succeeds
  assert.equal((await patientGet(makeReq(`http://local/api/patient/${ids.patientA}`, { token: coordOrgAToken }), { params: Promise.resolve({ patientId: ids.patientA }) })).status, 200);
  assert.equal((await patientGet(makeReq(`http://local/api/patient/${ids.patientA}`, { token: coordSiteA1Token }), { params: Promise.resolve({ patientId: ids.patientA }) })).status, 200);
  assert.equal((await patientHistoryPost(makeReq(`http://local/api/patient/${ids.patientA}/history`, { method: "POST", token: coordSiteA1Token, body: { date: "2026-03-01", units: 1 } }), { params: Promise.resolve({ patientId: ids.patientA }) })).status, 201);

  const listOrgA = await patientsListGet(makeReq("http://local/api/patients", { token: coordOrgAToken }));
  assert.equal(listOrgA.status, 200);
  assert.deepEqual((await listOrgA.json()).map((p) => p.patientId), [ids.patientA]);

  const apptsOrgA = await appointmentsGet(makeReq("http://local/api/appointments", { token: coordSiteA1Token }));
  assert.equal(apptsOrgA.status, 200);
  assert.deepEqual((await apptsOrgA.json()).map((a) => a.appointmentId), [ids.apptA]);

  // Cross-org / cross-site denied
  assert.equal((await patientGet(makeReq(`http://local/api/patient/${ids.patientB}`, { token: coordOrgAToken }), { params: Promise.resolve({ patientId: ids.patientB }) })).status, 403);
  assert.equal((await patientsListGet(makeReq(`http://local/api/patients?patientId=${ids.patientB}`, { token: coordOrgAToken }))).status, 403);
  assert.equal((await patientByEmailGet(makeReq(`http://local/api/patient/by-email/${ids.patientB.toLowerCase()}@example.test`, { token: coordOrgAToken }), { params: Promise.resolve({ email: `${ids.patientB.toLowerCase()}@example.test` }) })).status, 403);
  assert.equal((await patientHistoryGet(makeReq(`http://local/api/patient/${ids.patientB}/history`, { token: coordSiteA1Token }), { params: Promise.resolve({ patientId: ids.patientB }) })).status, 403);
  assert.equal((await patientHistoryPost(makeReq(`http://local/api/patient/${ids.patientB}/history`, { method: "POST", token: coordSiteA1Token, body: { date: "2026-03-01" } }), { params: Promise.resolve({ patientId: ids.patientB }) })).status, 403);
  assert.equal((await patientMatchesGet(makeReq(`http://local/api/patient/${ids.patientB}/matches`, { token: coordOrgAToken }), { params: Promise.resolve({ patientId: ids.patientB }) })).status, 403);
  assert.equal((await appointmentConfirmPut(makeReq(`http://local/api/appointments/${ids.apptB}/confirm`, { method: "PUT", token: coordOrgAToken }), { params: Promise.resolve({ appointmentId: ids.apptB }) })).status, 403);

  // In-scope coordinator can confirm appointment A
  assert.equal((await appointmentConfirmPut(makeReq(`http://local/api/appointments/${ids.apptA}/confirm`, { method: "PUT", token: coordOrgAToken }), { params: Promise.resolve({ appointmentId: ids.apptA }) })).status, 200);
  // Out-of-scope coordinator B cannot confirm appointment A
  assert.equal((await appointmentConfirmPut(makeReq(`http://local/api/appointments/${ids.apptA}/confirm`, { method: "PUT", token: coordOrgBToken }), { params: Promise.resolve({ appointmentId: ids.apptA }) })).status, 403);
});

test("unscoped coordinator is denied access to unscoped legacy patient and appointment records", async () => {
  const unscopedCoordToken = makeToken(ids.coordUnscoped, "coordinator");

  assert.equal((await patientGet(makeReq(`http://local/api/patient/${ids.patientLegacyUnscoped}`, { token: unscopedCoordToken }), { params: Promise.resolve({ patientId: ids.patientLegacyUnscoped }) })).status, 403);
  assert.equal((await patientsListGet(makeReq(`http://local/api/patients?patientId=${ids.patientLegacyUnscoped}`, { token: unscopedCoordToken }))).status, 403);
  const listRes = await patientsListGet(makeReq("http://local/api/patients", { token: unscopedCoordToken }));
  assert.equal(listRes.status, 200);
  assert.deepEqual(await listRes.json(), []);

  assert.equal((await patientByEmailGet(makeReq(`http://local/api/patient/by-email/${ids.patientLegacyUnscoped.toLowerCase()}@example.test`, { token: unscopedCoordToken }), { params: Promise.resolve({ email: `${ids.patientLegacyUnscoped.toLowerCase()}@example.test` }) })).status, 403);
  assert.equal((await patientHistoryGet(makeReq(`http://local/api/patient/${ids.patientLegacyUnscoped}/history`, { token: unscopedCoordToken }), { params: Promise.resolve({ patientId: ids.patientLegacyUnscoped }) })).status, 403);
  assert.equal((await patientHistoryPost(makeReq(`http://local/api/patient/${ids.patientLegacyUnscoped}/history`, { method: "POST", token: unscopedCoordToken, body: { date: "2026-03-01" } }), { params: Promise.resolve({ patientId: ids.patientLegacyUnscoped }) })).status, 403);
  assert.equal((await patientMatchesGet(makeReq(`http://local/api/patient/${ids.patientLegacyUnscoped}/matches`, { token: unscopedCoordToken }), { params: Promise.resolve({ patientId: ids.patientLegacyUnscoped }) })).status, 403);

  const apptsRes = await appointmentsGet(makeReq("http://local/api/appointments", { token: unscopedCoordToken }));
  assert.equal(apptsRes.status, 200);
  assert.deepEqual(await apptsRes.json(), []);

  assert.equal((await appointmentConfirmPut(makeReq(`http://local/api/appointments/${ids.apptLegacyUnscoped}/confirm`, { method: "PUT", token: unscopedCoordToken }), { params: Promise.resolve({ appointmentId: ids.apptLegacyUnscoped }) })).status, 403);
});
