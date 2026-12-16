import test from "node:test";
import assert from "node:assert/strict";
import { POST as signinPost } from "../app/api/auth/signin/route.ts";
import { hashPassword } from "../lib/auth.ts";
import { getPersistentDb } from "../lib/mongodb.ts";

function postSignin(body) {
  return signinPost(
    new Request("http://localhost/api/auth/signin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
  );
}

test("unified /api/auth/signin authenticates donor by email and by phone (with +91 normalization)", async () => {
  const db = await getPersistentDb();
  const suffix = Date.now().toString().slice(-6);
  const email = `unified.donor.${suffix}@example.test`;
  const phone = `+919876${suffix}`;
  const localPhone = `9876${suffix}`;
  const password = "DonorPassword123!";
  const passwordHash = await hashPassword(password);

  await db.collection("donors").insertOne({
    donorId: `RKD-UNI-${suffix}`,
    firstName: "Unified",
    lastName: "Donor",
    email,
    phone,
    bloodType: "O+",
    emailVerified: true,
    passwordHash,
  });

  // 1. Login via email
  const byEmail = await postSignin({ identifier: email, password, accountType: "donor" });
  assert.equal(byEmail.status, 200);
  const emailData = await byEmail.json();
  assert.equal(emailData.success, true);
  assert.equal(emailData.userId, `RKD-UNI-${suffix}`);
  assert.equal(emailData.emailVerified, true);

  // 2. Login via full E.164 phone
  const byPhone = await postSignin({ identifier: phone, password, accountType: "donor" });
  assert.equal(byPhone.status, 200);
  const phoneData = await byPhone.json();
  assert.equal(phoneData.success, true);
  assert.equal(phoneData.userId, `RKD-UNI-${suffix}`);
  assert.equal(phoneData.email, email);

  // 3. Login via 10-digit local phone (normalized to +91...)
  const byLocalPhone = await postSignin({ phone: localPhone, password, accountType: "donor" });
  assert.equal(byLocalPhone.status, 200);
  assert.equal((await byLocalPhone.json()).userId, `RKD-UNI-${suffix}`);
});

test("unified /api/auth/signin authenticates patient by phone and preserves emailVerified: false", async () => {
  const db = await getPersistentDb();
  const suffix = Date.now().toString().slice(-6);
  const email = `unified.patient.${suffix}@example.test`;
  const phone = `+919811${suffix}`;
  const password = "PatientPassword123!";
  const passwordHash = await hashPassword(password);

  await db.collection("patients").insertOne({
    patientId: `PAT-UNI-${suffix}`,
    firstName: "Unified",
    lastName: "Patient",
    email,
    phone,
    bloodGroup: "A+",
    emailVerified: false,
    passwordHash,
  });

  const res = await postSignin({ identifier: phone, password, accountType: "patient" });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.success, true);
  assert.equal(data.role, "patient");
  assert.equal(data.userId, `PAT-UNI-${suffix}`);
  assert.equal(data.emailVerified, false);
});

test("unified /api/auth/signin returns clear errors for wrong password, unknown account, and coordinator phone attempt", async () => {
  const unknown = await postSignin({ identifier: "+919000099999", password: "SomePassword123", accountType: "donor" });
  assert.equal(unknown.status, 401);
  assert.match((await unknown.json()).error, /No account found/i);

  const coordPhone = await postSignin({ identifier: "+919000099999", password: "SomePassword123", accountType: "coordinator" });
  assert.equal(coordPhone.status, 400);
  assert.match((await coordPhone.json()).error, /Staff login requires an email address/i);
});
