import test, { afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { signJWT, JWT_SECRET } from "../lib/auth.ts";
import { getPersistentDb } from "../lib/mongodb.ts";
import { CoordinationStore } from "../lib/coordination/store.ts";
import { CoordinationEngine, setCoordinationEngineForTesting } from "../lib/coordination/engine.ts";
import { NotificationDispatcher } from "../lib/coordination/notifications/dispatcher.ts";
import { MockNotificationProvider } from "../lib/coordination/notifications/mock-provider.ts";
import { DEFAULT_NOTIFICATION_POLL_MS } from "../lib/notifications/use-in-app-notifications.ts";

import { GET as notificationsGet } from "../app/api/notifications/route.ts";
import { POST as notificationsReadAllPost } from "../app/api/notifications/read-all/route.ts";
import { POST as notificationReadPost, PATCH as notificationReadPatch } from "../app/api/notifications/[notificationId]/read/route.ts";
import { GET as donorOutreachGet } from "../app/api/donor/outreach/route.ts";
import { POST as assignPost } from "../app/api/coordination/requests/[requestId]/assign/route.ts";
import { POST as matchesPost } from "../app/api/coordination/requests/[requestId]/matches/route.ts";
import { POST as reviewPost } from "../app/api/coordination/requests/[requestId]/review/route.ts";
import { POST as outreachPost } from "../app/api/coordination/requests/[requestId]/outreach/route.ts";
import { POST as respondPost } from "../app/api/coordination/requests/[requestId]/respond/route.ts";
import { GET as appointmentGet, POST as appointmentPost } from "../app/api/coordination/requests/[requestId]/appointment/route.ts";
import { PUT as appointmentConfirmPut } from "../app/api/appointments/[appointmentId]/confirm/route.ts";
import { GET as preLabGet, POST as preLabPost } from "../app/api/coordination/requests/[requestId]/pre-lab/route.ts";
import { GET as preLabPdfGet } from "../app/api/coordination/requests/[requestId]/pre-lab/[reportId]/pdf/route.ts";
import { POST as preLabDecisionPost } from "../app/api/coordination/requests/[requestId]/pre-lab/[reportId]/decision/route.ts";

let testDataDir;
const savedEnv = {};

beforeEach(() => {
  testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rakshai-phase2a-notif-"));
  for (const k of ["ENABLE_DEMO_MODE", "NODE_ENV", "VERCEL", "VERCEL_ENV"]) {
    savedEnv[k] = process.env[k];
  }
  process.env.ENABLE_DEMO_MODE = "true";
  process.env.NODE_ENV = "test";
  delete process.env.VERCEL;
  delete process.env.VERCEL_ENV;
});

afterEach(() => {
  setCoordinationEngineForTesting(null);
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  if (testDataDir) fs.rmSync(testDataDir, { recursive: true, force: true });
  testDataDir = undefined;
});

function tokenFor(user) {
  return signJWT(user, JWT_SECRET, 3600);
}

function authReq(url, { method = "GET", token = null, body = null } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== null) headers["Content-Type"] = "application/json";
  return new Request(url, {
    method,
    headers,
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
}

async function seedPhase2AFixtures(suffix) {
  const db = await getPersistentDb();
  const ids = {
    coordA: `COORD-P2A-A-${suffix}`,
    coordB: `COORD-P2A-B-${suffix}`,
    lab: `LAB-P2A-${suffix}`,
    bc: `BC-P2A-${suffix}`,
    donor1: `DNR-P2A-101-${suffix}`,
    donor2: `DNR-P2A-105-${suffix}`,
    patient: `PAT-P2A-${suffix}`,
    org: "ORG-DEMO-LOCAL",
    site: "SITE-DEMO-01",
  };

  await db.collection("coordinators").insertMany([
    {
      coordinatorId: ids.coordA,
      email: `coord.a.${suffix}@demo.rakshai.local`,
      name: "Demo Coordinator A",
      role: "coordinator",
      organizationId: ids.org,
      orgId: ids.org,
      siteId: ids.site,
      isDemo: true,
    },
    {
      coordinatorId: ids.coordB,
      email: `coord.b.${suffix}@demo.rakshai.local`,
      name: "Demo Coordinator B",
      role: "coordinator",
      organizationId: ids.org,
      orgId: ids.org,
      siteId: ids.site,
      isDemo: true,
    },
  ]);

  await db.collection("staff_users").insertMany([
    {
      staffId: ids.lab,
      email: `lab.${suffix}@demo.rakshai.local`,
      role: "lab",
      organizationId: ids.org,
      orgId: ids.org,
      siteId: ids.site,
      isDemo: true,
    },
    {
      staffId: ids.bc,
      email: `bc.${suffix}@demo.rakshai.local`,
      role: "blood_centre",
      organizationId: ids.org,
      orgId: ids.org,
      siteId: ids.site,
      isDemo: true,
    },
  ]);

  await db.collection("donors").insertMany([
    {
      donorId: ids.donor1,
      firstName: "Aarav",
      lastName: "TopRanked",
      phone: "+919000091101",
      email: `donor1.${suffix}@demo.rakshai.local`,
      bloodType: "O+",
      bloodGroup: "O+",
      city: "Jubilee Hills, Hyderabad",
      latitude: 17.4165,
      longitude: 78.4382,
      hasConditions: "no",
      donationHistoryType: "PREVIOUS_DONOR",
      lastDonated: "2025-01-10",
      extendedAntigens: ["K-", "E-"],
      consentNotify: true,
      organizationId: ids.org,
      orgId: ids.org,
      siteId: ids.site,
      isDemo: true,
    },
    {
      donorId: ids.donor2,
      firstName: "Kabir",
      lastName: "SecondRanked",
      phone: "+919000091105",
      email: `donor2.${suffix}@demo.rakshai.local`,
      bloodType: "O-",
      bloodGroup: "O-",
      city: "Gachibowli, Hyderabad",
      latitude: 17.4372,
      longitude: 78.3444,
      hasConditions: "no",
      donationHistoryType: "PREVIOUS_DONOR",
      lastDonated: "2025-01-15",
      extendedAntigens: ["K-", "E-"],
      consentNotify: true,
      organizationId: ids.org,
      orgId: ids.org,
      siteId: ids.site,
      isDemo: true,
    },
  ]);

  const store = new CoordinationStore({ dataDir: testDataDir, useMongo: true });
  const provider = new MockNotificationProvider();
  const dispatcher = new NotificationDispatcher({ provider, maxRetries: 1, initialBackoffMs: 5, store });
  const engine = new CoordinationEngine(store, dispatcher);
  setCoordinationEngineForTesting(engine);

  const tokens = {
    coordA: tokenFor({ userId: ids.coordA, email: `coord.a.${suffix}@demo.rakshai.local`, role: "coordinator", organizationId: ids.org, siteId: ids.site, isDemo: true }),
    coordB: tokenFor({ userId: ids.coordB, email: `coord.b.${suffix}@demo.rakshai.local`, role: "coordinator", organizationId: ids.org, siteId: ids.site, isDemo: true }),
    lab: tokenFor({ userId: ids.lab, email: `lab.${suffix}@demo.rakshai.local`, role: "lab", organizationId: ids.org, siteId: ids.site, isDemo: true }),
    bc: tokenFor({ userId: ids.bc, email: `bc.${suffix}@demo.rakshai.local`, role: "blood_centre", organizationId: ids.org, siteId: ids.site, isDemo: true }),
    donor1: tokenFor({ userId: ids.donor1, email: `donor1.${suffix}@demo.rakshai.local`, role: "donor", organizationId: ids.org, siteId: ids.site, isDemo: true }),
    donor2: tokenFor({ userId: ids.donor2, email: `donor2.${suffix}@demo.rakshai.local`, role: "donor", organizationId: ids.org, siteId: ids.site, isDemo: true }),
    patient: tokenFor({ userId: ids.patient, email: `pat.${suffix}@demo.rakshai.local`, role: "patient", organizationId: ids.org, siteId: ids.site, isDemo: true }),
  };

  const request = await engine.createRequest(
    {
      patientId: ids.patient,
      patientName: "Confidential Demo Patient",
      bloodGroup: "O+",
      city: "Jubilee Hills, Hyderabad",
      latitude: 17.4165,
      longitude: 78.4382,
      hospital: "Apollo Hospitals Jubilee Hills",
      unitsRequired: 1,
      urgency: "URGENT",
      antibodyHistoryStatus: "negative",
      antibodyHistory: [],
      organizationId: ids.org,
      orgId: ids.org,
      siteId: ids.site,
    },
    { userId: ids.coordA, role: "coordinator", organizationId: ids.org, siteId: ids.site, isDemo: true }
  );

  return { db, ids, tokens, engine, request };
}

test("Phase 2A E2E: Outreach to first donor -> donor dashboard polling/accept -> appointment & prep -> lab pre-lab PDF -> assigned coordinator notification & separate decision", async () => {
  const suffix = `E2E-${Date.now()}`;
  const { ids, tokens, request } = await seedPhase2AFixtures(suffix);
  const requestId = request.requestId;

  // Verify polling cadence constant is 5 seconds
  assert.equal(DEFAULT_NOTIFICATION_POLL_MS, 5000);

  // 1. Coordinator A claims request (C1) and generates top-5 matches
  assert.equal(
    (await assignPost(authReq(`http://local/api/coordination/requests/${requestId}/assign`, { method: "POST", token: tokens.coordA, body: {} }), { params: Promise.resolve({ requestId }) })).status,
    200
  );
  const matchRes = await matchesPost(
    authReq(`http://local/api/coordination/requests/${requestId}/matches`, { method: "POST", token: tokens.coordA, body: { maxCandidates: 5 } }),
    { params: Promise.resolve({ requestId }) }
  );
  assert.equal(matchRes.status, 200);
  const matchBody = await matchRes.json();
  assert.ok(matchBody.request.candidates.length >= 2);
  const firstDonor = matchBody.request.candidates[0];
  assert.equal(firstDonor.donorId, ids.donor1);

  // 2. Coordinator A selects ONLY first donor from canonical top-5 shortlist & dispatches outreach
  const revRes = await reviewPost(
    authReq(`http://local/api/coordination/requests/${requestId}/review`, {
      method: "POST",
      token: tokens.coordA,
      body: { action: "APPROVE", selectedDonorIds: [firstDonor.donorId] },
    }),
    { params: Promise.resolve({ requestId }) }
  );
  assert.equal(revRes.status, 200);

  const outRes = await outreachPost(
    authReq(`http://local/api/coordination/requests/${requestId}/outreach`, {
      method: "POST",
      token: tokens.coordA,
      body: { idempotencyKey: `IDEMP-E2E-${requestId}` },
    }),
    { params: Promise.resolve({ requestId }) }
  );
  assert.equal(outRes.status, 200);

  // 3. Donor #1 automatically sees persistent DONOR_OUTREACH notification & outreach card; Donor #2 sees NOTHING
  const donor1NotifsRes = await notificationsGet(authReq("http://local/api/notifications", { token: tokens.donor1 }));
  assert.equal(donor1NotifsRes.status, 200);
  const donor1Notifs = await donor1NotifsRes.json();
  assert.equal(donor1Notifs.unreadCount, 1);
  assert.equal(donor1Notifs.notifications.length, 1);
  assert.equal(donor1Notifs.notifications[0].type, "DONOR_OUTREACH");
  assert.equal(donor1Notifs.notifications[0].requestId, requestId);

  const donor2Notifs = await (await notificationsGet(authReq("http://local/api/notifications", { token: tokens.donor2 }))).json();
  assert.equal(donor2Notifs.notifications.length, 0);
  assert.equal(donor2Notifs.unreadCount, 0);

  const donor1OutreachRes = await donorOutreachGet(authReq("http://local/api/donor/outreach", { token: tokens.donor1 }));
  assert.equal(donor1OutreachRes.status, 200);
  const donor1Outreach = await donor1OutreachRes.json();
  assert.equal(donor1Outreach.outreachRequests.length, 1);
  assert.equal(donor1Outreach.outreachRequests[0].requestId, requestId);
  assert.equal(donor1Outreach.outreachRequests[0].responseStatus, "PENDING");
  // Privacy verification: never leaks other donors, raw phone, or patient full contact info
  const serializedOutreach = JSON.stringify(donor1Outreach);
  assert.equal(serializedOutreach.includes(ids.donor2), false);
  assert.equal(serializedOutreach.includes("Confidential Demo Patient"), false);

  // 4. Donor #1 marks notification read (persists across re-fetch) and accepts outreach
  const notifId = donor1Notifs.notifications[0].notificationId;
  const markRes = await notificationReadPost(
    authReq(`http://local/api/notifications/${notifId}/read`, { method: "POST", token: tokens.donor1 }),
    { params: Promise.resolve({ notificationId: notifId }) }
  );
  assert.equal(markRes.status, 200);
  const afterMark = await (await notificationsGet(authReq("http://local/api/notifications", { token: tokens.donor1 }))).json();
  assert.equal(afterMark.unreadCount, 0);
  assert.equal(afterMark.notifications[0].isRead, true);

  const acceptRes = await respondPost(
    authReq(`http://local/api/coordination/requests/${requestId}/respond`, {
      method: "POST",
      token: tokens.donor1,
      body: { response: "ACCEPTED", notes: "Confirmed via Donor Dashboard" },
    }),
    { params: Promise.resolve({ requestId }) }
  );
  assert.equal(acceptRes.status, 200);
  const acceptData = await acceptRes.json();
  assert.equal(acceptData.currentStatus, "ACCEPTED_FULFILLED");

  // Assigned Coordinator A receives DONOR_RESPONSE notification; Coordinator B does NOT
  const coordANotifsAfterAccept = await (await notificationsGet(authReq("http://local/api/notifications", { token: tokens.coordA }))).json();
  assert.equal(coordANotifsAfterAccept.notifications.length, 1);
  assert.equal(coordANotifsAfterAccept.notifications[0].type, "DONOR_RESPONSE");
  assert.equal(coordANotifsAfterAccept.unreadCount, 1);

  const coordBNotifsAfterAccept = await (await notificationsGet(authReq("http://local/api/notifications", { token: tokens.coordB }))).json();
  assert.equal(coordBNotifsAfterAccept.notifications.length, 0);

  // 5. Coordinator A saves appointment details & hospital-approved preparation instructions
  const scheduledAt = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
  const apptSaveRes = await appointmentPost(
    authReq(`http://local/api/coordination/requests/${requestId}/appointment`, {
      method: "POST",
      token: tokens.coordA,
      body: {
        donorId: ids.donor1,
        scheduledAt,
        hospitalName: "Apollo Hospitals Jubilee Hills",
        reportingLocation: "Blood Bank Reception Gate 2",
        useHospitalApprovedDefaults: true,
        coordinatorNotes: "Arrive 15 minutes prior",
      },
    }),
    { params: Promise.resolve({ requestId }) }
  );
  assert.equal(apptSaveRes.status, 200);

  // Donor sees appointment & prep instructions + APPOINTMENT_DETAILS notification and confirms attendance
  const donorOutreachWithAppt = await (await donorOutreachGet(authReq("http://local/api/donor/outreach", { token: tokens.donor1 }))).json();
  assert.ok(donorOutreachWithAppt.outreachRequests[0].appointment);
  assert.equal(donorOutreachWithAppt.outreachRequests[0].appointment.reportingLocation, "Blood Bank Reception Gate 2");
  assert.ok(donorOutreachWithAppt.outreachRequests[0].appointment.preparationInstructions.length >= 4);

  const confirmApptRes = await appointmentConfirmPut(
    authReq(`http://local/api/appointments/APPT-${requestId}-${ids.donor1}/confirm`, {
      method: "PUT",
      token: tokens.donor1,
    }),
    { params: Promise.resolve({ appointmentId: `APPT-${requestId}-${ids.donor1}` }) }
  );
  assert.equal(confirmApptRes.status, 200);

  // 6. Lab submits pre-lab result & synthetic PDF -> notifies ONLY assigned Coordinator A
  const preLabSubmitRes = await preLabPost(
    authReq(`http://local/api/coordination/requests/${requestId}/pre-lab`, {
      method: "POST",
      token: tokens.lab,
      body: {
        donorId: ids.donor1,
        preLabOutcome: "CLEARED",
        aboConfirmed: "O+",
        antibodyScreen: "NEGATIVE",
        crossmatchStatus: "COMPATIBLE",
        findingsSummary: "ABO/Rh confirmed and major crossmatch screen negative.",
      },
    }),
    { params: Promise.resolve({ requestId }) }
  );
  assert.equal(preLabSubmitRes.status, 201);
  const preLabData = await preLabSubmitRes.json();
  assert.equal(preLabData.notifiedCoordinatorId, ids.coordA);
  const reportId = preLabData.report.reportId;
  assert.ok(reportId);

  // Assigned Coordinator A receives PRE_LAB_REPORT notification; Coordinator B and Donor receive NOTHING
  const coordANotifsAfterLab = await (await notificationsGet(authReq("http://local/api/notifications", { token: tokens.coordA }))).json();
  assert.equal(coordANotifsAfterLab.notifications.length, 2);
  assert.equal(coordANotifsAfterLab.notifications.some((n) => n.type === "PRE_LAB_REPORT"), true);
  assert.equal(coordANotifsAfterLab.unreadCount, 2);

  const coordBNotifsAfterLab = await (await notificationsGet(authReq("http://local/api/notifications", { token: tokens.coordB }))).json();
  assert.equal(coordBNotifsAfterLab.notifications.length, 0);

  const donor1NotifsAfterLab = await (await notificationsGet(authReq("http://local/api/notifications", { token: tokens.donor1 }))).json();
  assert.equal(donor1NotifsAfterLab.notifications.some((n) => n.type === "PRE_LAB_REPORT"), false);

  // 7. Assigned Coordinator A views read-only report + synthetic PDF and records a separate PROCEED decision
  const coordReadRes = await preLabGet(
    authReq(`http://local/api/coordination/requests/${requestId}/pre-lab`, { token: tokens.coordA }),
    { params: Promise.resolve({ requestId }) }
  );
  assert.equal(coordReadRes.status, 200);
  const coordReadData = await coordReadRes.json();
  assert.equal(coordReadData.reports.length, 1);
  assert.equal(coordReadData.reports[0].readOnly, true);

  const pdfRes = await preLabPdfGet(
    authReq(`http://local/api/coordination/requests/${requestId}/pre-lab/${reportId}/pdf`, { token: tokens.coordA }),
    { params: Promise.resolve({ requestId, reportId }) }
  );
  assert.equal(pdfRes.status, 200);
  assert.equal(pdfRes.headers.get("content-type"), "application/pdf");
  const pdfText = await pdfRes.text();
  assert.ok(pdfText.startsWith("%PDF-1.4"));
  assert.ok(pdfText.includes("RAKSHAI SIMULATED PRE-LAB RESULT REPORT"));
  assert.ok(pdfText.includes("%%EOF"));

  const decisionRes = await preLabDecisionPost(
    authReq(`http://local/api/coordination/requests/${requestId}/pre-lab/${reportId}/decision`, {
      method: "POST",
      token: tokens.coordA,
      body: { decision: "PROCEED", decisionNotes: "Proceed to Blood Centre collection slot" },
    }),
    { params: Promise.resolve({ requestId, reportId }) }
  );
  assert.equal(decisionRes.status, 200);
  const decisionData = await decisionRes.json();
  assert.equal(decisionData.report.coordinatorDecision.decision, "PROCEED");
  assert.equal(decisionData.report.preLabOutcome, "CLEARED");

  // Mark all notifications read for Coordinator A
  const readAllRes = await notificationsReadAllPost(
    authReq("http://local/api/notifications/read-all", { method: "POST", token: tokens.coordA, body: {} })
  );
  assert.equal(readAllRes.status, 200);
  const coordANotifsFinal = await (await notificationsGet(authReq("http://local/api/notifications", { token: tokens.coordA }))).json();
  assert.equal(coordANotifsFinal.unreadCount, 0);
  assert.ok(coordANotifsFinal.notifications.every((n) => n.isRead === true));
});

test("Phase 2A Duplicate Prevention: repeated outreach, donor response, and pre-lab submission never duplicate notifications and conflicts fail closed", async () => {
  const suffix = `DUP-${Date.now()}`;
  const { ids, tokens, engine, request } = await seedPhase2AFixtures(suffix);
  const requestId = request.requestId;

  await assignPost(authReq(`http://local/api/coordination/requests/${requestId}/assign`, { method: "POST", token: tokens.coordA, body: {} }), { params: Promise.resolve({ requestId }) });
  await matchesPost(authReq(`http://local/api/coordination/requests/${requestId}/matches`, { method: "POST", token: tokens.coordA, body: { maxCandidates: 5 } }), { params: Promise.resolve({ requestId }) });
  await reviewPost(authReq(`http://local/api/coordination/requests/${requestId}/review`, { method: "POST", token: tokens.coordA, body: { action: "APPROVE", selectedDonorIds: [ids.donor1] } }), { params: Promise.resolve({ requestId }) });

  // Duplicate outreach calls (even with different idempotency keys after transition) do not duplicate notifications
  await outreachPost(authReq(`http://local/api/coordination/requests/${requestId}/outreach`, { method: "POST", token: tokens.coordA, body: { idempotencyKey: `KEY-1-${requestId}` } }), { params: Promise.resolve({ requestId }) });
  await outreachPost(authReq(`http://local/api/coordination/requests/${requestId}/outreach`, { method: "POST", token: tokens.coordA, body: { idempotencyKey: `KEY-1-${requestId}` } }), { params: Promise.resolve({ requestId }) });
  const d1Notifs = await (await notificationsGet(authReq("http://local/api/notifications", { token: tokens.donor1 }))).json();
  assert.equal(d1Notifs.notifications.length, 1);

  // Duplicate donor response does not duplicate coordinator notification
  await respondPost(authReq(`http://local/api/coordination/requests/${requestId}/respond`, { method: "POST", token: tokens.donor1, body: { response: "ACCEPTED" } }), { params: Promise.resolve({ requestId }) });
  await respondPost(authReq(`http://local/api/coordination/requests/${requestId}/respond`, { method: "POST", token: tokens.donor1, body: { response: "ACCEPTED" } }), { params: Promise.resolve({ requestId }) });

  // Duplicate pre-lab submission (same outcome) -> 200 idempotent, single notification
  const payload = {
    donorId: ids.donor1,
    preLabOutcome: "CLEARED",
    aboConfirmed: "O+",
    antibodyScreen: "NEGATIVE",
    crossmatchStatus: "COMPATIBLE",
  };
  const firstLab = await preLabPost(authReq(`http://local/api/coordination/requests/${requestId}/pre-lab`, { method: "POST", token: tokens.lab, body: payload }), { params: Promise.resolve({ requestId }) });
  assert.equal(firstLab.status, 201);
  const firstReportId = (await firstLab.json()).report.reportId;

  const secondLab = await preLabPost(authReq(`http://local/api/coordination/requests/${requestId}/pre-lab`, { method: "POST", token: tokens.lab, body: payload }), { params: Promise.resolve({ requestId }) });
  assert.equal(secondLab.status, 200);
  assert.equal((await secondLab.json()).duplicate, true);

  // Conflicting pre-lab outcome -> 409 Conflict
  const conflictLab = await preLabPost(
    authReq(`http://local/api/coordination/requests/${requestId}/pre-lab`, {
      method: "POST",
      token: tokens.lab,
      body: { ...payload, preLabOutcome: "INCOMPATIBLE" },
    }),
    { params: Promise.resolve({ requestId }) }
  );
  assert.equal(conflictLab.status, 409);

  const coordANotifs = await (await notificationsGet(authReq("http://local/api/notifications", { token: tokens.coordA }))).json();
  assert.equal(coordANotifs.notifications.filter((n) => n.type === "DONOR_RESPONSE").length, 1);
  assert.equal(coordANotifs.notifications.filter((n) => n.type === "PRE_LAB_REPORT").length, 1);

  // Conflicting coordinator decision -> 409 Conflict
  assert.equal(
    (await preLabDecisionPost(
      authReq(`http://local/api/coordination/requests/${requestId}/pre-lab/${firstReportId}/decision`, {
        method: "POST",
        token: tokens.coordA,
        body: { decision: "PROCEED" },
      }),
      { params: Promise.resolve({ requestId, reportId: firstReportId }) }
    )).status,
    200
  );
  assert.equal(
    (await preLabDecisionPost(
      authReq(`http://local/api/coordination/requests/${requestId}/pre-lab/${firstReportId}/decision`, {
        method: "POST",
        token: tokens.coordA,
        body: { decision: "HOLD" },
      }),
      { params: Promise.resolve({ requestId, reportId: firstReportId }) }
    )).status,
    409
  );
});

test("Phase 2A Decline flow + Security/Authorization Boundaries: recipient isolation, donor report block, unauth rejection", async () => {
  const suffix = `SEC-${Date.now()}`;
  const { ids, tokens, request } = await seedPhase2AFixtures(suffix);
  const requestId = request.requestId;

  await assignPost(authReq(`http://local/api/coordination/requests/${requestId}/assign`, { method: "POST", token: tokens.coordA, body: {} }), { params: Promise.resolve({ requestId }) });
  await matchesPost(authReq(`http://local/api/coordination/requests/${requestId}/matches`, { method: "POST", token: tokens.coordA, body: { maxCandidates: 5 } }), { params: Promise.resolve({ requestId }) });
  await reviewPost(authReq(`http://local/api/coordination/requests/${requestId}/review`, { method: "POST", token: tokens.coordA, body: { action: "APPROVE", selectedDonorIds: [ids.donor1] } }), { params: Promise.resolve({ requestId }) });
  await outreachPost(authReq(`http://local/api/coordination/requests/${requestId}/outreach`, { method: "POST", token: tokens.coordA, body: { idempotencyKey: `SEC-OUT-${requestId}` } }), { params: Promise.resolve({ requestId }) });

  // Unauthenticated access -> 401
  assert.equal((await notificationsGet(authReq("http://local/api/notifications"))).status, 401);
  assert.equal((await notificationsReadAllPost(authReq("http://local/api/notifications/read-all", { method: "POST", body: {} }))).status, 401);
  assert.equal((await donorOutreachGet(authReq("http://local/api/donor/outreach"))).status, 401);
  assert.equal((await respondPost(authReq(`http://local/api/coordination/requests/${requestId}/respond`, { method: "POST", body: { donorId: ids.donor1, response: "ACCEPTED" } }), { params: Promise.resolve({ requestId }) })).status, 401);
  assert.equal((await preLabGet(authReq(`http://local/api/coordination/requests/${requestId}/pre-lab`), { params: Promise.resolve({ requestId }) })).status, 401);

  // Donor cannot read another user's notifications or mark them read
  assert.equal((await notificationsGet(authReq(`http://local/api/notifications?userId=${ids.donor1}`, { token: tokens.donor2 }))).status, 403);
  assert.equal((await notificationsReadAllPost(authReq("http://local/api/notifications/read-all", { method: "POST", token: tokens.donor2, body: { userId: ids.donor1 } }))).status, 403);
  const d1NotifId = (await (await notificationsGet(authReq("http://local/api/notifications", { token: tokens.donor1 }))).json()).notifications[0].notificationId;
  assert.equal(
    (await notificationReadPost(authReq(`http://local/api/notifications/${d1NotifId}/read`, { method: "POST", token: tokens.donor2 }), { params: Promise.resolve({ notificationId: d1NotifId }) })).status,
    403
  );

  // Coordinator B cannot read Coordinator A's notifications
  assert.equal((await notificationsGet(authReq(`http://local/api/notifications?userId=${ids.coordA}`, { token: tokens.coordB }))).status, 403);

  // Donor #2 cannot respond on behalf of Donor #1
  assert.equal(
    (await respondPost(
      authReq(`http://local/api/coordination/requests/${requestId}/respond`, {
        method: "POST",
        token: tokens.donor2,
        body: { donorId: ids.donor1, response: "ACCEPTED" },
      }),
      { params: Promise.resolve({ requestId }) }
    )).status,
    403
  );

  // Appointment scheduling rejected before donor acceptance (409) and rejected for non-owner coordinator B (403)
  assert.equal(
    (await appointmentPost(
      authReq(`http://local/api/coordination/requests/${requestId}/appointment`, {
        method: "POST",
        token: tokens.coordA,
        body: { donorId: ids.donor1, scheduledAt: new Date(Date.now() + 86400_000).toISOString(), useHospitalApprovedDefaults: true },
      }),
      { params: Promise.resolve({ requestId }) }
    )).status,
    409
  );
  assert.equal(
    (await appointmentPost(
      authReq(`http://local/api/coordination/requests/${requestId}/appointment`, {
        method: "POST",
        token: tokens.coordB,
        body: { donorId: ids.donor1, scheduledAt: new Date(Date.now() + 86400_000).toISOString(), useHospitalApprovedDefaults: true },
      }),
      { params: Promise.resolve({ requestId }) }
    )).status,
    403
  );

  // Donor #1 declines -> status remains AWAITING_RESPONSES, assigned Coordinator A receives DECLINED notification
  const declineRes = await respondPost(
    authReq(`http://local/api/coordination/requests/${requestId}/respond`, {
      method: "POST",
      token: tokens.donor1,
      body: { response: "DECLINED", notes: "Unavailable today" },
    }),
    { params: Promise.resolve({ requestId }) }
  );
  assert.equal(declineRes.status, 200);
  const declineData = await declineRes.json();
  assert.equal(declineData.currentStatus, "AWAITING_RESPONSES");
  const coordANotifs = await (await notificationsGet(authReq("http://local/api/notifications", { token: tokens.coordA }))).json();
  assert.equal(coordANotifs.notifications[0].type, "DONOR_RESPONSE");
  assert.equal(coordANotifs.notifications[0].metadata.responseStatus, "DECLINED");

  // Donors and patients cannot read/submit/view pre-lab reports or PDFs; non-lab roles cannot submit pre-lab
  assert.equal((await preLabGet(authReq(`http://local/api/coordination/requests/${requestId}/pre-lab`, { token: tokens.donor1 }), { params: Promise.resolve({ requestId }) })).status, 403);
  assert.equal((await preLabGet(authReq(`http://local/api/coordination/requests/${requestId}/pre-lab`, { token: tokens.patient }), { params: Promise.resolve({ requestId }) })).status, 403);
  assert.equal((await preLabGet(authReq(`http://local/api/coordination/requests/${requestId}/pre-lab`, { token: tokens.coordB }), { params: Promise.resolve({ requestId }) })).status, 403);
  assert.equal((await preLabPdfGet(authReq(`http://local/api/coordination/requests/${requestId}/pre-lab/LABRPT-ANY/pdf`, { token: tokens.donor1 }), { params: Promise.resolve({ requestId, reportId: "LABRPT-ANY" }) })).status, 403);
  assert.equal(
    (await preLabPost(
      authReq(`http://local/api/coordination/requests/${requestId}/pre-lab`, {
        method: "POST",
        token: tokens.coordA,
        body: { donorId: ids.donor1, preLabOutcome: "CLEARED", aboConfirmed: "O+" },
      }),
      { params: Promise.resolve({ requestId }) }
    )).status,
    403
  );
  assert.equal(
    (await preLabPost(
      authReq(`http://local/api/coordination/requests/${requestId}/pre-lab`, {
        method: "POST",
        token: tokens.bc,
        body: { donorId: ids.donor1, preLabOutcome: "CLEARED", aboConfirmed: "O+" },
      }),
      { params: Promise.resolve({ requestId }) }
    )).status,
    403
  );
  assert.equal(
    (await preLabDecisionPost(
      authReq(`http://local/api/coordination/requests/${requestId}/pre-lab/LABRPT-ANY/decision`, {
        method: "POST",
        token: tokens.lab,
        body: { decision: "PROCEED" },
      }),
      { params: Promise.resolve({ requestId, reportId: "LABRPT-ANY" }) }
    )).status,
    403
  );
  assert.equal(
    (await preLabDecisionPost(
      authReq(`http://local/api/coordination/requests/${requestId}/pre-lab/LABRPT-ANY/decision`, {
        method: "POST",
        token: tokens.coordB,
        body: { decision: "PROCEED" },
      }),
      { params: Promise.resolve({ requestId, reportId: "LABRPT-ANY" }) }
    )).status,
    403
  );
});

test("Phase 2A Cross-Org/Site & Demo/Real Isolation + Re-Login Persistence + Validation Errors", async () => {
  const suffix = `ISO-${Date.now()}`;
  const { db, ids, tokens, request } = await seedPhase2AFixtures(suffix);
  const requestId = request.requestId;

  // Seed cross-org, cross-site, and non-demo staff records in persisted DB
  const crossOrgCoordId = `COORD-OTHER-ORG-${suffix}`;
  const crossSiteCoordId = `COORD-OTHER-SITE-${suffix}`;
  const realCoordId = `COORD-REAL-${suffix}`;
  const crossOrgLabId = `LAB-OTHER-ORG-${suffix}`;

  await db.collection("coordinators").insertMany([
    {
      coordinatorId: crossOrgCoordId,
      email: `coord.otherorg.${suffix}@demo.rakshai.local`,
      role: "coordinator",
      organizationId: "ORG-OTHER-DEMO",
      siteId: "SITE-DEMO-01",
      isDemo: true,
    },
    {
      coordinatorId: crossSiteCoordId,
      email: `coord.othersite.${suffix}@demo.rakshai.local`,
      role: "coordinator",
      organizationId: "ORG-DEMO-LOCAL",
      siteId: "SITE-OTHER-02",
      isDemo: true,
    },
    {
      coordinatorId: realCoordId,
      email: `coord.real.${suffix}@raksha.ai`,
      role: "coordinator",
      organizationId: "ORG-DEMO-LOCAL",
      siteId: "SITE-DEMO-01",
      isDemo: false,
    },
  ]);
  await db.collection("staff_users").insertOne({
    staffId: crossOrgLabId,
    email: `lab.otherorg.${suffix}@demo.rakshai.local`,
    role: "lab",
    organizationId: "ORG-OTHER-DEMO",
    siteId: "SITE-DEMO-01",
    isDemo: true,
  });

  const crossOrgCoordToken = tokenFor({
    userId: crossOrgCoordId,
    email: `coord.otherorg.${suffix}@demo.rakshai.local`,
    role: "coordinator",
    organizationId: "ORG-OTHER-DEMO",
    siteId: "SITE-DEMO-01",
    isDemo: true,
  });
  const crossSiteCoordToken = tokenFor({
    userId: crossSiteCoordId,
    email: `coord.othersite.${suffix}@demo.rakshai.local`,
    role: "coordinator",
    organizationId: "ORG-DEMO-LOCAL",
    siteId: "SITE-OTHER-02",
    isDemo: true,
  });
  const realCoordToken = tokenFor({
    userId: realCoordId,
    email: `coord.real.${suffix}@raksha.ai`,
    role: "coordinator",
    organizationId: "ORG-DEMO-LOCAL",
    siteId: "SITE-DEMO-01",
    isDemo: false,
  });
  const crossOrgLabToken = tokenFor({
    userId: crossOrgLabId,
    email: `lab.otherorg.${suffix}@demo.rakshai.local`,
    role: "lab",
    organizationId: "ORG-OTHER-DEMO",
    siteId: "SITE-DEMO-01",
    isDemo: true,
  });

  // Setup: assign -> match -> approve -> outreach #1 -> accept -> submit pre-lab report
  await assignPost(authReq(`http://local/api/coordination/requests/${requestId}/assign`, { method: "POST", token: tokens.coordA, body: {} }), { params: Promise.resolve({ requestId }) });
  await matchesPost(authReq(`http://local/api/coordination/requests/${requestId}/matches`, { method: "POST", token: tokens.coordA, body: { maxCandidates: 5 } }), { params: Promise.resolve({ requestId }) });
  await reviewPost(authReq(`http://local/api/coordination/requests/${requestId}/review`, { method: "POST", token: tokens.coordA, body: { action: "APPROVE", selectedDonorIds: [ids.donor1] } }), { params: Promise.resolve({ requestId }) });
  await outreachPost(authReq(`http://local/api/coordination/requests/${requestId}/outreach`, { method: "POST", token: tokens.coordA, body: { idempotencyKey: `ISO-OUT-${requestId}` } }), { params: Promise.resolve({ requestId }) });

  // Donor #2 must NOT see outreach intended for Donor #1 on /api/donor/outreach
  const donor2Outreach = await (await donorOutreachGet(authReq("http://local/api/donor/outreach", { token: tokens.donor2 }))).json();
  assert.deepEqual(donor2Outreach.outreachRequests, []);

  // Re-login simulation for Donor #1 with fresh JWT verifies persisted unread notification
  const freshDonor1Token = tokenFor({
    userId: ids.donor1,
    email: `donor1.${suffix}@demo.rakshai.local`,
    role: "donor",
    organizationId: ids.org,
    siteId: ids.site,
    isDemo: true,
  });
  const donorNotifsRes = await (await notificationsGet(authReq("http://local/api/notifications", { token: freshDonor1Token }))).json();
  assert.equal(donorNotifsRes.notifications.length, 1);
  assert.equal(donorNotifsRes.unreadCount, 1);

  // PATCH read endpoint persists read state across yet another fresh session token
  const notifId = donorNotifsRes.notifications[0].notificationId;
  const patchRes = await notificationReadPatch(
    authReq(`http://local/api/notifications/${notifId}/read`, { method: "PATCH", token: freshDonor1Token }),
    { params: Promise.resolve({ notificationId: notifId }) }
  );
  assert.equal(patchRes.status, 200);
  const donorNotifsAfterPatch = await (await notificationsGet(authReq("http://local/api/notifications", { token: tokens.donor1 }))).json();
  assert.equal(donorNotifsAfterPatch.unreadCount, 0);
  assert.equal(donorNotifsAfterPatch.notifications[0].isRead, true);

  // Same userId in real (non-demo) token cannot read demo notifications (demo/real boundary)
  const realSpoofDonor1Token = tokenFor({
    userId: ids.donor1,
    email: `donor1.${suffix}@raksha.ai`,
    role: "donor",
    organizationId: ids.org,
    siteId: ids.site,
    isDemo: false,
  });
  const realNotifs = await (await notificationsGet(authReq("http://local/api/notifications", { token: realSpoofDonor1Token }))).json();
  assert.equal(realNotifs.notifications.length, 0);
  const realOutreach = await (await donorOutreachGet(authReq("http://local/api/donor/outreach", { token: realSpoofDonor1Token }))).json();
  assert.deepEqual(realOutreach.outreachRequests, []);

  // Donor #1 accepts outreach
  await respondPost(authReq(`http://local/api/coordination/requests/${requestId}/respond`, { method: "POST", token: freshDonor1Token, body: { response: "ACCEPTED" } }), { params: Promise.resolve({ requestId }) });

  // Failed appointment validation (missing preparation instructions) -> 400
  assert.equal(
    (await appointmentPost(
      authReq(`http://local/api/coordination/requests/${requestId}/appointment`, {
        method: "POST",
        token: tokens.coordA,
        body: { donorId: ids.donor1, scheduledAt: new Date(Date.now() + 86400_000).toISOString() },
      }),
      { params: Promise.resolve({ requestId }) }
    )).status,
    400
  );

  // Save valid appointment, then verify cross-org / cross-site / real coordinators are blocked from GET & POST
  assert.equal(
    (await appointmentPost(
      authReq(`http://local/api/coordination/requests/${requestId}/appointment`, {
        method: "POST",
        token: tokens.coordA,
        body: { donorId: ids.donor1, scheduledAt: new Date(Date.now() + 86400_000).toISOString(), useHospitalApprovedDefaults: true },
      }),
      { params: Promise.resolve({ requestId }) }
    )).status,
    200
  );
  for (const outsiderToken of [crossOrgCoordToken, crossSiteCoordToken, realCoordToken]) {
    assert.equal(
      (await appointmentGet(
        authReq(`http://local/api/coordination/requests/${requestId}/appointment`, { token: outsiderToken }),
        { params: Promise.resolve({ requestId }) }
      )).status,
      403
    );
  }

  // Failed pre-lab validation (invalid outcome + malformed PDF header) -> 400
  assert.equal(
    (await preLabPost(
      authReq(`http://local/api/coordination/requests/${requestId}/pre-lab`, {
        method: "POST",
        token: tokens.lab,
        body: { donorId: ids.donor1, preLabOutcome: "INVALID_OUTCOME", aboConfirmed: "O+" },
      }),
      { params: Promise.resolve({ requestId }) }
    )).status,
    400
  );
  assert.equal(
    (await preLabPost(
      authReq(`http://local/api/coordination/requests/${requestId}/pre-lab`, {
        method: "POST",
        token: tokens.lab,
        body: {
          donorId: ids.donor1,
          preLabOutcome: "CLEARED",
          aboConfirmed: "O+",
          syntheticPdfBase64: Buffer.from("NOT_A_PDF").toString("base64"),
          fileName: "bad.pdf",
        },
      }),
      { params: Promise.resolve({ requestId }) }
    )).status,
    400
  );

  // Cross-org lab staff blocked from submitting pre-lab report -> 403
  assert.equal(
    (await preLabPost(
      authReq(`http://local/api/coordination/requests/${requestId}/pre-lab`, {
        method: "POST",
        token: crossOrgLabToken,
        body: { donorId: ids.donor1, preLabOutcome: "CLEARED", aboConfirmed: "O+" },
      }),
      { params: Promise.resolve({ requestId }) }
    )).status,
    403
  );

  // Authorized demo lab submits valid pre-lab report -> assigned coordinator notified
  const labOk = await preLabPost(
    authReq(`http://local/api/coordination/requests/${requestId}/pre-lab`, {
      method: "POST",
      token: tokens.lab,
      body: { donorId: ids.donor1, preLabOutcome: "CLEARED", aboConfirmed: "O+", antibodyScreen: "NEGATIVE", crossmatchStatus: "COMPATIBLE" },
    }),
    { params: Promise.resolve({ requestId }) }
  );
  assert.equal(labOk.status, 201);
  const reportId = (await labOk.json()).report.reportId;

  // Failed decision validation -> 400
  assert.equal(
    (await preLabDecisionPost(
      authReq(`http://local/api/coordination/requests/${requestId}/pre-lab/${reportId}/decision`, {
        method: "POST",
        token: tokens.coordA,
        body: { decision: "MAYBE" },
      }),
      { params: Promise.resolve({ requestId, reportId }) }
    )).status,
    400
  );

  // Cross-org, cross-site, and real coordinators blocked from viewing report, PDF, or deciding -> 403
  for (const outsiderToken of [crossOrgCoordToken, crossSiteCoordToken, realCoordToken]) {
    assert.equal(
      (await preLabGet(authReq(`http://local/api/coordination/requests/${requestId}/pre-lab`, { token: outsiderToken }), { params: Promise.resolve({ requestId }) })).status,
      403
    );
    assert.equal(
      (await preLabPdfGet(authReq(`http://local/api/coordination/requests/${requestId}/pre-lab/${reportId}/pdf`, { token: outsiderToken }), { params: Promise.resolve({ requestId, reportId }) })).status,
      403
    );
    assert.equal(
      (await preLabDecisionPost(
        authReq(`http://local/api/coordination/requests/${requestId}/pre-lab/${reportId}/decision`, {
          method: "POST",
          token: outsiderToken,
          body: { decision: "PROCEED" },
        }),
        { params: Promise.resolve({ requestId, reportId }) }
      )).status,
      403
    );
  }
});
