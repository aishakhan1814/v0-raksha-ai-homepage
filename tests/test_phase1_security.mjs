/**
 * Phase 1 Critical Security Remediation Regression Suite
 * Tests all 5 P0 security corrections:
 * - SEC-01: Donor Login Password Verification & Backdoor Removal
 * - SEC-02: Signin Route Password Verification & Backdoor Removal
 * - SEC-03: Coordinator Password Verification & Role Authorization
 * - SEC-04: Patient Registry Data Isolation & Cross-Patient Protection
 * - SEC-05: Plaintext Password Storage Elimination in Donor Registration
 */

import test from "node:test";
import assert from "node:assert/strict";
import { hashPassword, verifyPassword, signJWT, JWT_SECRET } from "../lib/auth.ts";
import { getDb } from "../lib/mongodb.ts";
import { POST as loginPost } from "../app/api/auth/login/route.ts";
import { POST as signinPost } from "../app/api/auth/signin/route.ts";
import { GET as patientsGet } from "../app/api/patients/route.ts";
import { POST as registerDonorPost } from "../app/api/donor/register/route.ts";

test("SEC-HASH: Password hashing and constant-time verification functions", async () => {
  const plain = "MyStrongPassword#2026";
  const hash = await hashPassword(plain);

  assert.ok(hash.startsWith("scrypt$"), "Expected scrypt hash prefix");
  
  // Valid password matches
  const isValid = await verifyPassword(plain, hash);
  assert.equal(isValid, true, "Valid password should verify");

  // Invalid password rejected
  const isWrong = await verifyPassword("WrongPassword123", hash);
  assert.equal(isWrong, false, "Wrong password should be rejected");

  // Missing or empty inputs rejected
  assert.equal(await verifyPassword("", hash), false);
  assert.equal(await verifyPassword(plain, ""), false);
  assert.equal(await verifyPassword(plain, null), false);

  // Common backdoor bypass strings rejected
  assert.equal(await verifyPassword("raksha123", hash), false);
  assert.equal(await verifyPassword("password", hash), false);
  assert.equal(await verifyPassword("123456", hash), false);
});

test("SEC-01: Donor login rejects missing, invalid, and backdoor passwords", async () => {
  const db = await getDb();
  const testPhone = "+919876500001";
  const correctPassword = "DonorSecret#123";
  const passwordHash = await hashPassword(correctPassword);

  // Seed test donor
  await db.collection("donors").deleteOne({ phone: testPhone });
  await db.collection("donors").insertOne({
    donorId: "RKD-TEST-001",
    firstName: "Priya",
    lastName: "Sharma",
    phone: testPhone,
    email: "priya.test@raksha.ai",
    bloodType: "B+",
    passwordHash
  });

  // 1. Missing phone/password -> 400
  const reqMissing = new Request("http://localhost:3000/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone: testPhone })
  });
  const resMissing = await loginPost(reqMissing);
  assert.equal(resMissing.status, 400);

  // 2. Non-existent donor -> 401
  const reqNotFound = new Request("http://localhost:3000/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone: "+919999999991", password: correctPassword })
  });
  const resNotFound = await loginPost(reqNotFound);
  assert.equal(resNotFound.status, 401);

  // 3. Backdoor attempt: 'raksha123' must be REJECTED -> 401
  const reqBackdoor1 = new Request("http://localhost:3000/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone: testPhone, password: "raksha123" })
  });
  const resBackdoor1 = await loginPost(reqBackdoor1);
  assert.equal(resBackdoor1.status, 401, "Master password raksha123 must be rejected");

  // 4. Backdoor attempt: 'password' must be REJECTED -> 401
  const reqBackdoor2 = new Request("http://localhost:3000/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone: testPhone, password: "password" })
  });
  const resBackdoor2 = await loginPost(reqBackdoor2);
  assert.equal(resBackdoor2.status, 401, "Master password 'password' must be rejected");

  // 5. Backdoor attempt: '123456' must be REJECTED -> 401
  const reqBackdoor3 = new Request("http://localhost:3000/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone: testPhone, password: "123456" })
  });
  const resBackdoor3 = await loginPost(reqBackdoor3);
  assert.equal(resBackdoor3.status, 401, "Master password '123456' must be rejected");

  // 6. Backdoor attempt: user's phone number must be REJECTED -> 401
  const reqBackdoorPhone = new Request("http://localhost:3000/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone: testPhone, password: testPhone })
  });
  const resBackdoorPhone = await loginPost(reqBackdoorPhone);
  assert.equal(resBackdoorPhone.status, 401, "Phone number password bypass must be rejected");

  // 7. Legitimate login with correct password -> 200 OK
  const reqValid = new Request("http://localhost:3000/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone: testPhone, password: correctPassword })
  });
  const resValid = await loginPost(reqValid);
  assert.equal(resValid.status, 200);
  const validData = await resValid.json();
  assert.equal(validData.success, true);
  assert.equal(validData.donor.firstName, "Priya");
  assert.equal(validData.donor.passwordHash, undefined, "Sensitive hash must not be returned");
  assert.equal(validData.donor.password, undefined, "Sensitive password must not be returned");

  // Verify Set-Cookie header issued
  const setCookie = resValid.headers.get("Set-Cookie");
  assert.ok(setCookie && setCookie.includes("raksha_token="), "Expected auth cookie in response");
});

test("SEC-02: General signin route rejects master password backdoors for donors and patients", async () => {
  const db = await getDb();
  const donorEmail = "arjun.donor@example.com";
  const correctPassword = "SecureDonor#2026";
  const passwordHash = await hashPassword(correctPassword);

  await db.collection("donors").deleteOne({ email: donorEmail });
  await db.collection("donors").insertOne({
    donorId: "RKD-TEST-002",
    firstName: "Arjun",
    lastName: "Reddy",
    email: donorEmail,
    phone: "+919876500002",
    passwordHash
  });

  // 1. Wrong password -> 401
  const reqWrong = new Request("http://localhost:3000/api/auth/signin", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: donorEmail, password: "WrongPassword999", accountType: "donor" })
  });
  const resWrong = await signinPost(reqWrong);
  assert.equal(resWrong.status, 401);

  // 2. Master password bypass attempt -> 401
  const reqBypass = new Request("http://localhost:3000/api/auth/signin", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: donorEmail, password: "raksha123", accountType: "donor" })
  });
  const resBypass = await signinPost(reqBypass);
  assert.equal(resBypass.status, 401, "raksha123 bypass must be rejected");

  // 3. Legitimate login -> 200
  const reqValid = new Request("http://localhost:3000/api/auth/signin", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: donorEmail, password: correctPassword, accountType: "donor" })
  });
  const resValid = await signinPost(reqValid);
  assert.equal(resValid.status, 200);
  const data = await resValid.json();
  assert.equal(data.success, true);
  assert.equal(data.role, "donor");
});

test("SEC-03: Coordinator password verification enforced (zero-password bypass eliminated)", async () => {
  const db = await getDb();
  const coordEmail = "lead.coordinator@raksha.ai";
  const coordPassword = "CoordinatorSecret#2026";
  const passwordHash = await hashPassword(coordPassword);

  // Seed coordinator in coordinators collection
  await db.collection("coordinators").deleteOne({ email: coordEmail });
  await db.collection("coordinators").insertOne({
    coordinatorId: "COORD-LEAD",
    email: coordEmail,
    name: "LEAD",
    role: "coordinator",
    passwordHash,
    createdAt: new Date().toISOString()
  });

  // 1. Unregistered coordinator email -> 401
  const reqUnknown = new Request("http://localhost:3000/api/auth/signin", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "unknown@raksha.ai", password: "randomPassword", accountType: "coordinator" })
  });
  const resUnknown = await signinPost(reqUnknown);
  assert.equal(resUnknown.status, 401, "Arbitrary @raksha.ai email must be rejected");

  // 2. Correct coordinator email with WRONG password -> 401
  const reqWrongPass = new Request("http://localhost:3000/api/auth/signin", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: coordEmail, password: "WrongCoordinatorPassword", accountType: "coordinator" })
  });
  const resWrongPass = await signinPost(reqWrongPass);
  assert.equal(resWrongPass.status, 401, "Wrong coordinator password must be rejected");

  // 3. Correct coordinator email with legitimate password -> 200 OK + coordinator role
  const reqValid = new Request("http://localhost:3000/api/auth/signin", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: coordEmail, password: coordPassword, accountType: "coordinator" })
  });
  const resValid = await signinPost(reqValid);
  assert.equal(resValid.status, 200);
  const validData = await resValid.json();
  assert.equal(validData.success, true);
  assert.equal(validData.role, "coordinator");
  assert.equal(validData.userId, "COORD-LEAD");
});

test("SEC-04: Patient registry access strictly isolated (cross-patient access prevented)", async () => {
  const db = await getDb();

  // Seed two distinct patients
  const patientA = {
    patientId: "RKSH-PATIENT-ALPHA",
    firstName: "Alpha",
    lastName: "Kumar",
    email: "alpha@patient.com",
    phone: "+919876500010",
    organizationId: "ORG-AUDIT",
    diagnosis: "Thalassemia Major",
    hospital: "Rainbow Hospital"
  };
  const patientB = {
    patientId: "RKSH-PATIENT-BETA",
    firstName: "Beta",
    lastName: "Verma",
    email: "beta@patient.com",
    phone: "+919876500020",
    organizationId: "ORG-AUDIT",
    diagnosis: "Thalassemia Intermedia",
    hospital: "Apollo Hospital"
  };

  await db.collection("patients").deleteMany({
    patientId: { $in: [patientA.patientId, patientB.patientId] }
  });
  await db.collection("patients").insertMany([patientA, patientB]);

  // Tokens
  const tokenPatientA = signJWT(
    { userId: patientA.patientId, email: patientA.email, phone: patientA.phone, role: "patient" },
    JWT_SECRET
  );
  const tokenCoordinator = signJWT(
    { userId: "COORD-AUDIT", email: "audit@raksha.ai", role: "coordinator", orgId: "ORG-AUDIT" },
    JWT_SECRET
  );
  const tokenDonor = signJWT(
    { userId: "DONOR-AUDIT", email: "donor@raksha.ai", role: "donor" },
    JWT_SECRET
  );

  // 1. Unauthenticated request -> 401 Unauthorized
  const reqUnauth = new Request("http://localhost:3000/api/patients");
  const resUnauth = await patientsGet(reqUnauth);
  assert.equal(resUnauth.status, 401);

  // 2. Donor role attempting to view patient registry -> 403 Forbidden
  const reqDonor = new Request("http://localhost:3000/api/patients", {
    headers: { Authorization: `Bearer ${tokenDonor}` }
  });
  const resDonor = await patientsGet(reqDonor);
  assert.equal(resDonor.status, 403);

  // 3. Patient A requests /api/patients -> MUST receive strictly Patient A's record
  const reqPatientA = new Request("http://localhost:3000/api/patients", {
    headers: { Authorization: `Bearer ${tokenPatientA}` }
  });
  const resPatientA = await patientsGet(reqPatientA);
  assert.equal(resPatientA.status, 200);
  const dataA = await resPatientA.json();
  assert.ok(Array.isArray(dataA));
  assert.equal(dataA.length, 1, "Patient must receive strictly 1 record (their own)");
  assert.equal(dataA[0].patientId, patientA.patientId);
  assert.equal(dataA[0].firstName, "Alpha");

  // Verify Patient B's data is NOT leaked to Patient A
  const hasPatientB = dataA.some((p) => p.patientId === patientB.patientId);
  assert.equal(hasPatientB, false, "Patient B data must NOT be exposed to Patient A");

  // 4. Patient A attempts to access Patient B via query param ?patientId=RKSH-PATIENT-BETA -> 403 Forbidden
  const reqTamper = new Request(`http://localhost:3000/api/patients?patientId=${patientB.patientId}`, {
    headers: { Authorization: `Bearer ${tokenPatientA}` }
  });
  const resTamper = await patientsGet(reqTamper);
  assert.equal(resTamper.status, 403, "Cross-patient query param tampering must be rejected with 403");

  // 5. Coordinator requests registry -> Can view all patients for transfusion bridge matching
  const reqCoord = new Request("http://localhost:3000/api/patients", {
    headers: { Authorization: `Bearer ${tokenCoordinator}` }
  });
  const resCoord = await patientsGet(reqCoord);
  assert.equal(resCoord.status, 200);
  const dataCoord = await resCoord.json();
  assert.ok(dataCoord.length >= 2, "Coordinator should be authorized to view patient registry");

  // 6. Coordinator filters by specific patientId -> 200 with targeted patient
  const reqCoordFilter = new Request(`http://localhost:3000/api/patients?patientId=${patientA.patientId}`, {
    headers: { Authorization: `Bearer ${tokenCoordinator}` }
  });
  const resCoordFilter = await patientsGet(reqCoordFilter);
  assert.equal(resCoordFilter.status, 200);
  const dataCoordFilter = await resCoordFilter.json();
  assert.equal(dataCoordFilter.length, 1);
  assert.equal(dataCoordFilter[0].patientId, patientA.patientId);
});

test("SEC-05: Donor registration eliminates plaintext password storage", async () => {
  const db = await getDb();
  const testPhone = "+919876599999";
  const customPassword = "CustomSecret#2026";

  await db.collection("donors").deleteOne({ phone: testPhone });

  const req = new Request("http://localhost:3000/api/donor/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      firstName: "Neha",
      lastName: "Gupta",
      phone: testPhone,
      email: "neha.gupta@example.com",
      password: customPassword,
      bloodType: "O+",
      city: "Hyderabad",
      hasConditions: "no",
      donationHistoryType: "FIRST_TIME"
    })
  });

  const res = await registerDonorPost(req);
  assert.equal(res.status, 200);
  const resData = await res.json();
  assert.equal(resData.success, true);
  assert.ok(resData.donorId);

  // Inspect the actual persisted document in MongoDB
  const savedDoc = await db.collection("donors").findOne({ phone: testPhone });
  assert.ok(savedDoc, "Donor document must be saved in database");

  // SEC-05 CRITICAL ASSERTION: Plaintext password property must NOT exist in document
  assert.equal(savedDoc.password, undefined, "Plaintext password must NOT be stored in database document!");

  // passwordHash must be securely generated and valid
  assert.ok(savedDoc.passwordHash, "passwordHash must be present");
  assert.ok(savedDoc.passwordHash.startsWith("scrypt$"), "passwordHash must be a valid scrypt hash");

  // Password must verify against customPassword and reject wrong password
  const matchesCorrect = await verifyPassword(customPassword, savedDoc.passwordHash);
  assert.equal(matchesCorrect, true, "Saved hash must verify with the chosen password");

  const matchesWrong = await verifyPassword("WrongPassword123", savedDoc.passwordHash);
  assert.equal(matchesWrong, false, "Saved hash must reject wrong password");

  // Cleanup test donor
  await db.collection("donors").deleteOne({ phone: testPhone });
});
