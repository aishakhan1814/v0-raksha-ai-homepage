import test from "node:test";
import assert from "node:assert/strict";
import { afterEach, beforeEach } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CoordinationEngine, setCoordinationEngineForTesting } from "../lib/coordination/engine.ts";
import { CoordinationStore } from "../lib/coordination/store.ts";
import { GET as getRequestDetailsRoute } from "../app/api/coordination/requests/[requestId]/route.ts";
import { GET as listRequestsRoute } from "../app/api/coordination/requests/route.ts";
import { POST as promoteBackupRoute } from "../app/api/coordination/requests/[requestId]/promote/route.ts";
import { POST as reviewRequestRoute } from "../app/api/coordination/requests/[requestId]/review/route.ts";
import { MockNotificationProvider } from "../lib/coordination/notifications/mock-provider.ts";
import { SnsCompatibleNotificationProvider } from "../lib/coordination/notifications/sns-provider.ts";
import { NotificationDispatcher } from "../lib/coordination/notifications/dispatcher.ts";
import { maskPhoneNumber } from "../lib/coordination/notifications/interface.ts";
import { signJWT, JWT_SECRET } from "../lib/auth.ts";

// Synthetic test donor pool
const SYNTHETIC_DONORS = [
  {
    donorId: "DNR-B-001",
    firstName: "Synthetic",
    lastName: "DonorOne",
    bloodType: "B+",
    city: "Hyderabad",
    phone: "+919876543215",
    hasConditions: "no",
    lastDonated: "2024-01-01", // > 90 days ago -> ACTIVE
    consentNotify: true,
    extendedAntigens: ["K-", "C+", "c+", "E-", "e+"]
  },
  {
    donorId: "DNR-O-002",
    firstName: "Synthetic",
    lastName: "DonorTwo",
    bloodType: "O+",
    city: "Hyderabad",
    phone: "+919876543211",
    hasConditions: "no",
    lastDonated: "2023-11-15", // > 90 days ago -> ACTIVE
    consentNotify: true,
    extendedAntigens: ["K-", "C-", "c+", "E-", "e+"]
  },
  {
    donorId: "DNR-A-003",
    firstName: "Synthetic",
    lastName: "DonorThree",
    bloodType: "A+", // Incompatible with B+
    city: "Hyderabad",
    phone: "+919876543212",
    hasConditions: "no",
    lastDonated: "2024-01-01",
    extendedAntigens: []
  },
  {
    donorId: "DNR-B-004-INELIGIBLE",
    firstName: "Synthetic",
    lastName: "DonorFour",
    bloodType: "B+",
    city: "Hyderabad",
    phone: "+919876543213",
    hasConditions: "yes", // Hard filter: Medical condition
    lastDonated: "2024-01-01",
    extendedAntigens: []
  },
  {
    donorId: "DNR-B-005-RECENT",
    firstName: "Synthetic",
    lastName: "DonorFive",
    bloodType: "B+",
    city: "Hyderabad",
    phone: "+919876543214",
    hasConditions: "no",
    lastDonated: new Date().toISOString(), // 0 days ago -> INACTIVE (<90 days)
    extendedAntigens: []
  }
];

let testDataDir;
beforeEach(() => {
  testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rakshai-donor-tests-"));
});
afterEach(() => {
  if (testDataDir) fs.rmSync(testDataDir, { recursive: true, force: true });
  testDataDir = undefined;
});

function createTestHarness() {
  const store = new CoordinationStore({ dataDir: testDataDir, useMongo: false });
  store.setDonors(SYNTHETIC_DONORS);
  const mockProvider = new MockNotificationProvider();
  const dispatcher = new NotificationDispatcher({
    provider: mockProvider,
    maxRetries: 3,
    initialBackoffMs: 10
  });
  const engine = new CoordinationEngine(store, dispatcher);
  return { store, mockProvider, dispatcher, engine };
}

const coordinatorActor = {
  userId: "coord-01",
  role: "coordinator",
  email: "coord@raksha.ai",
  organizationId: "ORG-TEST",
  siteId: "SITE-TEST",
};
const patientActor = {
  userId: "pat-01",
  role: "patient",
  email: "patient@raksha.ai",
  organizationId: "ORG-TEST",
  siteId: "SITE-TEST",
};
const donorActor = { userId: "donor-01", role: "donor", email: "donor@raksha.ai" };

test("1. Invalid blood request creation fails input validation safely", async () => {
  const { engine } = createTestHarness();

  // Missing required blood group
  await assert.rejects(
    async () => {
      await engine.createRequest(
        { patientId: "P-101", patientName: "Aarav", city: "Hyderabad", hospital: "Apollo" , antibodyHistoryStatus: "recorded", antibodyHistory: [] },
        patientActor
      );
    },
    /Missing required field: bloodGroup/
  );

  // Invalid blood group syntax
  await assert.rejects(
    async () => {
      await engine.createRequest(
        { patientId: "P-101", patientName: "Aarav", bloodGroup: "X-INVALID", city: "Hyderabad", hospital: "Apollo" , antibodyHistoryStatus: "recorded", antibodyHistory: [] },
        patientActor
      );
    },
    /Invalid blood group/
  );

  // Missing hospital
  await assert.rejects(
    async () => {
      await engine.createRequest(
        { patientId: "P-101", patientName: "Aarav", bloodGroup: "B+", city: "Hyderabad", hospital: "" , antibodyHistoryStatus: "recorded", antibodyHistory: [] },
        patientActor
      );
    },
    /Missing required field: hospital/
  );
});

test("2. Valid blood request creation initializes lifecycle state and audit event", async () => {
  const { engine } = createTestHarness();

  const req = await engine.createRequest(
    {
      patientId: "P-101",
      patientName: "Aarav Sharma",
      bloodGroup: "B+",
      city: "Hyderabad",
      hospital: "Rainbow Children's Hospital",
      unitsRequired: 2,
      urgency: "URGENT",
      diagnosis: "Beta-Thalassemia Major"
    },
    patientActor
  );

  assert.ok(req.requestId.startsWith("REQ-"));
  assert.equal(req.status, "CREATED");
  assert.equal(req.requiredDonors, 2);
  assert.equal(req.acceptedDonorsCount, 0);
  assert.equal(req.auditTrail.length, 1);
  assert.equal(req.auditTrail[0].action, "REQUEST_CREATED");
  assert.equal(req.auditTrail[0].actorRole, "patient");
});

test("3. Deterministic matching generates compatible candidates and filters ineligible donors", async () => {
  const { engine } = createTestHarness();

  const req = await engine.createRequest(
    {
      patientId: "P-101",
      patientName: "Aarav Sharma",
      bloodGroup: "B+",
      city: "Hyderabad",
      hospital: "Rainbow Hospital",
      unitsRequired: 1,
      antibodyHistoryStatus: "recorded", antibodyHistory: [],
    },
    patientActor
  );

  const matched = await engine.generateMatches(req.requestId, coordinatorActor);
  assert.equal(matched.status, "PENDING_COORDINATOR_REVIEW");
  assert.ok(matched.candidates.length > 0);

  // B+ patient can accept B+ and O+ donors
  const candidateIds = matched.candidates.map((c) => c.donorId);
  assert.ok(candidateIds.includes("DNR-B-001"), "Expected B+ donor DNR-B-001");
  assert.ok(candidateIds.includes("DNR-O-002"), "Expected O+ donor DNR-O-002");

  // Incompatible A+ donor must be excluded
  assert.ok(!candidateIds.includes("DNR-A-003"), "Incompatible A+ donor must be excluded");
  // Medical condition donor must be excluded
  assert.ok(!candidateIds.includes("DNR-B-004-INELIGIBLE"), "Ineligible donor must be excluded");
  // Recent donor (<90 days) must be excluded
  assert.ok(!candidateIds.includes("DNR-B-005-RECENT"), "Recent donor must be excluded (<90 days)");
});

test("newly registered donor with unknown eligibility data is not treated as a match", async () => {
  const { engine, store } = createTestHarness();
  const unmeasuredDonor = {
    donorId: "SYNTH-DONOR-UNKNOWN-ATTRIBUTES",
    firstName: "Synthetic", lastName: "Unmeasured", bloodType: "O+", city: "Hyderabad",
    phone: "+919000000093", hasConditions: null, lastDonated: null, extendedAntigens: null,
  };
  store.setDonors([...SYNTHETIC_DONORS, unmeasuredDonor]);
  const request = await engine.createRequest({
    patientId: "SYNTH-PATIENT-UNKNOWN-DATA", patientName: "Synthetic Patient", bloodGroup: "O+",
    city: "Hyderabad", hospital: "Synthetic Hospital", antibodyHistory: ["Kell"],
  }, patientActor);
  const result = await engine.generateMatches(request.requestId, coordinatorActor);
  assert.equal(result.candidates.some((candidate) => candidate.donorId === unmeasuredDonor.donorId), false);
});

test("4. Non-coordinator actor cannot approve candidates (coordinator-in-the-loop guard)", async () => {
  const { engine } = createTestHarness();

  const req = await engine.createRequest(
    { patientId: "P-101", patientName: "Aarav", bloodGroup: "B+", city: "Hyderabad", hospital: "Rainbow Hospital" , antibodyHistoryStatus: "recorded", antibodyHistory: [] },
    patientActor
  );
  await engine.generateMatches(req.requestId, coordinatorActor);

  // Attempt review by patient actor -> MUST FAIL
  await assert.rejects(
    async () => {
      await engine.coordinatorReview(req.requestId, "APPROVE", patientActor);
    },
    /Human coordinator authorization is strictly required/
  );

  // Attempt review by donor actor -> MUST FAIL
  await assert.rejects(
    async () => {
      await engine.coordinatorReview(req.requestId, "APPROVE", donorActor);
    },
    /Human coordinator authorization is strictly required/
  );
});

test("5. Coordinator rejection workflow transitions state and records reason", async () => {
  const { engine } = createTestHarness();

  const req = await engine.createRequest(
    { patientId: "P-101", patientName: "Aarav", bloodGroup: "B+", city: "Hyderabad", hospital: "Rainbow Hospital" , antibodyHistoryStatus: "recorded", antibodyHistory: [] },
    patientActor
  );
  await engine.generateMatches(req.requestId, coordinatorActor);

  const rejected = await engine.coordinatorReview(req.requestId, "REJECT", coordinatorActor, {
    rejectionReason: "Antibody history requires expanded Kell-negative search pool",
    coordinatorNotes: "Requested secondary search with extended antigen panel"
  });

  assert.equal(rejected.status, "COORDINATOR_REJECTED");
  const lastAudit = rejected.auditTrail[rejected.auditTrail.length - 1];
  assert.equal(lastAudit.action, "COORDINATOR_REJECTED");
  assert.equal(lastAudit.actorRole, "coordinator");
  assert.equal(lastAudit.reason, "Antibody history requires expanded Kell-negative search pool");
});

test("6. Coordinator approval workflow validates compatible selections", async () => {
  const { engine } = createTestHarness();

  const req = await engine.createRequest(
    { patientId: "P-101", patientName: "Aarav", bloodGroup: "B+", city: "Hyderabad", hospital: "Rainbow Hospital" , antibodyHistoryStatus: "recorded", antibodyHistory: [] },
    patientActor
  );
  await engine.generateMatches(req.requestId, coordinatorActor);

  const approved = await engine.coordinatorReview(req.requestId, "APPROVE", coordinatorActor, {
    selectedDonorIds: ["DNR-B-001", "DNR-O-002"],
    coordinatorNotes: "Verified clinical compatibility; approved 2 primary candidates"
  });

  assert.equal(approved.status, "COORDINATOR_APPROVED");
  assert.deepEqual(approved.approvedCandidateIds, ["DNR-B-001", "DNR-O-002"]);
});

test("7. Automated outreach is strictly blocked without coordinator approval", async () => {
  const { engine } = createTestHarness();

  const req = await engine.createRequest(
    { patientId: "P-101", patientName: "Aarav", bloodGroup: "B+", city: "Hyderabad", hospital: "Rainbow Hospital" , antibodyHistoryStatus: "recorded", antibodyHistory: [] },
    patientActor
  );
  await engine.generateMatches(req.requestId, coordinatorActor);

  // State is still PENDING_COORDINATOR_REVIEW - Attempt dispatch without approval -> MUST FAIL
  await assert.rejects(
    async () => {
      await engine.dispatchOutreach(req.requestId, coordinatorActor);
    },
    /Automated outreach is forbidden without explicit coordinator approval/
  );
});

test("8. Notification delivery dispatches via adapter and tracks delivery status", async () => {
  const { engine, mockProvider } = createTestHarness();

  const req = await engine.createRequest(
    { patientId: "P-101", patientName: "Aarav", bloodGroup: "B+", city: "Hyderabad", hospital: "Rainbow Hospital", urgency: "URGENT" , antibodyHistoryStatus: "recorded", antibodyHistory: [] },
    patientActor
  );
  await engine.generateMatches(req.requestId, coordinatorActor);
  await engine.coordinatorReview(req.requestId, "APPROVE", coordinatorActor, { selectedDonorIds: ["DNR-B-001"] });

  const dispatched = await engine.dispatchOutreach(req.requestId, coordinatorActor);
  assert.equal(dispatched.status, "AWAITING_RESPONSES");
  assert.equal(dispatched.notifications.length, 1);
  assert.equal(dispatched.notifications[0].deliveryStatus, "DELIVERED");
  assert.ok(dispatched.notifications[0].notificationId.startsWith("NOTIF-"));
  assert.equal(mockProvider.dispatches.length, 1);
  assert.ok(dispatched.responseDeadline, "Response deadline should be calculated");
});

test("9. Duplicate notification prevention and idempotency enforcement", async () => {
  const { engine, mockProvider } = createTestHarness();

  const req = await engine.createRequest(
    { patientId: "P-101", patientName: "Aarav", bloodGroup: "B+", city: "Hyderabad", hospital: "Rainbow Hospital" , antibodyHistoryStatus: "recorded", antibodyHistory: [] },
    patientActor
  );
  await engine.generateMatches(req.requestId, coordinatorActor);
  await engine.coordinatorReview(req.requestId, "APPROVE", coordinatorActor, { selectedDonorIds: ["DNR-B-001"] });

  const idempKey = "IDEMP-TEST-KEY-001";
  await engine.dispatchOutreach(req.requestId, coordinatorActor, idempKey);
  assert.equal(mockProvider.dispatches.length, 1);

  // Repeat dispatch with identical idempotency key
  await engine.dispatchOutreach(req.requestId, coordinatorActor, idempKey);
  // Provider count MUST NOT increase (duplicate send prevented)
  assert.equal(mockProvider.dispatches.length, 1);
});

test("10. Notification retry policy executes on transient gateway failure and succeeds", async () => {
  const store = new CoordinationStore({ dataDir: testDataDir, useMongo: false });
  store.setDonors(SYNTHETIC_DONORS);
  const mockProvider = new MockNotificationProvider();
  mockProvider.failNextN = 2; // Fail first 2 attempts, succeed on 3rd
  const dispatcher = new NotificationDispatcher({
    provider: mockProvider,
    maxRetries: 3,
    initialBackoffMs: 5
  });
  const engine = new CoordinationEngine(store, dispatcher);

  const req = await engine.createRequest(
    { patientId: "P-101", patientName: "Aarav", bloodGroup: "B+", city: "Hyderabad", hospital: "Rainbow Hospital" , antibodyHistoryStatus: "recorded", antibodyHistory: [] },
    patientActor
  );
  await engine.generateMatches(req.requestId, coordinatorActor);
  await engine.coordinatorReview(req.requestId, "APPROVE", coordinatorActor, { selectedDonorIds: ["DNR-B-001"] });

  const dispatched = await engine.dispatchOutreach(req.requestId, coordinatorActor);
  const notif = dispatched.notifications[0];
  assert.equal(notif.deliveryStatus, "DELIVERED");
  assert.equal(notif.retryCount, 2, "Expected 2 retries before success");
});

test("11. Donor acceptance records status and transitions to ACCEPTED_FULFILLED", async () => {
  const { engine } = createTestHarness();

  const req = await engine.createRequest(
    { patientId: "P-101", patientName: "Aarav", bloodGroup: "B+", city: "Hyderabad", hospital: "Rainbow Hospital", unitsRequired: 1 , antibodyHistoryStatus: "recorded", antibodyHistory: [] },
    patientActor
  );
  await engine.generateMatches(req.requestId, coordinatorActor);
  await engine.coordinatorReview(req.requestId, "APPROVE", coordinatorActor, { selectedDonorIds: ["DNR-B-001"] });
  await engine.dispatchOutreach(req.requestId, coordinatorActor);

  const updated = await engine.recordDonorResponse(req.requestId, "DNR-B-001", "ACCEPTED", donorActor, "Donor confirmed availability");
  assert.equal(updated.status, "ACCEPTED_FULFILLED");
  assert.equal(updated.acceptedDonorsCount, 1);

  const candidate = updated.candidates.find((c) => c.donorId === "DNR-B-001");
  assert.equal(candidate.responseStatus, "ACCEPTED");
  assert.ok(candidate.respondedAt);
});

test("12. Donor decline records status and maintains pending fulfillment", async () => {
  const { engine } = createTestHarness();

  const req = await engine.createRequest(
    { patientId: "P-101", patientName: "Aarav", bloodGroup: "B+", city: "Hyderabad", hospital: "Rainbow Hospital", unitsRequired: 1 , antibodyHistoryStatus: "recorded", antibodyHistory: [] },
    patientActor
  );
  await engine.generateMatches(req.requestId, coordinatorActor);
  await engine.coordinatorReview(req.requestId, "APPROVE", coordinatorActor, { selectedDonorIds: ["DNR-B-001", "DNR-O-002"] });
  await engine.dispatchOutreach(req.requestId, coordinatorActor);

  const updated = await engine.recordDonorResponse(req.requestId, "DNR-B-001", "DECLINED", donorActor, "Donor is traveling");
  assert.equal(updated.status, "AWAITING_RESPONSES");
  assert.equal(updated.declinedDonorsCount, 1);
  assert.equal(updated.acceptedDonorsCount, 0);
});

test("13. Timeout handling and automatic escalation when donors do not respond in time", async () => {
  const { engine } = createTestHarness();

  const req = await engine.createRequest(
    { patientId: "P-101", patientName: "Aarav", bloodGroup: "B+", city: "Hyderabad", hospital: "Rainbow Hospital", unitsRequired: 1 , antibodyHistoryStatus: "recorded", antibodyHistory: [] },
    patientActor
  );
  await engine.generateMatches(req.requestId, coordinatorActor);
  await engine.coordinatorReview(req.requestId, "APPROVE", coordinatorActor, { selectedDonorIds: ["DNR-B-001"] });
  await engine.dispatchOutreach(req.requestId, coordinatorActor);

  // Force escalation simulation
  const escalated = await engine.checkTimeoutAndEscalate(req.requestId, coordinatorActor, {
    forceEscalate: true,
    customReason: "2-hour critical response window expired with 0 confirmed donors"
  });

  assert.equal(escalated.status, "ESCALATED");
  assert.equal(escalated.isEscalated, true);
  assert.ok(escalated.escalatedAt);
  assert.equal(escalated.escalationReason, "2-hour critical response window expired with 0 confirmed donors");

  const lastAudit = escalated.auditTrail[escalated.auditTrail.length - 1];
  assert.equal(lastAudit.action, "REQUEST_ESCALATED");
});

test("14. Request completion and cancellation enforce valid state machine transitions", async () => {
  const { engine } = createTestHarness();

  const req = await engine.createRequest(
    { patientId: "P-101", patientName: "Aarav", bloodGroup: "B+", city: "Hyderabad", hospital: "Rainbow Hospital", unitsRequired: 1 , antibodyHistoryStatus: "recorded", antibodyHistory: [] },
    patientActor
  );
  await engine.generateMatches(req.requestId, coordinatorActor);
  await engine.coordinatorReview(req.requestId, "APPROVE", coordinatorActor, { selectedDonorIds: ["DNR-B-001"] });
  await engine.dispatchOutreach(req.requestId, coordinatorActor);
  await engine.recordDonorResponse(req.requestId, "DNR-B-001", "ACCEPTED", donorActor);

  // Complete fulfilled request
  const completed = await engine.completeRequest(req.requestId, coordinatorActor, "Transfusion completed successfully at Rainbow Hospital");
  assert.equal(completed.status, "COMPLETED");

  // Attempting to cancel an already completed request must throw
  await assert.rejects(
    async () => {
      await engine.cancelRequest(req.requestId, coordinatorActor);
    },
    /Cannot cancel a request that is already 'COMPLETED'/
  );

  // Create another request and cancel it mid-flow
  const req2 = await engine.createRequest(
    { patientId: "P-102", patientName: "Diya", bloodGroup: "O+", city: "Hyderabad", hospital: "Apollo" , antibodyHistoryStatus: "recorded", antibodyHistory: [] },
    patientActor
  );
  const cancelled = await engine.cancelRequest(req2.requestId, patientActor, "Patient discharged; transfusion deferred");
  assert.equal(cancelled.status, "CANCELLED");
});

test("15. Audit trail completeness and donor PII masking in notification logs", async () => {
  const { engine } = createTestHarness();

  const req = await engine.createRequest(
    { patientId: "P-101", patientName: "Aarav", bloodGroup: "B+", city: "Hyderabad", hospital: "Rainbow Hospital" , antibodyHistoryStatus: "recorded", antibodyHistory: [] },
    patientActor
  );
  await engine.generateMatches(req.requestId, coordinatorActor);
  await engine.coordinatorReview(req.requestId, "APPROVE", coordinatorActor, { selectedDonorIds: ["DNR-B-001"] });
  const dispatched = await engine.dispatchOutreach(req.requestId, coordinatorActor);

  // Verify masked destination in notification record (never raw phone number)
  const notif = dispatched.notifications[0];
  assert.equal(notif.destinationMasked, maskPhoneNumber("+919876543215"));
  assert.notEqual(notif.destinationMasked, "+919876543215");
  assert.ok(notif.destinationMasked.includes("***"));

  // Verify every transition has a full audit event
  assert.ok(dispatched.auditTrail.length >= 4);
  for (const event of dispatched.auditTrail) {
    assert.ok(event.eventId);
    assert.ok(event.timestamp);
    assert.ok(event.fromStatus);
    assert.ok(event.toStatus);
    assert.ok(event.actorRole);
    assert.ok(event.actorId);
  }
});

test("16. AWS SNS-compatible notification provider validates E.164 and builds compliant payload", async () => {
  const snsProvider = new SnsCompatibleNotificationProvider({ dryRun: true });

  const payload = {
    notificationId: "NOTIF-SNS-01",
    idempotencyKey: "IDEMP-SNS-01",
    requestId: "REQ-01",
    donorId: "DNR-01",
    donorPhone: "9876543210", // 10-digit Indian phone
    channel: "SMS",
    message: "Urgent B+ blood required. Reply YES to confirm."
  };

  const res = await snsProvider.send(payload);
  assert.equal(res.success, true);
  assert.equal(res.provider, "aws_sns");
  assert.ok(res.providerMessageId.startsWith("sns-"));

  // Check captured SNS publish payload
  const captured = snsProvider.capturedInputs[0];
  assert.equal(captured.PhoneNumber, "+919876543210", "Phone must be converted to E.164 standard");
  assert.equal(captured.MessageAttributes["AWS.SNS.SMS.SMSType"].StringValue, "Transactional");
  assert.equal(captured.Message, payload.message);

  // Invalid phone number rejection
  const invalidPayload = { ...payload, donorPhone: "invalid123" };
  const failRes = await snsProvider.send(invalidPayload);
  assert.equal(failRes.success, false);
  assert.ok(failRes.error.includes("Invalid E.164 phone"));
});

function buildB1DonorPool(count = 16) {
  const donors = [];
  for (let i = 1; i <= count; i++) {
    const padded = String(i).padStart(2, "0");
    donors.push({
      donorId: `B1-DNR-${padded}`,
      firstName: `Eligible`,
      lastName: `Donor${padded}`,
      bloodType: "B+",
      city: "Hyderabad",
      phone: `+9198000001${padded}`,
      hasConditions: "no",
      lastDonated: new Date(Date.now() - (400 - i * 10) * 86400000).toISOString(),
      consentNotify: true,
      extendedAntigens: ["K-"],
    });
  }
  // Clinically incompatible / ineligible donors that must never enter primary or backup
  donors.push(
    {
      donorId: "B1-INCOMPAT-ABO",
      firstName: "Incompatible",
      lastName: "APlus",
      bloodType: "A+",
      city: "Hyderabad",
      phone: "+919800000901",
      hasConditions: "no",
      lastDonated: "2023-01-01",
      consentNotify: true,
      extendedAntigens: ["K-"],
    },
    {
      donorId: "B1-INELIGIBLE-COND",
      firstName: "Ineligible",
      lastName: "Condition",
      bloodType: "B+",
      city: "Hyderabad",
      phone: "+919800000902",
      hasConditions: "yes",
      lastDonated: "2023-01-01",
      consentNotify: true,
      extendedAntigens: ["K-"],
    }
  );
  return donors;
}

test("B1.1-B1.4 Primary/backup pool split, clinical eligibility, no duplicates, ranking order, and maxCandidates compatibility", async () => {
  const { store, engine } = createTestHarness();
  store.setDonors(buildB1DonorPool(17));

  const req = await engine.createRequest(
    {
      patientId: "PAT-B1-01",
      patientName: "B1 Patient",
      bloodGroup: "B+",
      city: "Hyderabad",
      hospital: "Care Hospital",
      unitsRequired: 1,
      urgency: "URGENT",
      antibodyHistoryStatus: "recorded", antibodyHistory: [],
    },
    { userId: "coord-01", role: "coordinator" }
  );

  // Default maxPrimary=5, maxBackup=10
  const matched = await engine.generateMatches(req.requestId, { userId: "coord-01", role: "coordinator" });
  assert.equal(matched.candidates.length, 5);
  assert.equal(matched.backupCandidates.length, 10);
  assert.ok(matched.candidates.every((c) => c.tier === "PRIMARY" && c.isAboCompatible && c.isAntigenCompatible));
  assert.ok(matched.backupCandidates.every((c) => c.tier === "BACKUP" && c.isAboCompatible && c.isAntigenCompatible));

  const allPoolIds = [...matched.candidates, ...matched.backupCandidates].map((c) => c.donorId);
  assert.equal(new Set(allPoolIds).size, allPoolIds.length, "No duplicate donor IDs across pools");
  assert.ok(!allPoolIds.includes("B1-INCOMPAT-ABO"));
  assert.ok(!allPoolIds.includes("B1-INELIGIBLE-COND"));

  // Ranking order: every primary has score >= highest backup
  const minPrimaryScore = Math.min(...matched.candidates.map((c) => c.compositeScore));
  const maxBackupScore = Math.max(...matched.backupCandidates.map((c) => c.compositeScore));
  assert.ok(minPrimaryScore >= maxBackupScore);

  // Backward compatibility with maxCandidates alias
  const reqAlias = await engine.createRequest(
    {
      patientId: "PAT-B1-02",
      patientName: "B1 Alias Patient",
      bloodGroup: "B+",
      city: "Hyderabad",
      hospital: "Care Hospital",
      antibodyHistoryStatus: "recorded", antibodyHistory: [],
    },
    { userId: "coord-01", role: "coordinator" }
  );
  const matchedAlias = await engine.generateMatches(
    reqAlias.requestId,
    { userId: "coord-01", role: "coordinator" },
    { maxCandidates: 3, maxBackup: 4 }
  );
  assert.equal(matchedAlias.candidates.length, 3);
  assert.equal(matchedAlias.backupCandidates.length, 4);
});

test("B1.5-B1.9 Backup promotion skips opted-out and non-consenting donors, sets pending state, and requires coordinator approval before outreach", async () => {
  const { store, engine, mockProvider } = createTestHarness();
  const pool = buildB1DonorPool(6); // 6 eligible donors -> 2 primary, 4 backup when maxPrimary=2
  store.setDonors(pool);

  const req = await engine.createRequest(
    {
      patientId: "PAT-B1-03",
      patientName: "B1 Promo Patient",
      bloodGroup: "B+",
      city: "Hyderabad",
      hospital: "Care Hospital",
      antibodyHistoryStatus: "recorded", antibodyHistory: [],
    },
    coordinatorActor
  );

  const matched = await engine.generateMatches(
    req.requestId,
    coordinatorActor,
    { maxPrimary: 2, maxBackup: 4 }
  );
  const failedPrimaryId = matched.candidates[0].donorId;
  const backup0 = matched.backupCandidates[0]; // will opt out
  const backup1 = matched.backupCandidates[1]; // consentNotify: false
  const backup2 = matched.backupCandidates[2]; // consentNotify: null
  const backup3 = matched.backupCandidates[3]; // eligible

  // Opt out backup0
  await store.saveDonorOptOut({
    donorId: backup0.donorId,
    phoneNormalized: backup0.rawPhone,
    phoneMasked: "***",
    optedOutAt: new Date().toISOString(),
    channel: "SMS",
  });

  // Remove/revoke consent on backup1 (false), backup2 (null), and add missing consent test via mutating pool
  const updatedPool = pool.map((d) => {
    if (d.donorId === backup1.donorId) return { ...d, consentNotify: false };
    if (d.donorId === backup2.donorId) return { ...d, consentNotify: null };
    return d;
  });
  store.setDonors(updatedPool);

  // Approve initial primaries before outreach
  await engine.coordinatorReview(req.requestId, "APPROVE", coordinatorActor);

  // Promote after primary fails with DEFERRED
  const promotedReq = await engine.promoteBackupDonor(
    req.requestId,
    failedPrimaryId,
    coordinatorActor,
    "DEFERRED"
  );

  const failedPrimary = promotedReq.candidates.find((c) => c.donorId === failedPrimaryId);
  assert.equal(failedPrimary.terminalReason, "DEFERRED");
  assert.equal(failedPrimary.selectedForOutreach, false);
  assert.ok(!promotedReq.approvedCandidateIds.includes(failedPrimaryId));

  // Highest-ranked eligible remaining backup (backup3) is promoted
  const promoted = promotedReq.candidates.find((c) => c.donorId === backup3.donorId);
  assert.ok(promoted, "Eligible backup3 must be promoted");
  assert.equal(promoted.tier, "PRIMARY");
  assert.equal(promoted.selectedForOutreach, false);
  assert.equal(promoted.responseStatus, "PENDING");
  assert.ok(!promotedReq.backupCandidates.some((b) => b.donorId === backup3.donorId));
  assert.ok(!promotedReq.approvedCandidateIds.includes(backup3.donorId));

  // No automatic outreach sent during promotion
  assert.equal(mockProvider.dispatches.length, 0);

  // Dispatching outreach must NOT contact the promoted backup because coordinator has not approved them
  await engine.dispatchOutreach(req.requestId, { userId: "coord-01", role: "coordinator" });
  const contactedIds = mockProvider.dispatches.map((m) => m.donorId);
  assert.ok(!contactedIds.includes(backup3.donorId), "Promoted backup must not be contacted without coordinator approval");

  const promoAudit = promotedReq.auditTrail.find((e) => e.action === "BACKUP_PROMOTED");
  assert.ok(promoAudit);
  assert.equal(promoAudit.metadata.promotedDonorId, backup3.donorId);

  // Also verify missing consent (undefined) is skipped
  const poolMissingConsent = updatedPool.map((d) => {
    if (d.donorId === backup2.donorId) {
      const { consentNotify: _removed, ...rest } = d;
      return rest;
    }
    return d;
  });
  store.setDonors(poolMissingConsent);
  const reqMissing = await engine.createRequest(
    {
      patientId: "PAT-B1-03B",
      patientName: "B1 Missing Consent",
      bloodGroup: "B+",
      city: "Hyderabad",
      hospital: "Care Hospital",
      antibodyHistoryStatus: "recorded", antibodyHistory: [],
    },
    coordinatorActor
  );
  // Ensure only one non-opted-out backup is in backup pool, then remove its consentNotify
  const freshThree = pool.filter((d) => d.donorId !== backup0.donorId && d.consentNotify === true).slice(0, 3);
  store.setDonors(freshThree);
  const mMissing = await engine.generateMatches(
    reqMissing.requestId,
    coordinatorActor,
    { maxPrimary: 2, maxBackup: 1 }
  );
  const missingConsentBackupId = mMissing.backupCandidates[0].donorId;
  store.setDonors(
    freshThree.map((d) => {
      if (d.donorId === missingConsentBackupId) {
        const { consentNotify: _c, ...rest } = d;
        return rest;
      }
      return d;
    })
  );
  const exhaustedBecauseNoConsent = await engine.promoteBackupDonor(
    reqMissing.requestId,
    mMissing.candidates[0].donorId,
    coordinatorActor,
    "SCREENING_FAILED"
  );
  assert.equal(exhaustedBecauseNoConsent.isEscalated, true);
  assert.ok(exhaustedBecauseNoConsent.auditTrail.some((e) => e.action === "BACKUP_EXHAUSTED"));
});

test("B1.10-B1.11 Duplicate and concurrent promotions are safe, and exhausted backup pool escalates without changing status", async () => {
  const { store, engine } = createTestHarness();
  store.setDonors(buildB1DonorPool(4)); // 2 primary, 2 backup

  const req = await engine.createRequest(
    {
      patientId: "PAT-B1-04",
      patientName: "B1 Concurrency Patient",
      bloodGroup: "B+",
      city: "Hyderabad",
      hospital: "Care Hospital",
      antibodyHistoryStatus: "recorded", antibodyHistory: [],
    },
    coordinatorActor
  );
  const matched = await engine.generateMatches(
    req.requestId,
    coordinatorActor,
    { maxPrimary: 2, maxBackup: 2 }
  );
  const p0 = matched.candidates[0].donorId;
  const p1 = matched.candidates[1].donorId;

  // Concurrent promotion for the SAME failed donor -> only one backup promoted
  const [rA, rB] = await Promise.all([
    engine.promoteBackupDonor(req.requestId, p0, coordinatorActor, "DECLINED"),
    engine.promoteBackupDonor(req.requestId, p0, coordinatorActor, "DECLINED"),
  ]);
  const latestSame = await store.getRequest(req.requestId);
  assert.equal(latestSame.candidates.length, 3);
  assert.equal(latestSame.backupCandidates.length, 1);
  assert.equal(rA.candidates.length, 3);
  assert.equal(rB.candidates.length, 3);

  // Promote for second primary -> consumes last remaining backup
  await engine.promoteBackupDonor(req.requestId, p1, coordinatorActor, "TIMED_OUT");
  const afterSecond = await store.getRequest(req.requestId);
  assert.equal(afterSecond.candidates.length, 4);
  assert.equal(afterSecond.backupCandidates.length, 0);

  // Now backup pool is exhausted; failing another primary triggers BACKUP_EXHAUSTED & escalation while preserving status
  const prevStatus = afterSecond.status;
  const promotedThirdId = afterSecond.candidates[2].donorId;
  const exhausted = await engine.promoteBackupDonor(
    req.requestId,
    promotedThirdId,
    coordinatorActor,
    "SCREENING_FAILED"
  );
  assert.equal(exhausted.status, prevStatus, "Request status must be preserved on backup exhaustion");
  assert.equal(exhausted.isEscalated, true);
  assert.ok(exhausted.escalationReason.includes("exhausted"));
  assert.ok(exhausted.auditTrail.some((e) => e.action === "BACKUP_EXHAUSTED"));
  assert.equal(exhausted.candidates.length, 4, "No replacement donor may be fabricated");
});

test("B1.12-B1.13 Unauthorized promotion rejected and patient GET hides backup donor PII while coordinator GET exposes sanitized backups", async () => {
  const store = new CoordinationStore({ dataDir: testDataDir, useMongo: false });
  store.setDonors(buildB1DonorPool(4));
  const engine = new CoordinationEngine(store);
  setCoordinationEngineForTesting(engine);

  try {
    const req = await engine.createRequest(
      {
        patientId: "pat-b1-api",
        patientName: "B1 API Patient",
        bloodGroup: "B+",
        city: "Hyderabad",
        hospital: "Care Hospital",
      antibodyHistoryStatus: "recorded", antibodyHistory: [],
      },
      { userId: "pat-b1-api", role: "patient", organizationId: "ORG-TEST", siteId: "SITE-TEST" }
    );
    const matched = await engine.generateMatches(
      req.requestId,
      coordinatorActor,
      { maxPrimary: 2, maxBackup: 2 }
    );

    // Engine rejects patient/donor roles
    await assert.rejects(
      () => engine.promoteBackupDonor(req.requestId, matched.candidates[0].donorId, { userId: "pat-b1-api", role: "patient" }, "DECLINED"),
      /Unauthorized/
    );

    const coordToken = await signJWT({ userId: "coord-01", role: "coordinator", email: "coord@raksha.ai", organizationId: "ORG-TEST", siteId: "SITE-TEST" }, JWT_SECRET, 3600);
    const patientToken = await signJWT({ userId: "pat-b1-api", role: "patient", email: "pat@raksha.ai", organizationId: "ORG-TEST", siteId: "SITE-TEST" }, JWT_SECRET, 3600);

    // Unauthenticated POST /promote -> 401
    const unauthRes = await promoteBackupRoute(
      new Request(`http://localhost:3000/api/coordination/requests/${req.requestId}/promote`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ failedDonorId: matched.candidates[0].donorId, reason: "DECLINED" }),
      }),
      { params: Promise.resolve({ requestId: req.requestId }) }
    );
    assert.equal(unauthRes.status, 401);

    // Patient POST /promote -> 403
    const patientPromoteRes = await promoteBackupRoute(
      new Request(`http://localhost:3000/api/coordination/requests/${req.requestId}/promote`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: `raksha_token=${patientToken}` },
        body: JSON.stringify({ failedDonorId: matched.candidates[0].donorId, reason: "DECLINED" }),
      }),
      { params: Promise.resolve({ requestId: req.requestId }) }
    );
    assert.equal(patientPromoteRes.status, 403);

    // Patient GET /requests/[requestId] -> backupCandidates omitted
    const patientGetRes = await getRequestDetailsRoute(
      new Request(`http://localhost:3000/api/coordination/requests/${req.requestId}`, {
        method: "GET",
        headers: { Cookie: `raksha_token=${patientToken}` },
      }),
      { params: Promise.resolve({ requestId: req.requestId }) }
    );
    assert.equal(patientGetRes.status, 200);
    const patientData = await patientGetRes.json();
    assert.equal(patientData.request.backupCandidates, undefined);
    assert.equal(patientData.request.backupCandidatesCount, undefined);

    // Coordinator GET /requests/[requestId] -> backupCandidates exposed without rawPhone
    const coordGetRes = await getRequestDetailsRoute(
      new Request(`http://localhost:3000/api/coordination/requests/${req.requestId}`, {
        method: "GET",
        headers: { Cookie: `raksha_token=${coordToken}` },
      }),
      { params: Promise.resolve({ requestId: req.requestId }) }
    );
    assert.equal(coordGetRes.status, 200);
    const coordData = await coordGetRes.json();
    assert.equal(coordData.request.backupCandidates.length, 2);
    assert.equal(coordData.request.backupCandidatesCount, 2);
    assert.equal(coordData.request.backupCandidates[0].rawPhone, undefined);

    // Coordinator POST /promote -> 200
    const coordPromoteRes = await promoteBackupRoute(
      new Request(`http://localhost:3000/api/coordination/requests/${req.requestId}/promote`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: `raksha_token=${coordToken}` },
        body: JSON.stringify({ failedDonorId: matched.candidates[0].donorId, reason: "DECLINED" }),
      }),
      { params: Promise.resolve({ requestId: req.requestId }) }
    );
    assert.equal(coordPromoteRes.status, 200);
    const promoteData = await coordPromoteRes.json();
    assert.equal(promoteData.success, true);
    assert.equal(promoteData.request.candidates.length, 3);
    assert.equal(promoteData.request.backupCandidates.length, 1);
    assert.equal(promoteData.request.backupCandidates[0].rawPhone, undefined);
  } finally {
    setCoordinationEngineForTesting(null);
  }
});

test("B1.14 Request-list privacy: patient and donor list reads never expose backupCandidates, backupCandidatesCount, rawPhone, or donorName in backup pools", async () => {
  const store = new CoordinationStore({ dataDir: testDataDir, useMongo: false });
  store.setDonors(buildB1DonorPool(5));
  const engine = new CoordinationEngine(store);
  setCoordinationEngineForTesting(engine);

  try {
    const req = await engine.createRequest(
      {
        patientId: "pat-b1-list",
        patientName: "B1 List Patient",
        bloodGroup: "B+",
        city: "Hyderabad",
        hospital: "Care Hospital",
      antibodyHistoryStatus: "recorded", antibodyHistory: [],
      },
      { userId: "pat-b1-list", role: "patient" }
    );
    await engine.generateMatches(
      req.requestId,
      { userId: "coord-01", role: "coordinator" },
      { maxPrimary: 2, maxBackup: 3 }
    );

    const coordToken = await signJWT({ userId: "coord-01", role: "coordinator", email: "coord@raksha.ai" }, JWT_SECRET, 3600);
    const patientToken = await signJWT({ userId: "pat-b1-list", role: "patient", email: "pat@raksha.ai" }, JWT_SECRET, 3600);
    const donorToken = await signJWT({ userId: "dnr-b1-list", role: "donor", email: "dnr@raksha.ai" }, JWT_SECRET, 3600);

    // Patient list read: backupCandidates & backupCandidatesCount omitted, rawPhone/donorName/backup PII never exposed
    const patientListRes = await listRequestsRoute(
      new Request("http://localhost:3000/api/coordination/requests", {
        method: "GET",
        headers: { Cookie: `raksha_token=${patientToken}` },
      })
    );
    assert.equal(patientListRes.status, 200);
    const patientListData = await patientListRes.json();
    assert.equal(patientListData.count, 1);
    const patientReq = patientListData.requests[0];
    assert.equal(patientReq.backupCandidates, undefined);
    assert.equal(patientReq.backupCandidatesCount, undefined);
    assert.equal("backupCandidates" in patientReq, false);
    assert.equal("backupCandidatesCount" in patientReq, false);
    assert.ok(patientReq.candidates.every((c) => c.rawPhone === undefined));
    const serializedPatientReq = JSON.stringify(patientReq);
    assert.ok(!serializedPatientReq.includes("+9198000001"), "No rawPhone may appear in patient list response");
    assert.ok(!serializedPatientReq.includes("BACKUP"), "No backup tier/candidate data may appear in patient list response");

    // Donor list read: rejected with 403
    const donorListRes = await listRequestsRoute(
      new Request("http://localhost:3000/api/coordination/requests", {
        method: "GET",
        headers: { Cookie: `raksha_token=${donorToken}` },
      })
    );
    assert.equal(donorListRes.status, 403);

    // Coordinator list read: backupCandidates sanitized (no rawPhone) and backupCandidatesCount exposed
    const coordListRes = await listRequestsRoute(
      new Request("http://localhost:3000/api/coordination/requests", {
        method: "GET",
        headers: { Cookie: `raksha_token=${coordToken}` },
      })
    );
    assert.equal(coordListRes.status, 200);
    const coordListData = await coordListRes.json();
    const coordReq = coordListData.requests.find((r) => r.requestId === req.requestId);
    assert.equal(coordReq.backupCandidates.length, 3);
    assert.equal(coordReq.backupCandidatesCount, 3);
    assert.ok(coordReq.backupCandidates.every((c) => c.rawPhone === undefined));
  } finally {
    setCoordinationEngineForTesting(null);
  }
});

test("B1.15 Post-review promotion approval: explicit coordinator approval targets only promoted backup and gates outreach dispatch", async () => {
  const { store, engine, mockProvider } = createTestHarness();
  store.setDonors(buildB1DonorPool(5)); // 3 primary, 2 backup

  const req = await engine.createRequest(
    {
      patientId: "PAT-B1-POSTREV",
      patientName: "Post Review Patient",
      bloodGroup: "B+",
      city: "Hyderabad",
      hospital: "Care Hospital",
      antibodyHistoryStatus: "recorded", antibodyHistory: [],
    },
    coordinatorActor
  );

  const matched = await engine.generateMatches(
    req.requestId,
    coordinatorActor,
    { maxPrimary: 3, maxBackup: 2 }
  );
  const primaryApprovedId = matched.candidates[0].donorId;
  const primaryUnapprovedId = matched.candidates[1].donorId;
  const primaryFailingId = matched.candidates[2].donorId;

  // Initial coordinator review approves primaryApprovedId and primaryFailingId, leaving primaryUnapprovedId unapproved
  await engine.coordinatorReview(
    req.requestId,
    "APPROVE",
    coordinatorActor,
    { selectedDonorIds: [primaryApprovedId, primaryFailingId] }
  );

  // Dispatch initial outreach -> transitions to AWAITING_RESPONSES (2 dispatches)
  await engine.dispatchOutreach(req.requestId, coordinatorActor, "IDEMP-INITIAL-1");
  assert.equal(mockProvider.dispatches.length, 2);

  // Primary failing donor declines after outreach -> promote backup in AWAITING_RESPONSES
  const afterPromote = await engine.promoteBackupDonor(
    req.requestId,
    primaryFailingId,
    coordinatorActor,
    "DECLINED"
  );
  assert.equal(afterPromote.status, "AWAITING_RESPONSES");
  const promotedBackup = afterPromote.candidates.find(
    (c) => ![primaryApprovedId, primaryUnapprovedId, primaryFailingId].includes(c.donorId)
  );
  assert.ok(promotedBackup);
  assert.equal(promotedBackup.selectedForOutreach, false);
  // Still only 2 dispatches (promotion never sends outreach)
  assert.equal(mockProvider.dispatches.length, 2);

  // Outreach for promoted backup before explicit approval must fail closed
  await assert.rejects(
    () => engine.dispatchOutreach(req.requestId, { userId: "coord-01", role: "coordinator" }, "IDEMP-FOLLOWUP-PRE"),
    /Safety Violation/
  );
  assert.equal(mockProvider.dispatches.length, 2);

  // Unauthorized actor, REJECT action, missing selectedDonorIds, or approving non-promoted candidate are rejected
  await assert.rejects(
    () => engine.coordinatorReview(req.requestId, "APPROVE", { userId: "pat-1", role: "patient" }, { selectedDonorIds: [promotedBackup.donorId] }),
    /Unauthorized/
  );
  await assert.rejects(
    () => engine.coordinatorReview(req.requestId, "REJECT", coordinatorActor),
    /Cannot reject request/
  );
  await assert.rejects(
    () => engine.coordinatorReview(req.requestId, "APPROVE", coordinatorActor),
    /selectedDonorIds are required/
  );
  await assert.rejects(
    () => engine.coordinatorReview(req.requestId, "APPROVE", coordinatorActor, { selectedDonorIds: [primaryUnapprovedId] }),
    /not a promoted backup candidate/
  );

  // Explicit coordinator approval of promotedBackup.donorId
  const afterApprove = await engine.coordinatorReview(
    req.requestId,
    "APPROVE",
    coordinatorActor,
    { selectedDonorIds: [promotedBackup.donorId] }
  );
  assert.equal(afterApprove.status, "AWAITING_RESPONSES");
  assert.ok(afterApprove.approvedCandidateIds.includes(primaryApprovedId));
  assert.ok(afterApprove.approvedCandidateIds.includes(promotedBackup.donorId));
  assert.ok(!afterApprove.approvedCandidateIds.includes(primaryUnapprovedId));
  assert.equal(afterApprove.candidates.find((c) => c.donorId === primaryUnapprovedId).selectedForOutreach, false);
  assert.equal(afterApprove.candidates.find((c) => c.donorId === promotedBackup.donorId).selectedForOutreach, true);
  assert.ok(afterApprove.auditTrail.some((e) => e.action === "PROMOTED_BACKUP_APPROVED"));

  // Now follow-up dispatch sends ONLY to promotedBackup (total dispatches becomes 3)
  await engine.dispatchOutreach(req.requestId, { userId: "coord-01", role: "coordinator" }, "IDEMP-FOLLOWUP-POST");
  assert.equal(mockProvider.dispatches.length, 3);
  assert.equal(mockProvider.dispatches[2].donorId, promotedBackup.donorId);
});

test("B1.16 dispatchOutreach fails closed on missing donor record or missing/null/false consent and allows explicit true consent", async () => {
  const baseDonors = buildB1DonorPool(1);
  const donorId = baseDonors[0].donorId;

  const scenarios = [
    { name: "missing donor record", mutate: () => [] },
    {
      name: "missing consent property",
      mutate: (list) => {
        const { consentNotify: _c, ...rest } = list[0];
        return [rest];
      },
    },
    { name: "null consent", mutate: (list) => [{ ...list[0], consentNotify: null }] },
    { name: "false consent", mutate: (list) => [{ ...list[0], consentNotify: false }] },
  ];

  for (const s of scenarios) {
    const { store, engine, mockProvider } = createTestHarness();
    store.setDonors(baseDonors);
    const req = await engine.createRequest(
      {
        patientId: "PAT-CONSENT-CHK",
        patientName: "Consent Patient",
        bloodGroup: "B+",
        city: "Hyderabad",
        hospital: "Care Hospital",
      antibodyHistoryStatus: "recorded", antibodyHistory: [],
      },
      coordinatorActor
    );
    await engine.generateMatches(req.requestId, coordinatorActor);
    await engine.coordinatorReview(req.requestId, "APPROVE", coordinatorActor, { selectedDonorIds: [donorId] });

    // Mutate donor store after approval to verify dispatchOutreach re-checks fail-closed
    store.setDonors(s.mutate(baseDonors));
    await assert.rejects(
      () => engine.dispatchOutreach(req.requestId, { userId: "coord-01", role: "coordinator" }, `IDEMP-${s.name}`),
      /Safety Violation/,
      `Expected fail-closed rejection for ${s.name}`
    );
    assert.equal(mockProvider.dispatches.length, 0);
  }

  // Explicit true consent succeeds
  const { store, engine, mockProvider } = createTestHarness();
  store.setDonors(baseDonors);
  const reqOk = await engine.createRequest(
    {
      patientId: "PAT-CONSENT-OK",
      patientName: "Consent Ok Patient",
      bloodGroup: "B+",
      city: "Hyderabad",
      hospital: "Care Hospital",
      antibodyHistoryStatus: "recorded", antibodyHistory: [],
    },
    coordinatorActor
  );
  await engine.generateMatches(reqOk.requestId, coordinatorActor);
  await engine.coordinatorReview(reqOk.requestId, "APPROVE", coordinatorActor, { selectedDonorIds: [donorId] });
  await engine.dispatchOutreach(reqOk.requestId, { userId: "coord-01", role: "coordinator" }, "IDEMP-CONSENT-OK");
  assert.equal(mockProvider.dispatches.length, 1);
});

test("B1.17 dispatchOutreach never uses a placeholder phone number and records failure when phone is absent", async () => {
  const { store, engine, mockProvider } = createTestHarness();
  const donorNoPhone = {
    ...buildB1DonorPool(1)[0],
    phone: "",
  };
  store.setDonors([donorNoPhone]);

  const req = await engine.createRequest(
    {
      patientId: "PAT-NOPHONE",
      patientName: "No Phone Patient",
      bloodGroup: "B+",
      city: "Hyderabad",
      hospital: "Care Hospital",
      antibodyHistoryStatus: "recorded", antibodyHistory: [],
    },
    coordinatorActor
  );
  await engine.generateMatches(req.requestId, coordinatorActor);
  await engine.coordinatorReview(req.requestId, "APPROVE", coordinatorActor, { selectedDonorIds: [donorNoPhone.donorId] });

  const dispatched = await engine.dispatchOutreach(req.requestId, { userId: "coord-01", role: "coordinator" }, "IDEMP-NOPHONE");
  assert.equal(mockProvider.dispatches.length, 0, "No notification may be dispatched when phone number is absent");
  assert.equal(dispatched.notifications.length, 1);
  assert.equal(dispatched.notifications[0].deliveryStatus, "FAILED");
  assert.equal(dispatched.notifications[0].destinationMasked, "UNAVAILABLE");
  assert.match(dispatched.notifications[0].error, /Missing or invalid donor phone/);
});

test("B1.18 Fail-closed coordinator organization/site scope enforcement and authenticated session scope binding", async () => {
  const store = new CoordinationStore({ dataDir: testDataDir, useMongo: false });
  store.setDonors(buildB1DonorPool(4));
  const engine = new CoordinationEngine(store);
  setCoordinationEngineForTesting(engine);

  try {
    // 1. Unscoped request (even if user-controlled body tries to inject organizationId/siteId!)
    const unscopedReq = await engine.createRequest(
      {
        patientId: "PAT-UNSCOPED",
        patientName: "Unscoped Patient",
        bloodGroup: "B+",
        city: "Hyderabad",
        hospital: "Apollo Hyderabad",
      antibodyHistoryStatus: "recorded", antibodyHistory: [],
        organizationId: "SPOOFED-ORG",
        siteId: "SPOOFED-SITE",
      },
      { userId: "pat-unscoped", role: "patient" }
    );
    assert.equal(unscopedReq.organizationId, undefined, "Request scope must not be inferred from user-controlled input");
    assert.equal(unscopedReq.siteId, undefined, "Request siteId must not be inferred from user-controlled input");
    const unscopedMatched = await engine.generateMatches(
      unscopedReq.requestId,
      { userId: "coord-unscoped", role: "coordinator" },
      { maxPrimary: 2, maxBackup: 2 }
    );

    const unscopedActor = { userId: "coord-unscoped", role: "coordinator" };
    const orgOnlyActor = { userId: "coord-org", role: "coordinator", organizationId: "ORG-APOLLO" };
    const orgSiteActor = { userId: "coord-hyd", role: "coordinator", organizationId: "ORG-APOLLO", siteId: "SITE-HYD" };

    // Coordinator without scope accessing unscoped request -> rejected
    await assert.rejects(() => engine.coordinatorReview(unscopedReq.requestId, "APPROVE", unscopedActor), /Unauthorized/);
    await assert.rejects(
      () => engine.promoteBackupDonor(unscopedReq.requestId, unscopedMatched.candidates[0].donorId, unscopedActor, "DECLINED"),
      /Unauthorized/
    );

    // Coordinator with organization scope accessing unscoped request -> rejected
    await assert.rejects(() => engine.coordinatorReview(unscopedReq.requestId, "APPROVE", orgOnlyActor), /Unauthorized/);
    await assert.rejects(
      () => engine.promoteBackupDonor(unscopedReq.requestId, unscopedMatched.candidates[0].donorId, orgOnlyActor, "DECLINED"),
      /Unauthorized/
    );

    // Coordinator with org+site scope accessing unscoped (missing scope) request -> rejected
    await assert.rejects(() => engine.coordinatorReview(unscopedReq.requestId, "APPROVE", orgSiteActor), /Unauthorized/);

    // 2. Scoped request (bound from authenticated actor)
    const scopedReq = await engine.createRequest(
      {
        patientId: "PAT-SCOPE-01",
        patientName: "Scoped Patient",
        bloodGroup: "B+",
        city: "Hyderabad",
        hospital: "Apollo Hyderabad",
      antibodyHistoryStatus: "recorded", antibodyHistory: [],
      },
      orgSiteActor
    );
    assert.equal(scopedReq.organizationId, "ORG-APOLLO");
    assert.equal(scopedReq.siteId, "SITE-HYD");
    const matched = await engine.generateMatches(scopedReq.requestId, orgSiteActor, { maxPrimary: 2, maxBackup: 2 });

    const wrongOrgActor = { userId: "coord-other-org", role: "coordinator", organizationId: "ORG-OTHER", siteId: "SITE-HYD" };
    const wrongSiteActor = { userId: "coord-other-site", role: "coordinator", organizationId: "ORG-APOLLO", siteId: "SITE-BLR" };

    // Mismatched organization or site, or unscoped coordinator on scoped request -> rejected
    await assert.rejects(() => engine.coordinatorReview(scopedReq.requestId, "APPROVE", wrongOrgActor), /Unauthorized/);
    await assert.rejects(() => engine.coordinatorReview(scopedReq.requestId, "APPROVE", wrongSiteActor), /Unauthorized/);
    await assert.rejects(() => engine.coordinatorReview(scopedReq.requestId, "APPROVE", unscopedActor), /Unauthorized/);

    await assert.rejects(
      () => engine.promoteBackupDonor(scopedReq.requestId, matched.candidates[0].donorId, wrongOrgActor, "DECLINED"),
      /Unauthorized/
    );
    await assert.rejects(
      () => engine.promoteBackupDonor(scopedReq.requestId, matched.candidates[0].donorId, wrongSiteActor, "DECLINED"),
      /Unauthorized/
    );
    await assert.rejects(
      () => engine.promoteBackupDonor(scopedReq.requestId, matched.candidates[0].donorId, unscopedActor, "DECLINED"),
      /Unauthorized/
    );

    // HTTP routes also return 403 for cross-org coordinator JWT
    const wrongOrgToken = await signJWT(
      { userId: "coord-other-org", role: "coordinator", email: "other@raksha.ai", organizationId: "ORG-OTHER", siteId: "SITE-HYD" },
      JWT_SECRET,
      3600
    );
    const reviewRes = await reviewRequestRoute(
      new Request(`http://localhost:3000/api/coordination/requests/${scopedReq.requestId}/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: `raksha_token=${wrongOrgToken}` },
        body: JSON.stringify({ action: "APPROVE" }),
      }),
      { params: Promise.resolve({ requestId: scopedReq.requestId }) }
    );
    assert.equal(reviewRes.status, 403);

    const promoteRes = await promoteBackupRoute(
      new Request(`http://localhost:3000/api/coordination/requests/${scopedReq.requestId}/promote`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: `raksha_token=${wrongOrgToken}` },
        body: JSON.stringify({ failedDonorId: matched.candidates[0].donorId, reason: "DECLINED" }),
      }),
      { params: Promise.resolve({ requestId: scopedReq.requestId }) }
    );
    assert.equal(promoteRes.status, 403);

    // Matching organization-only coordinator -> allowed for org-matched request
    const orgApproved = await engine.coordinatorReview(scopedReq.requestId, "APPROVE", orgOnlyActor);
    assert.equal(orgApproved.status, "COORDINATOR_APPROVED");

    // Matching organization and site scope -> allowed
    const promoted = await engine.promoteBackupDonor(scopedReq.requestId, matched.candidates[0].donorId, orgSiteActor, "DECLINED");
    assert.equal(promoted.candidates.length, 3);
  } finally {
    setCoordinationEngineForTesting(null);
  }
});
