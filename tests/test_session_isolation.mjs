import test, { before } from "node:test";
import assert from "node:assert/strict";
import { hashPassword, signJWT, verifyAuth } from "../lib/auth.ts";
import { getDb } from "../lib/mongodb.ts";
import { POST as signinPost } from "../app/api/auth/signin/route.ts";
import { POST as donorLoginPost } from "../app/api/auth/login/route.ts";
import { POST as signoutPost } from "../app/api/auth/signout/route.ts";
import { GET as authMeGet } from "../app/api/auth/me/route.ts";

const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
const patientId = `SYNTH-PATIENT-SESSION-${suffix}`;
const donorId = `SYNTH-DONOR-SESSION-${suffix}`;
const patientIdB = `${patientId}-B`;
const donorIdB = `${donorId}-B`;
const coordinatorId = `SYNTH-COORD-SESSION-${suffix}`;
const coordinatorIdB = `${coordinatorId}-B`;
const patientEmail = `patient-${suffix}@example.test`;
const patientEmailB = `patient-b-${suffix}@example.test`;
const donorPhone = `+9198${Date.now().toString().slice(-8)}`;
const donorPhoneB = `+9197${Date.now().toString().slice(-8)}`;
const coordinatorEmail = `coord-${suffix}@example.test`;
const coordinatorEmailB = `coord-b-${suffix}@example.test`;
const patientPassword = "SyntheticPatient2026!";
const donorPassword = "SyntheticDonor2026!";

function cookieToken(response) {
  return response.headers.get("set-cookie")?.match(/(?:^|,\s*)raksha_token=([^;]+)/)?.[1];
}

before(async () => {
  const db = await getDb();
  await db.collection("patients").insertOne({ patientId, email: patientEmail, firstName: "Synthetic", lastName: "Patient", passwordHash: await hashPassword(patientPassword) });
  await db.collection("donors").insertOne({ donorId, phone: donorPhone, email: `donor-${suffix}@example.test`, firstName: "Synthetic", lastName: "Donor", passwordHash: await hashPassword(donorPassword) });
  await db.collection("patients").insertOne({ patientId: patientIdB, email: patientEmailB, firstName: "Synthetic", lastName: "Patient B", passwordHash: await hashPassword(patientPassword) });
  await db.collection("donors").insertOne({ donorId: donorIdB, phone: donorPhoneB, email: `donor-b-${suffix}@example.test`, firstName: "Synthetic", lastName: "Donor B", passwordHash: await hashPassword(donorPassword) });
  await db.collection("coordinators").insertMany([
    { coordinatorId, email: coordinatorEmail, name: "Synthetic Coordinator", role: "coordinator", passwordHash: await hashPassword("SyntheticCoordinator2026!") },
    { coordinatorId: coordinatorIdB, email: coordinatorEmailB, name: "Synthetic Coordinator B", role: "coordinator", passwordHash: await hashPassword("SyntheticCoordinatorB2026!") },
  ]);
});

test("patient-to-donor login revokes the prior session and issues a distinct HTTP-only session", async () => {
  const patientLogin = await signinPost(new Request("http://local/api/auth/signin", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: patientEmail, password: patientPassword, accountType: "patient" }),
  }));
  assert.equal(patientLogin.status, 200);
  const patientToken = cookieToken(patientLogin);
  assert.ok(patientToken);
  assert.match(patientLogin.headers.get("set-cookie") || "", /HttpOnly/);
  assert.equal((await verifyAuth(new Request("http://local", { headers: { cookie: `raksha_token=${patientToken}` } }))).user?.role, "patient");

  const donorLogin = await donorLoginPost(new Request("http://local/api/auth/login", {
    method: "POST", headers: { "Content-Type": "application/json", Cookie: `raksha_token=${patientToken}` },
    body: JSON.stringify({ phone: donorPhone, password: donorPassword }),
  }));
  assert.equal(donorLogin.status, 200);
  const donorToken = cookieToken(donorLogin);
  assert.ok(donorToken);
  assert.notEqual(donorToken, patientToken);
  assert.equal((await verifyAuth(new Request("http://local", { headers: { cookie: `raksha_token=${patientToken}` } }))).authenticated, false);
  const current = await verifyAuth(new Request("http://local", { headers: { cookie: `raksha_token=${donorToken}` } }));
  assert.equal(current.user?.role, "donor");
  assert.equal(current.user?.userId, donorId);

  const me = await authMeGet(new Request("http://local/api/auth/me", { headers: { cookie: `raksha_token=${donorToken}` } }));
  assert.equal(me.status, 200);
  assert.match(me.headers.get("cache-control") || "", /no-store/);
  assert.equal((await me.json()).user.id, donorId);
});

test("failed login clears the cookie and cannot leave the previous identity active", async () => {
  const activeToken = signJWT({ userId: patientId, email: patientEmail, role: "patient", name: "Synthetic Patient" });
  const failed = await signinPost(new Request("http://local/api/auth/signin", {
    method: "POST", headers: { "Content-Type": "application/json", Cookie: `raksha_token=${activeToken}` },
    body: JSON.stringify({ email: patientEmail, password: "WrongSyntheticPassword!", accountType: "patient" }),
  }));
  assert.equal(failed.status, 401);
  assert.match(failed.headers.get("set-cookie") || "", /Max-Age=0/);
  assert.equal((await verifyAuth(new Request("http://local", { headers: { cookie: `raksha_token=${activeToken}` } }))).authenticated, false);
});

test("all nine role-to-role account-switch pairs revoke the old identity", async () => {
  const accounts = {
    patientA: { role: "patient", id: patientId, email: patientEmail, password: patientPassword },
    patientB: { role: "patient", id: patientIdB, email: patientEmailB, password: patientPassword },
    donorA: { role: "donor", id: donorId, phone: donorPhone, password: donorPassword },
    donorB: { role: "donor", id: donorIdB, phone: donorPhoneB, password: donorPassword },
    coordinatorA: { role: "coordinator", id: coordinatorId, email: coordinatorEmail, password: "SyntheticCoordinator2026!" },
    coordinatorB: { role: "coordinator", id: coordinatorIdB, email: coordinatorEmailB, password: "SyntheticCoordinatorB2026!" },
  };
  const login = async (account, oldToken) => {
    const headers = { "Content-Type": "application/json", ...(oldToken ? { Cookie: `raksha_token=${oldToken}` } : {}) };
    if (account.role === "donor") return donorLoginPost(new Request("http://local/api/auth/login", { method: "POST", headers, body: JSON.stringify({ phone: account.phone, password: account.password }) }));
    return signinPost(new Request("http://local/api/auth/signin", { method: "POST", headers, body: JSON.stringify({ email: account.email, password: account.password, accountType: account.role }) }));
  };
  const pairs = [
    ["patientA", "patientB"], ["donorA", "donorB"], ["coordinatorA", "coordinatorB"],
    ["patientA", "donorA"], ["patientA", "coordinatorA"], ["donorA", "patientA"],
    ["donorA", "coordinatorA"], ["coordinatorA", "patientA"], ["coordinatorA", "donorA"],
  ];
  for (const [fromKey, toKey] of pairs) {
    const from = accounts[fromKey];
    const to = accounts[toKey];
    const first = await login(from);
    assert.equal(first.status, 200, `${fromKey} login for ${fromKey} -> ${toKey}`);
    const oldToken = cookieToken(first);
    assert.ok(oldToken);
    const switched = await login(to, oldToken);
    assert.equal(switched.status, 200, `${toKey} login for ${fromKey} -> ${toKey}`);
    const newToken = cookieToken(switched);
    assert.ok(newToken);
    assert.notEqual(newToken, oldToken);
    assert.equal((await verifyAuth(new Request("http://local", { headers: { cookie: `raksha_token=${oldToken}` } }))).authenticated, false, `${fromKey} token revoked`);
    const current = await verifyAuth(new Request("http://local", { headers: { cookie: `raksha_token=${newToken}` } }));
    assert.equal(current.user?.role, to.role);
    assert.equal(current.user?.userId, to.id);
  }
});

test("signout revokes the session server-side and expires the HTTP-only cookie", async () => {
  const token = signJWT({ userId: `SYNTH-COORD-${suffix}`, email: `coord-${suffix}@example.test`, role: "coordinator" });
  const response = await signoutPost(new Request("http://local/api/auth/signout", { method: "POST", headers: { cookie: `raksha_token=${token}` } }));
  assert.equal(response.status, 200);
  assert.match(response.headers.get("set-cookie") || "", /HttpOnly/);
  assert.match(response.headers.get("set-cookie") || "", /Max-Age=0/);
  assert.equal((await verifyAuth(new Request("http://local", { headers: { cookie: `raksha_token=${token}` } }))).authenticated, false);
});
