import { test } from "node:test";
import assert from "node:assert/strict";

import { getPersistentDb } from "../lib/mongodb.ts";
import {
  EMAIL_VERIFICATION_COLLECTION,
  createAndSendVerification,
  verifyEmailCode,
} from "../lib/email/verification.ts";
import {
  MockEmailProvider,
  UnconfiguredLiveEmailProvider,
  buildEmailProvider,
  getDefaultMockEmailProvider,
  isLiveEmailEnabled,
} from "../lib/email/provider.ts";
import { POST as bloodRequestPost } from "../app/api/blood/request/route.ts";
import { POST as verifyEmailPost } from "../app/api/auth/verify-email/route.ts";
import { POST as resendVerificationPost } from "../app/api/auth/resend-verification/route.ts";
import { GET as authMeGet } from "../app/api/auth/me/route.ts";
import { POST as signinPost } from "../app/api/auth/signin/route.ts";
import { signJWT, JWT_SECRET } from "../lib/auth.ts";

function jsonRequest(url, method, body, cookie) {
  return new Request(url, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { cookie } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

function extractCookie(response) {
  const setCookie = response.headers.get("set-cookie") || "";
  const match = setCookie.match(/raksha_token=([^;]+)/);
  return match ? `raksha_token=${match[1]}` : "";
}

test("1. Email provider defaults to MockEmailProvider and supports pluggable live flag", () => {
  const prev = process.env.ENABLE_LIVE_EMAIL;
  try {
    delete process.env.ENABLE_LIVE_EMAIL;
    assert.equal(isLiveEmailEnabled(), false);
    assert.ok(buildEmailProvider() instanceof MockEmailProvider);

    process.env.ENABLE_LIVE_EMAIL = "true";
    assert.equal(isLiveEmailEnabled(), true);
    assert.ok(buildEmailProvider() instanceof UnconfiguredLiveEmailProvider);
  } finally {
    if (prev === undefined) delete process.env.ENABLE_LIVE_EMAIL;
    else process.env.ENABLE_LIVE_EMAIL = prev;
  }
});

test("2. Patient signup creates unverified account, stores hashed code in email_verifications, and verifies end-to-end", async () => {
  const db = await getPersistentDb();
  const mockProvider = getDefaultMockEmailProvider();
  mockProvider.reset();

  const email = `verify.patient.${Date.now()}@example.test`;
  const phone = `+9198${Math.floor(10000000 + Math.random() * 89999999)}`;
  const password = "SecurePassword123!";

  const signupRes = await bloodRequestPost(
    jsonRequest("http://localhost/api/blood/request", "POST", {
      firstName: "Kavya",
      lastName: "Rao",
      phone,
      email,
      password,
      bloodGroup: "B+",
      address: "Jubilee Hills, Hyderabad",
      hospital: "Apollo Hospital",
      unitsRequired: 1,
      consent1: true,
      consent2: true,
    })
  );
  assert.equal(signupRes.status, 201);
  const signupData = await signupRes.json();
  assert.equal(signupData.success, true);
  assert.equal(signupData.user.emailVerified, false);
  assert.equal(signupData.emailVerification.required, true);
  assert.equal(signupData.emailVerification.verified, false);
  assert.match(signupData.emailVerification.devCode, /^\d{6}$/);

  const cookie = extractCookie(signupRes);
  assert.ok(cookie, "Expected auth cookie after signup");

  // Stored patient record starts unverified
  const patientDoc = await db.collection("patients").findOne({ email });
  assert.equal(patientDoc.emailVerified, false);
  assert.equal(patientDoc.emailVerifiedAt, null);

  // Stored verification record exists in email_verifications with hashed code (never plaintext)
  const verDoc = await db.collection(EMAIL_VERIFICATION_COLLECTION).findOne({ email });
  assert.ok(verDoc);
  assert.equal(verDoc.email, email);
  assert.equal(verDoc.attempts, 0);
  assert.equal(verDoc.verifiedAt, null);
  assert.notEqual(verDoc.codeHash, signupData.emailVerification.devCode);

  // Mock provider captured the delivery without sending a real email
  assert.equal(mockProvider.sentMessages.length, 1);
  assert.equal(mockProvider.sentMessages[0].email, email);
  assert.equal(mockProvider.sentMessages[0].code, signupData.emailVerification.devCode);

  // /api/auth/me reports emailVerified: false before verification
  const meBefore = await authMeGet(jsonRequest("http://localhost/api/auth/me", "GET", null, cookie));
  assert.equal(meBefore.status, 200);
  const meBeforeData = await meBefore.json();
  assert.equal(meBeforeData.user.emailVerified, false);

  // Submit invalid code -> rejected, account stays unverified, attempts incremented
  const badRes = await verifyEmailPost(
    jsonRequest("http://localhost/api/auth/verify-email", "POST", { email, code: "000000" })
  );
  assert.equal(badRes.status, 400);
  const badData = await badRes.json();
  assert.equal(badData.success, false);
  assert.equal(badData.attemptsRemaining, 4);

  const patientStillUnverified = await db.collection("patients").findOne({ email });
  assert.equal(patientStillUnverified.emailVerified, false);

  // Submit valid code -> succeeds and marks account verified
  const goodRes = await verifyEmailPost(
    jsonRequest("http://localhost/api/auth/verify-email", "POST", {
      email,
      code: signupData.emailVerification.devCode,
    })
  );
  assert.equal(goodRes.status, 200);
  const goodData = await goodRes.json();
  assert.equal(goodData.success, true);
  assert.equal(goodData.emailVerified, true);

  // /api/auth/me and /api/auth/signin now report emailVerified: true
  const meAfter = await authMeGet(jsonRequest("http://localhost/api/auth/me", "GET", null, cookie));
  assert.equal(meAfter.status, 200);
  const meAfterData = await meAfter.json();
  assert.equal(meAfterData.user.emailVerified, true);

  const signinRes = await signinPost(
    jsonRequest("http://localhost/api/auth/signin", "POST", {
      email,
      password,
      accountType: "patient",
    })
  );
  assert.equal(signinRes.status, 200);
  const signinData = await signinRes.json();
  assert.equal(signinData.emailVerified, true);
  assert.equal(signinData.user.emailVerified, true);
});

test("3. Expired verification code is rejected and account remains unverified", async () => {
  const db = await getPersistentDb();
  const email = `expired.${Date.now()}@example.test`;

  await db.collection("patients").insertOne({
    patientId: "PAT-EXP-001",
    email,
    emailVerified: false,
    emailVerifiedAt: null,
  });

  const created = await createAndSendVerification(db, {
    email,
    userId: "PAT-EXP-001",
    role: "patient",
    ttlMs: -1000, // already expired
  });

  const result = await verifyEmailCode(db, {
    email,
    code: created.devCode,
  });
  assert.equal(result.success, false);
  assert.equal(result.status, 400);
  assert.match(result.error, /expired/i);

  const patient = await db.collection("patients").findOne({ email });
  assert.equal(patient.emailVerified, false);
});

test("4. Exceeding max verification attempts locks out the code until resent", async () => {
  const db = await getPersistentDb();
  const email = `attempts.${Date.now()}@example.test`;

  await db.collection("patients").insertOne({
    patientId: "PAT-ATT-001",
    firstName: "Test",
    lastName: "Patient",
    email,
    emailVerified: false,
    emailVerifiedAt: null,
  });

  const created = await createAndSendVerification(db, {
    email,
    userId: "PAT-ATT-001",
    role: "patient",
    maxAttempts: 3,
  });

  for (let i = 0; i < 3; i++) {
    const wrong = await verifyEmailCode(db, { email, code: "999999" });
    assert.equal(wrong.success, false);
  }

  // Even the valid code must now be rejected because attempts are exhausted
  const lockedOut = await verifyEmailCode(db, { email, code: created.devCode });
  assert.equal(lockedOut.success, false);
  assert.equal(lockedOut.status, 429);

  // Resending resets attempts and issues a fresh code that succeeds
  const resendRes = await resendVerificationPost(
    jsonRequest("http://localhost/api/auth/resend-verification", "POST", { email })
  );
  assert.equal(resendRes.status, 200);
  const resendData = await resendRes.json();
  assert.equal(resendData.success, true);
  assert.match(resendData.devCode, /^\d{6}$/);

  const verifiedRes = await verifyEmailPost(
    jsonRequest("http://localhost/api/auth/verify-email", "POST", {
      email,
      code: resendData.devCode,
    })
  );
  assert.equal(verifiedRes.status, 200);
  const verifiedData = await verifiedRes.json();
  assert.equal(verifiedData.emailVerified, true);
});

test("5. Production mode never exposes devCode in verification creation response", async () => {
  const db = await getPersistentDb();
  const prevEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    const email = `prod.check.${Date.now()}@example.test`;
    const created = await createAndSendVerification(db, {
      email,
      userId: "PAT-PROD-001",
      role: "patient",
    });
    assert.equal(created.sent, true);
    assert.equal(created.devCode, undefined);
  } finally {
    process.env.NODE_ENV = prevEnv;
  }
});

test("6. Authenticated session cannot verify or resend verification for another user's email (403)", async () => {
  const db = await getPersistentDb();
  const suffix = Date.now();
  const userAEmail = `verif.usera.${suffix}@example.test`;
  const userBEmail = `verif.userb.${suffix}@example.test`;

  await db.collection("patients").insertMany([
    {
      patientId: `PAT-ISO-A-${suffix}`,
      firstName: "User",
      lastName: "A",
      email: userAEmail,
      emailVerified: false,
      emailVerifiedAt: null,
    },
    {
      patientId: `PAT-ISO-B-${suffix}`,
      firstName: "User",
      lastName: "B",
      email: userBEmail,
      emailVerified: false,
      emailVerifiedAt: null,
    },
  ]);

  const tokenA = await signJWT(
    {
      userId: `PAT-ISO-A-${suffix}`,
      role: "patient",
      email: userAEmail,
      name: "User A",
    },
    JWT_SECRET,
    3600
  );
  const cookieA = `raksha_token=${tokenA}`;

  const createdB = await createAndSendVerification(db, {
    email: userBEmail,
    userId: `PAT-ISO-B-${suffix}`,
    role: "patient",
  });

  // Cross-user verify attempt must be rejected with 403
  const crossVerifyRes = await verifyEmailPost(
    jsonRequest(
      "http://localhost/api/auth/verify-email",
      "POST",
      { email: userBEmail, code: createdB.devCode },
      cookieA
    )
  );
  assert.equal(crossVerifyRes.status, 403);

  // Cross-user resend attempt must be rejected with 403
  const crossResendRes = await resendVerificationPost(
    jsonRequest(
      "http://localhost/api/auth/resend-verification",
      "POST",
      { email: userBEmail },
      cookieA
    )
  );
  assert.equal(crossResendRes.status, 403);

  // User B must remain unverified
  const userBDoc = await db.collection("patients").findOne({ email: userBEmail });
  assert.equal(userBDoc.emailVerified, false);
});

test("7. Authenticated session can resend and verify its own email without specifying email in body", async () => {
  const db = await getPersistentDb();
  const suffix = Date.now();
  const donorEmail = `verif.self.donor.${suffix}@example.test`;

  await db.collection("donors").insertOne({
    donorId: `DNR-SELF-${suffix}`,
    name: "Self Donor",
    email: donorEmail,
    emailVerified: false,
    emailVerifiedAt: null,
  });

  const token = await signJWT(
    {
      userId: `DNR-SELF-${suffix}`,
      role: "donor",
      email: donorEmail,
      name: "Self Donor",
    },
    JWT_SECRET,
    3600
  );
  const cookie = `raksha_token=${token}`;

  // Resend omitting email binds to session email
  const resendRes = await resendVerificationPost(
    jsonRequest("http://localhost/api/auth/resend-verification", "POST", {}, cookie)
  );
  assert.equal(resendRes.status, 200);
  const resendData = await resendRes.json();
  assert.equal(resendData.success, true);
  assert.equal(resendData.email, donorEmail);
  assert.match(resendData.devCode, /^\d{6}$/);

  // Verify omitting email binds to session email
  const verifyRes = await verifyEmailPost(
    jsonRequest(
      "http://localhost/api/auth/verify-email",
      "POST",
      { code: resendData.devCode },
      cookie
    )
  );
  assert.equal(verifyRes.status, 200);
  const verifyData = await verifyRes.json();
  assert.equal(verifyData.success, true);
  assert.equal(verifyData.emailVerified, true);

  // /api/auth/me reflects updated verification state
  const meRes = await authMeGet(
    jsonRequest("http://localhost/api/auth/me", "GET", null, cookie)
  );
  assert.equal(meRes.status, 200);
  const meData = await meRes.json();
  assert.equal(meData.user.emailVerified, true);
});
