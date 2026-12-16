import test from "node:test";
import assert from "node:assert/strict";
import {
  verifyJWT,
  signJWT,
  verifyAuth,
  authorizeRequest,
  authorizeCoordinator,
  authorizeBloodCentre,
  authorizeLab,
  authorizeStaff,
  authorizeScopedStaff,
  hashPasswordSync,
  JWT_SECRET,
} from "../lib/auth.ts";
import { getPersistentDb } from "../lib/mongodb.ts";
import { POST as signinPost } from "../app/api/auth/signin/route.ts";
import { GET as authMeGet } from "../app/api/auth/me/route.ts";
import { POST as donorRegisterPost } from "../app/api/donor/register/route.ts";

test("1. Missing token returns 401 Unauthorized", async () => {
  const req = new Request("http://localhost:3000/api/console/donors");
  const auth = await authorizeCoordinator(req);
  assert.ok(auth.errorResponse, "Expected error response for missing token");
  assert.equal(auth.errorResponse.status, 401);
  const data = await auth.errorResponse.json();
  assert.equal(data.success, false);
  assert.equal(data.code, "missing_token");
});

test("2. Invalid token signature returns 401 Unauthorized", async () => {
  const forgedToken = signJWT(
    { userId: "attacker", role: "coordinator" },
    "wrong_secret_key"
  );
  const req = new Request("http://localhost:3000/api/console/donors", {
    headers: { Authorization: `Bearer ${forgedToken}` },
  });
  const auth = await authorizeCoordinator(req);
  assert.ok(auth.errorResponse, "Expected error response for forged signature");
  assert.equal(auth.errorResponse.status, 401);
  const data = await auth.errorResponse.json();
  assert.equal(data.code, "invalid_token");
});

test("3. Expired token returns 401 Unauthorized", async () => {
  const expiredToken = signJWT(
    { userId: "coord-1", role: "coordinator" },
    JWT_SECRET,
    -100 // expired 100 seconds ago
  );
  const req = new Request("http://localhost:3000/api/console/donors", {
    headers: { Cookie: `raksha_token=${expiredToken}` },
  });
  const auth = await authorizeCoordinator(req);
  assert.ok(auth.errorResponse, "Expected error response for expired token");
  assert.equal(auth.errorResponse.status, 401);
  const data = await auth.errorResponse.json();
  assert.equal(data.code, "expired_token");
});

test("4. Valid non-coordinator token on coordinator-only route returns 403 Forbidden", async () => {
  // Donor role attempting to access coordinator route
  const donorToken = signJWT(
    { userId: "donor-1", email: "donor@example.com", role: "donor" },
    JWT_SECRET
  );
  const req1 = new Request("http://localhost:3000/api/console/donors", {
    headers: { Authorization: `Bearer ${donorToken}` },
  });
  const auth1 = await authorizeCoordinator(req1);
  assert.ok(auth1.errorResponse, "Expected 403 for donor accessing coordinator route");
  assert.equal(auth1.errorResponse.status, 403);
  const data1 = await auth1.errorResponse.json();
  assert.equal(data1.code, "forbidden");

  // Patient role attempting to access coordinator route
  const patientToken = signJWT(
    { userId: "patient-1", email: "patient@example.com", role: "patient" },
    JWT_SECRET
  );
  const req2 = new Request("http://localhost:3000/api/console/donors", {
    headers: { Cookie: `raksha_token=${patientToken}` },
  });
  const auth2 = await authorizeCoordinator(req2);
  assert.ok(auth2.errorResponse, "Expected 403 for patient accessing coordinator route");
  assert.equal(auth2.errorResponse.status, 403);
});

test("5. Valid coordinator token on coordinator route is allowed", async () => {
  const coordinatorToken = signJWT(
    {
      userId: "COORD-ADMIN",
      email: "admin@raksha.ai",
      role: "coordinator",
      name: "ADMIN",
    },
    JWT_SECRET
  );
  const req = new Request("http://localhost:3000/api/console/donors", {
    headers: { Cookie: `raksha_token=${coordinatorToken}` },
  });
  const auth = await authorizeCoordinator(req);
  assert.equal(auth.errorResponse, undefined);
  assert.ok(auth.user, "Expected authorized user object");
  assert.equal(auth.user.role, "coordinator");
  assert.equal(auth.user.email, "admin@raksha.ai");
});

test("6. Multi-role protected routes (patients/match) allow coordinator and patient but reject donor", async () => {
  const patientToken = signJWT(
    { userId: "pat-1", email: "pat@example.com", role: "patient" },
    JWT_SECRET
  );
  const donorToken = signJWT(
    { userId: "don-1", email: "don@example.com", role: "donor" },
    JWT_SECRET
  );
  const coordToken = signJWT(
    { userId: "coord-1", email: "c@raksha.ai", role: "coordinator" },
    JWT_SECRET
  );

  // Patient requesting patient route -> allowed
  const reqPat = new Request("http://localhost:3000/api/patients", {
    headers: { Authorization: `Bearer ${patientToken}` },
  });
  const authPat = await authorizeRequest(reqPat, ["coordinator", "patient"]);
  assert.equal(authPat.errorResponse, undefined);
  assert.equal(authPat.user.role, "patient");

  // Coordinator requesting patient route -> allowed
  const reqCoord = new Request("http://localhost:3000/api/patients", {
    headers: { Authorization: `Bearer ${coordToken}` },
  });
  const authCoord = await authorizeRequest(reqCoord, ["coordinator", "patient"]);
  assert.equal(authCoord.errorResponse, undefined);
  assert.equal(authCoord.user.role, "coordinator");

  // Donor requesting patient route -> 403 Forbidden
  const reqDonor = new Request("http://localhost:3000/api/patients", {
    headers: { Authorization: `Bearer ${donorToken}` },
  });
  const authDonor = await authorizeRequest(reqDonor, ["coordinator", "patient"]);
  assert.ok(authDonor.errorResponse);
  assert.equal(authDonor.errorResponse.status, 403);
});

test("7. Client-supplied role cannot bypass cryptographic verification", async () => {
  // Tampered payload claiming role: coordinator with forged body
  const validToken = signJWT({ userId: "donor-99", role: "donor" }, JWT_SECRET);
  const [header, body, signature] = validToken.split(".");
  // Attacker decodes body, changes role to coordinator, re-encodes with same signature
  const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  parsed.role = "coordinator";
  const tamperedBody = Buffer.from(JSON.stringify(parsed)).toString("base64url");
  const tamperedToken = `${header}.${tamperedBody}.${signature}`;

  const req = new Request("http://localhost:3000/api/console/donors", {
    headers: { Authorization: `Bearer ${tamperedToken}` },
  });
  const auth = await authorizeCoordinator(req);
  assert.ok(auth.errorResponse);
  assert.equal(auth.errorResponse.status, 401);
});

test("8. Valid blood_centre and lab roles authorize their own guards and are denied coordinator access (403)", async () => {
  const bloodCentreToken = signJWT(
    { userId: "BC-001", email: "bc@apollo.test", role: "blood_centre", organizationId: "ORG-APOLLO", siteId: "SITE-HYD" },
    JWT_SECRET
  );
  const labToken = signJWT(
    { userId: "LAB-001", email: "lab@apollo.test", role: "lab", organizationId: "ORG-APOLLO", siteId: "SITE-HYD" },
    JWT_SECRET
  );

  // Blood centre authorized on blood_centre and staff guards
  const bcReq = new Request("http://localhost:3000/api/blood-centre", {
    headers: { Authorization: `Bearer ${bloodCentreToken}` },
  });
  const bcAuth = await authorizeBloodCentre(bcReq);
  assert.equal(bcAuth.errorResponse, undefined);
  assert.equal(bcAuth.user.role, "blood_centre");
  assert.equal((await authorizeStaff(bcReq)).errorResponse, undefined);

  // Lab authorized on lab and staff guards
  const labReq = new Request("http://localhost:3000/api/lab", {
    headers: { Authorization: `Bearer ${labToken}` },
  });
  const labAuth = await authorizeLab(labReq);
  assert.equal(labAuth.errorResponse, undefined);
  assert.equal(labAuth.user.role, "lab");
  assert.equal((await authorizeStaff(labReq)).errorResponse, undefined);

  // Cross-role denials (403)
  assert.equal((await authorizeCoordinator(bcReq)).errorResponse?.status, 403);
  assert.equal((await authorizeCoordinator(labReq)).errorResponse?.status, 403);
  assert.equal((await authorizeLab(bcReq)).errorResponse?.status, 403);
  assert.equal((await authorizeBloodCentre(labReq)).errorResponse?.status, 403);

  // Non-staff roles cannot pass authorizeStaff
  const patientToken = signJWT({ userId: "PAT-1", role: "patient" }, JWT_SECRET);
  const patReq = new Request("http://localhost:3000/api/staff", {
    headers: { Authorization: `Bearer ${patientToken}` },
  });
  assert.equal((await authorizeStaff(patReq)).errorResponse?.status, 403);
});

test("9. Scoped staff authorization enforces organization and site boundaries and fails closed", async () => {
  const hydRecord = { requestId: "REQ-HYD-1", organizationId: "ORG-APOLLO", siteId: "SITE-HYD" };
  const blrRecord = { requestId: "REQ-BLR-1", organizationId: "ORG-APOLLO", siteId: "SITE-BLR" };
  const otherOrgRecord = { requestId: "REQ-OTHER-1", organizationId: "ORG-OTHER", siteId: "SITE-HYD" };
  const unscopedRecord = { requestId: "REQ-UNSCOPED-1" };

  const bcHydToken = signJWT(
    { userId: "BC-HYD", role: "blood_centre", organizationId: "ORG-APOLLO", siteId: "SITE-HYD" },
    JWT_SECRET
  );
  const labOrgToken = signJWT(
    { userId: "LAB-ORG", role: "lab", organizationId: "ORG-APOLLO" },
    JWT_SECRET
  );
  const unscopedLabToken = signJWT({ userId: "LAB-NONE", role: "lab" }, JWT_SECRET);

  const bcReq = new Request("http://localhost:3000/api/test", {
    headers: { Authorization: `Bearer ${bcHydToken}` },
  });
  const labOrgReq = new Request("http://localhost:3000/api/test", {
    headers: { Authorization: `Bearer ${labOrgToken}` },
  });
  const unscopedLabReq = new Request("http://localhost:3000/api/test", {
    headers: { Authorization: `Bearer ${unscopedLabToken}` },
  });

  // Same org & site -> allowed
  assert.equal((await authorizeScopedStaff(bcReq, ["blood_centre"], hydRecord)).errorResponse, undefined);
  // Cross-site -> denied (403)
  assert.equal((await authorizeScopedStaff(bcReq, ["blood_centre"], blrRecord)).errorResponse?.status, 403);
  // Cross-organization -> denied (403)
  assert.equal((await authorizeScopedStaff(bcReq, ["blood_centre"], otherOrgRecord)).errorResponse?.status, 403);
  assert.equal((await authorizeScopedStaff(labOrgReq, ["lab"], otherOrgRecord)).errorResponse?.status, 403);
  // Missing scope on staff or record -> fail closed (403)
  assert.equal((await authorizeScopedStaff(bcReq, ["blood_centre"], unscopedRecord)).errorResponse?.status, 403);
  assert.equal((await authorizeScopedStaff(unscopedLabReq, ["lab"], hydRecord)).errorResponse?.status, 403);
});

test("10. Missing or unsupported roles fail closed during JWT verification and auth", async () => {
  const unsupportedRoleToken = signJWT({ userId: "evil-1", role: "superuser" }, JWT_SECRET);
  const missingRoleToken = signJWT({ userId: "evil-2" }, JWT_SECRET);

  assert.throws(() => verifyJWT(unsupportedRoleToken, JWT_SECRET), /invalid_token/);
  assert.throws(() => verifyJWT(missingRoleToken, JWT_SECRET), /invalid_token/);

  const reqBad = new Request("http://localhost:3000/api/staff", {
    headers: { Authorization: `Bearer ${unsupportedRoleToken}` },
  });
  const authBad = await authorizeRequest(reqBad);
  assert.equal(authBad.errorResponse?.status, 401);
});

test("11. Staff signin preserves blood_centre/lab roles & scope, and registration prevents role escalation", async () => {
  const db = await getPersistentDb();
  const suffix = Date.now();
  const bcEmail = `bc.staff.${suffix}@apollo.test`;
  const labEmail = `lab.staff.${suffix}@apollo.test`;
  const password = "StrongStaffPassword123!";

  await db.collection("staff_users").insertMany([
    {
      staffId: `BC-${suffix}`,
      email: bcEmail,
      name: "Apollo Blood Centre",
      role: "blood_centre",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
      passwordHash: hashPasswordSync(password),
    },
    {
      staffId: `LAB-${suffix}`,
      email: labEmail,
      name: "Apollo Lab",
      role: "lab",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
      passwordHash: hashPasswordSync(password),
    },
  ]);

  // Valid blood_centre signin preserves role and scope in /api/auth/me
  const bcSigninRes = await signinPost(
    new Request("http://localhost:3000/api/auth/signin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ identifier: bcEmail, password, accountType: "blood_centre" }),
    })
  );
  assert.equal(bcSigninRes.status, 200);
  const bcSigninData = await bcSigninRes.json();
  assert.equal(bcSigninData.role, "blood_centre");
  assert.equal(bcSigninData.emailVerified, true);

  const bcCookie = (bcSigninRes.headers.get("set-cookie") || "").split(";")[0];
  const meRes = await authMeGet(
    new Request("http://localhost:3000/api/auth/me", { headers: { Cookie: bcCookie } })
  );
  assert.equal(meRes.status, 200);
  const meData = await meRes.json();
  assert.equal(meData.user.role, "blood_centre");
  assert.equal(meData.user.organizationId, "ORG-APOLLO");
  assert.equal(meData.user.siteId, "SITE-HYD");

  // Cannot escalate blood_centre credentials into coordinator or lab
  const escalateCoordRes = await signinPost(
    new Request("http://localhost:3000/api/auth/signin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ identifier: bcEmail, password, accountType: "coordinator" }),
    })
  );
  assert.equal(escalateCoordRes.status, 401);

  const escalateLabRes = await signinPost(
    new Request("http://localhost:3000/api/auth/signin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ identifier: bcEmail, password, accountType: "lab" }),
    })
  );
  assert.equal(escalateLabRes.status, 401);

  // Donor registration ignores any client-supplied privileged role
  const donorRegRes = await donorRegisterPost(
    new Request("http://localhost:3000/api/donor/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        firstName: "Test",
        lastName: "Donor",
        email: `escalate.donor.${suffix}@example.test`,
        phone: `+9198${String(suffix).slice(-8)}`,
        password,
        bloodType: "O+",
        dob: "1995-05-10",
        city: "Hyderabad",
        hasConditions: "no",
        donationHistoryType: "FIRST_TIME",
        role: "blood_centre",
        accountType: "coordinator",
      }),
    })
  );
  assert.equal(donorRegRes.status, 200);
  const donorRegData = await donorRegRes.json();
  assert.ok(donorRegData.donorId);
  const donorDoc = await db.collection("donors").findOne({ donorId: donorRegData.donorId });
  assert.equal(donorDoc?.role, undefined);

  // Signing in with the newly registered donor cannot escalate to blood_centre or coordinator
  const donorAsBcRes = await signinPost(
    new Request("http://localhost:3000/api/auth/signin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        identifier: `escalate.donor.${suffix}@example.test`,
        password,
        accountType: "blood_centre",
      }),
    })
  );
  assert.equal(donorAsBcRes.status, 401);

  const donorSigninRes = await signinPost(
    new Request("http://localhost:3000/api/auth/signin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        identifier: `escalate.donor.${suffix}@example.test`,
        password,
        accountType: "donor",
      }),
    })
  );
  assert.equal(donorSigninRes.status, 200);
  assert.equal((await donorSigninRes.json()).role, "donor");
});
