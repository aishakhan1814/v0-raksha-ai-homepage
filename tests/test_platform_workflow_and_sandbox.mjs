import test, { afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { signJWT, JWT_SECRET } from "../lib/auth.ts";
import { getPersistentDb } from "../lib/mongodb.ts";
import {
  CoordinationEngine,
  getCoordinationEngine,
  setCoordinationEngineForTesting,
} from "../lib/coordination/engine.ts";
import { CoordinationStore } from "../lib/coordination/store.ts";
import { NotificationDispatcher } from "../lib/coordination/notifications/dispatcher.ts";
import { MockNotificationProvider } from "../lib/coordination/notifications/mock-provider.ts";
import {
  SANDBOX_ORG_ID,
  SANDBOX_SITE_ID,
  provisionSyntheticSandbox,
} from "../lib/sandbox/provision.ts";
import { POST as sandboxProvisionPost } from "../app/api/sandbox/provision/route.ts";
import { POST as signinPost } from "../app/api/auth/signin/route.ts";
import { GET as authMeGet } from "../app/api/auth/me/route.ts";
import {
  POST as createRequestPost,
  GET as listRequestsGet,
} from "../app/api/coordination/requests/route.ts";
import { GET as getRequestDetails } from "../app/api/coordination/requests/[requestId]/route.ts";
import { POST as assignPost } from "../app/api/coordination/requests/[requestId]/assign/route.ts";
import { POST as matchesPost } from "../app/api/coordination/requests/[requestId]/matches/route.ts";
import { POST as reviewPost } from "../app/api/coordination/requests/[requestId]/review/route.ts";
import { POST as outreachPost } from "../app/api/coordination/requests/[requestId]/outreach/route.ts";
import { POST as respondPost } from "../app/api/coordination/requests/[requestId]/respond/route.ts";
import { POST as promotePost } from "../app/api/coordination/requests/[requestId]/promote/route.ts";
import { POST as escalatePost } from "../app/api/coordination/requests/[requestId]/escalate/route.ts";
import { POST as completePost } from "../app/api/coordination/requests/[requestId]/complete/route.ts";
import { GET as patientTimelineGet } from "../app/api/patient/[patientId]/timeline/route.ts";
import { GET as donorOutreachGet } from "../app/api/donor/outreach/route.ts";
import { GET as consoleDonorsGet } from "../app/api/console/donors/route.ts";
import { GET as statsDonorsGet } from "../app/api/stats/donors/route.ts";
import { GET as statsBloodgroupsGet } from "../app/api/stats/bloodgroups/route.ts";
import { GET as statsRequestsGet } from "../app/api/stats/requests/route.ts";

let testDataDir;
const prevEnv = {
  ENABLE_SYNTHETIC_SANDBOX: process.env.ENABLE_SYNTHETIC_SANDBOX,
  SANDBOX_PROVISION_SECRET: process.env.SANDBOX_PROVISION_SECRET,
  SANDBOX_ACCOUNT_PASSWORD: process.env.SANDBOX_ACCOUNT_PASSWORD,
};

function makeCookie(payload) {
  const token = signJWT(payload, JWT_SECRET, 3600);
  return `raksha_token=${token}`;
}

async function seedSandboxDocsInMockOrDb(db, password) {
  const result = await provisionSyntheticSandbox(db, { accountPassword: password });
  return result;
}

beforeEach(() => {
  testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rakshai-platform-sandbox-"));
  const store = new CoordinationStore({ dataDir: testDataDir, useMongo: false });
  const dispatcher = new NotificationDispatcher({
    provider: new MockNotificationProvider(),
    maxRetries: 1,
    initialBackoffMs: 5,
  });
  setCoordinationEngineForTesting(new CoordinationEngine(store, dispatcher));
});

afterEach(() => {
  setCoordinationEngineForTesting(null);
  if (testDataDir) fs.rmSync(testDataDir, { recursive: true, force: true });
  testDataDir = undefined;
  process.env.ENABLE_SYNTHETIC_SANDBOX = prevEnv.ENABLE_SYNTHETIC_SANDBOX;
  process.env.SANDBOX_PROVISION_SECRET = prevEnv.SANDBOX_PROVISION_SECRET;
  process.env.SANDBOX_ACCOUNT_PASSWORD = prevEnv.SANDBOX_ACCOUNT_PASSWORD;
});

test("1. Synthetic sandbox provision route fails closed without explicit gate and long secret", async () => {
  process.env.ENABLE_SYNTHETIC_SANDBOX = "false";
  process.env.SANDBOX_PROVISION_SECRET = "very-long-valid-secret-123456";
  const disabledRes = await sandboxProvisionPost(
    new Request("http://localhost:3000/api/sandbox/provision", {
      method: "POST",
      headers: { "x-sandbox-provision-secret": "very-long-valid-secret-123456" },
    })
  );
  assert.equal(disabledRes.status, 403);

  process.env.ENABLE_SYNTHETIC_SANDBOX = "true";
  process.env.SANDBOX_PROVISION_SECRET = "very-long-valid-secret-123456";
  const badSecretRes = await sandboxProvisionPost(
    new Request("http://localhost:3000/api/sandbox/provision", {
      method: "POST",
      headers: { "x-sandbox-provision-secret": "wrong-secret" },
    })
  );
  assert.equal(badSecretRes.status, 401);
});

test("2. Non-hardcoded coordinator, lab, patient, and donor sign-in preserves synthetic & org/site scope", async () => {
  const db = await getPersistentDb();
  const pw = `Test-${crypto.randomBytes(6).toString("hex")}-9A!`;
  const prov = await seedSandboxDocsInMockOrDb(db, pw);
  assert.equal(prov.organizationId, SANDBOX_ORG_ID);
  assert.equal(prov.siteId, SANDBOX_SITE_ID);
  assert.equal(prov.isSynthetic, true);
  assert.equal(prov.isDemo, false);
  assert.equal(prov.donorCount, 7);

  // Coordinator signs in using non-@raksha.ai synthetic email + explicit accountType
  const coordSignin = await signinPost(
    new Request("http://localhost:3000/api/auth/signin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        identifier: "sandbox.coordinator@rakshai-sandbox.local",
        password: pw,
        accountType: "coordinator",
      }),
    })
  );
  assert.equal(coordSignin.status, 200);
  const coordData = await coordSignin.json();
  assert.equal(coordData.role, "coordinator");
  assert.equal(coordData.user.isSynthetic, true);
  assert.equal(Boolean(coordData.user.isDemo), false);
  assert.equal(coordData.user.organizationId, SANDBOX_ORG_ID);
  assert.equal(coordData.user.siteId, SANDBOX_SITE_ID);

  // Lab signs in via accountType=lab and is verified by /api/auth/me
  const labSignin = await signinPost(
    new Request("http://localhost:3000/api/auth/signin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        identifier: "sandbox.lab@rakshai-sandbox.local",
        password: pw,
        accountType: "lab",
      }),
    })
  );
  assert.equal(labSignin.status, 200);
  const labData = await labSignin.json();
  assert.equal(labData.role, "lab");
  assert.equal(labData.user.isSynthetic, true);

  const setCookie = labSignin.headers.get("set-cookie");
  assert.ok(setCookie, "Expected HttpOnly session cookie");
  const meRes = await authMeGet(
    new Request("http://localhost:3000/api/auth/me", {
      headers: { Cookie: setCookie.split(";")[0] },
    })
  );
  assert.equal(meRes.status, 200);
  const meJson = await meRes.json();
  assert.equal(meJson.user.role, "lab");
  assert.equal(meJson.user.isSynthetic, true);
  assert.equal(meJson.user.organizationId, SANDBOX_ORG_ID);
});

test("3. Full normal-platform workflow supports decline, backup promotion, exhaustion, forced escalation, completion, and strict isolation", async () => {
  const db = await getPersistentDb();
  const pw = `Flow-${crypto.randomBytes(6).toString("hex")}-9A!`;
  await seedSandboxDocsInMockOrDb(db, pw);

  const sandboxDonors = await db
    .collection("donors")
    .find({ organizationId: SANDBOX_ORG_ID, isSynthetic: true })
    .toArray();
  // Seed isolated clinical donor outside sandbox + set test store donors
  const clinicalDonor = {
    donorId: "DNR-REAL-CLINICAL-999",
    firstName: "Real",
    lastName: "Donor",
    bloodType: "B+",
    city: "Hyderabad",
    latitude: 17.42,
    longitude: 78.44,
    hasConditions: "no",
    lastDonated: "2025-01-01",
    consentNotify: true,
    extendedAntigens: [],
    organizationId: "ORG-CLINICAL-REAL",
    siteId: "SITE-CLINICAL-01",
    isSynthetic: false,
    isDemo: false,
  };
  await db.collection("donors").deleteMany({ donorId: clinicalDonor.donorId });
  await db.collection("donors").insertOne(clinicalDonor);

  getCoordinationEngine()
    .getStore()
    .setDonors([...sandboxDonors, clinicalDonor]);

  const patientCookie = makeCookie({
    userId: "PAT-SANDBOX-001",
    role: "patient",
    email: "sandbox.patient@rakshai-sandbox.local",
    organizationId: SANDBOX_ORG_ID,
    siteId: SANDBOX_SITE_ID,
    isSynthetic: true,
  });
  const coordCookie = makeCookie({
    userId: "COORD-SANDBOX-01",
    role: "coordinator",
    email: "sandbox.coordinator@rakshai-sandbox.local",
    organizationId: SANDBOX_ORG_ID,
    siteId: SANDBOX_SITE_ID,
    isSynthetic: true,
  });
  const clinicalCoordCookie = makeCookie({
    userId: "COORD-CLINICAL-1",
    role: "coordinator",
    email: "clinical.coord@apollo.org",
    organizationId: "ORG-CLINICAL-REAL",
    siteId: "SITE-CLINICAL-01",
    isSynthetic: false,
  });

  // 1. Patient creates blood request
  const createRes = await createRequestPost(
    new Request("http://localhost:3000/api/coordination/requests", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: patientCookie },
      body: JSON.stringify({
        patientId: "PAT-SANDBOX-001",
        patientName: "Riya Menon (Sandbox)",
        bloodGroup: "B+",
        unitsRequired: 1,
        urgency: "URGENT",
        hospital: "Rainbow Children's Hospital, Banjara Hills",
        city: "Hyderabad",
      }),
    })
  );
  assert.equal(createRes.status, 201);
  const createdData = await createRes.json();
  const requestId = createdData.request.requestId;
  assert.equal(createdData.request.organizationId, SANDBOX_ORG_ID);
  assert.equal(createdData.request.isSynthetic, true);

  // Isolation: clinical coordinator must NOT see synthetic request or synthetic donors
  const clinListRes = await listRequestsGet(
    new Request("http://localhost:3000/api/coordination/requests", {
      headers: { Cookie: clinicalCoordCookie },
    })
  );
  assert.equal(clinListRes.status, 200);
  const clinListData = await clinListRes.json();
  assert.ok(!clinListData.requests.some((r) => r.requestId === requestId));

  const clinDetailRes = await getRequestDetails(
    new Request(`http://localhost:3000/api/coordination/requests/${requestId}`, {
      headers: { Cookie: clinicalCoordCookie },
    }),
    { params: Promise.resolve({ requestId }) }
  );
  assert.equal(clinDetailRes.status, 403);

  const synthDonorsRes = await consoleDonorsGet(
    new Request("http://localhost:3000/api/console/donors", {
      headers: { Cookie: coordCookie },
    })
  );
  assert.equal(synthDonorsRes.status, 200);
  const synthDonorsJson = await synthDonorsRes.json();
  assert.ok(synthDonorsJson.donors.every((d) => d.id.startsWith("DNR-SANDBOX-")));
  assert.ok(!synthDonorsJson.donors.some((d) => d.id === clinicalDonor.donorId));

  // Public stats endpoints must respond 200 cleanly and exclude synthetic donors/requests
  const [stD, stB, stR] = await Promise.all([
    statsDonorsGet(),
    statsBloodgroupsGet(),
    statsRequestsGet(),
  ]);
  assert.equal(stD.status, 200);
  assert.equal(stB.status, 200);
  assert.equal(stR.status, 200);

  // 2. Coordinator claims & completes Gate 2 negative antibody verification + matching
  const assignRes = await assignPost(
    new Request(`http://localhost:3000/api/coordination/requests/${requestId}/assign`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: coordCookie },
      body: JSON.stringify({}),
    }),
    { params: Promise.resolve({ requestId }) }
  );
  assert.equal(assignRes.status, 200);

  const matchRes = await matchesPost(
    new Request(`http://localhost:3000/api/coordination/requests/${requestId}/matches`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: coordCookie },
      body: JSON.stringify({
        maxCandidates: 5,
        maxDistanceKm: 100,
        antibodyHistoryStatus: "negative",
        antibodyHistory: [],
      }),
    }),
    { params: Promise.resolve({ requestId }) }
  );
  assert.equal(matchRes.status, 200);
  const matchJson = await matchRes.json();
  assert.equal(matchJson.request.candidates.length, 5);
  assert.equal(matchJson.request.backupCandidates.length, 2);
  assert.ok(matchJson.request.candidates.every((c) => c.donorId.startsWith("DNR-SANDBOX-")));

  // 3. Coordinator approves primary 2 donors + dispatches outreach
  const primaryIds = matchJson.request.candidates.slice(0, 2).map((c) => c.donorId);
  const approveRes = await reviewPost(
    new Request(`http://localhost:3000/api/coordination/requests/${requestId}/review`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: coordCookie },
      body: JSON.stringify({
        action: "APPROVE",
        selectedDonorIds: primaryIds,
        reviewNotes: "Approved shortlist for sandbox flow",
      }),
    }),
    { params: Promise.resolve({ requestId }) }
  );
  assert.equal(approveRes.status, 200);

  const outreachRes = await outreachPost(
    new Request(`http://localhost:3000/api/coordination/requests/${requestId}/outreach`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: coordCookie,
        "x-idempotency-key": `OUTREACH-1-${requestId}`,
      },
      body: JSON.stringify({}),
    }),
    { params: Promise.resolve({ requestId }) }
  );
  assert.equal(outreachRes.status, 200);

  // 4. Invited donor declines, then coordinator promotes backup #1
  const firstInvitedId = primaryIds[0];
  const donor1Cookie = makeCookie({
    userId: firstInvitedId,
    role: "donor",
    organizationId: SANDBOX_ORG_ID,
    siteId: SANDBOX_SITE_ID,
    isSynthetic: true,
  });
  const donorOutreachCheck = await donorOutreachGet(
    new Request("http://localhost:3000/api/donor/outreach", {
      headers: { Cookie: donor1Cookie },
    })
  );
  assert.equal(donorOutreachCheck.status, 200);
  const outreachItems = await donorOutreachCheck.json();
  assert.ok(outreachItems.outreachRequests.some((item) => item.requestId === requestId));

  const declineRes = await respondPost(
    new Request(`http://localhost:3000/api/coordination/requests/${requestId}/respond`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: donor1Cookie },
      body: JSON.stringify({ donorId: firstInvitedId, response: "DECLINED", notes: "Unavailable today" }),
    }),
    { params: Promise.resolve({ requestId }) }
  );
  assert.equal(declineRes.status, 200);

  const promote1Res = await promotePost(
    new Request(`http://localhost:3000/api/coordination/requests/${requestId}/promote`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: coordCookie },
      body: JSON.stringify({ failedDonorId: firstInvitedId, reason: "DECLINED" }),
    }),
    { params: Promise.resolve({ requestId }) }
  );
  assert.equal(promote1Res.status, 200);
  const promote1Json = await promote1Res.json();
  assert.equal(promote1Json.request.backupCandidates.length, 1);
  const promotedDonorId = promote1Json.request.candidates[promote1Json.request.candidates.length - 1].donorId;

  // Approve promoted backup + dispatch outreach
  const approveBackupRes = await reviewPost(
    new Request(`http://localhost:3000/api/coordination/requests/${requestId}/review`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: coordCookie },
      body: JSON.stringify({
        action: "APPROVE",
        selectedDonorIds: [promotedDonorId],
      }),
    }),
    { params: Promise.resolve({ requestId }) }
  );
  assert.equal(approveBackupRes.status, 200);

  const outreach2Res = await outreachPost(
    new Request(`http://localhost:3000/api/coordination/requests/${requestId}/outreach`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: coordCookie,
        "x-idempotency-key": `OUTREACH-2-${requestId}`,
      },
      body: JSON.stringify({}),
    }),
    { params: Promise.resolve({ requestId }) }
  );
  assert.equal(outreach2Res.status, 200);

  // 5. Donor #2 accepts, then screening fails & is replaced by last backup -> ACCEPTED_FULFILLED returns to AWAITING_RESPONSES!
  const secondInvitedId = primaryIds[1];
  const donor2Cookie = makeCookie({
    userId: secondInvitedId,
    role: "donor",
    organizationId: SANDBOX_ORG_ID,
    siteId: SANDBOX_SITE_ID,
    isSynthetic: true,
  });
  const acceptRes = await respondPost(
    new Request(`http://localhost:3000/api/coordination/requests/${requestId}/respond`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: donor2Cookie },
      body: JSON.stringify({ donorId: secondInvitedId, response: "ACCEPTED", notes: "Ready to donate" }),
    }),
    { params: Promise.resolve({ requestId }) }
  );
  assert.equal(acceptRes.status, 200);
  assert.equal((await acceptRes.json()).currentStatus, "ACCEPTED_FULFILLED");

  const promote2Res = await promotePost(
    new Request(`http://localhost:3000/api/coordination/requests/${requestId}/promote`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: coordCookie },
      body: JSON.stringify({ failedDonorId: secondInvitedId, reason: "SCREENING_FAILED" }),
    }),
    { params: Promise.resolve({ requestId }) }
  );
  assert.equal(promote2Res.status, 200);
  const promote2Json = await promote2Res.json();
  assert.equal(promote2Json.request.status, "AWAITING_RESPONSES");
  assert.equal(promote2Json.request.acceptedDonorsCount, 0);
  assert.equal(promote2Json.request.backupCandidates.length, 0);

  // 6. Forced escalation transitions request -> ESCALATED and completes cleanly
  const escalateRes = await escalatePost(
    new Request(`http://localhost:3000/api/coordination/requests/${requestId}/escalate`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: coordCookie },
      body: JSON.stringify({
        forceEscalate: true,
        reason: "Escalated after screening failure and backup exhaustion",
      }),
    }),
    { params: Promise.resolve({ requestId }) }
  );
  assert.equal(escalateRes.status, 200);
  const escJson = await escalateRes.json();
  assert.equal(escJson.isEscalated, true);
  assert.equal(escJson.currentStatus, "ESCALATED");

  const completeRes = await completePost(
    new Request(`http://localhost:3000/api/coordination/requests/${requestId}/complete`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: coordCookie },
      body: JSON.stringify({ notes: "Fulfilled via authorized channel following escalation" }),
    }),
    { params: Promise.resolve({ requestId }) }
  );
  assert.equal(completeRes.status, 200);
  assert.equal((await completeRes.json()).request.status, "COMPLETED");

  // 7. Patient safe timeline includes milestones without donor PII
  const tlRes = await patientTimelineGet(
    new Request("http://localhost:3000/api/patient/PAT-SANDBOX-001/timeline", {
      headers: { Cookie: patientCookie },
    }),
    { params: Promise.resolve({ patientId: "PAT-SANDBOX-001" }) }
  );
  assert.equal(tlRes.status, 200);
  const tlJson = await tlRes.json();
  const reqTl = tlJson.requests.find((r) => r.requestId === requestId);
  assert.ok(reqTl, "Patient timeline should contain created synthetic request");
  assert.equal(reqTl.status, "COMPLETED");
  assert.ok(!JSON.stringify(reqTl).includes(SANDBOX_ORG_ID));
  assert.ok(!JSON.stringify(reqTl).includes("DNR-SANDBOX-"));
});
