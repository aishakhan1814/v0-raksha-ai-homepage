import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "node:test";

import { CoordinationStore } from "../lib/coordination/store.ts";
import { CoordinationEngine, setCoordinationEngineForTesting } from "../lib/coordination/engine.ts";
import { NotificationDispatcher } from "../lib/coordination/notifications/dispatcher.ts";
import { MockNotificationProvider } from "../lib/coordination/notifications/mock-provider.ts";
import { signJWT, JWT_SECRET } from "../lib/auth.ts";
import { getPersistentDb } from "../lib/mongodb.ts";
import {
  GET as timelineGet,
  buildSanitizedTimelineForRequest,
} from "../app/api/patient/[patientId]/timeline/route.ts";

let testDataDir;
beforeEach(() => {
  testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rakshai-c4-timeline-"));
});
afterEach(() => {
  setCoordinationEngineForTesting(null);
  if (testDataDir) fs.rmSync(testDataDir, { recursive: true, force: true });
  testDataDir = undefined;
});

async function createHarness() {
  const store = new CoordinationStore({ dataDir: testDataDir, useMongo: false });
  const dispatcher = new NotificationDispatcher({
    provider: new MockNotificationProvider(),
    maxRetries: 1,
    initialBackoffMs: 5,
  });
  const engine = new CoordinationEngine(store, dispatcher);
  setCoordinationEngineForTesting(engine);

  store.setDonors([
    {
      donorId: "DNR-C4-SECRET-001",
      firstName: "SecretDonorFirst",
      lastName: "SecretDonorLast",
      bloodType: "B+",
      city: "Hyderabad",
      phone: "+919876543210",
      hasConditions: "no",
      lastDonated: "2024-01-01",
      consentNotify: true,
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    },
  ]);

  const db = await getPersistentDb();
  await db.collection("patients").deleteMany({ patientId: "PAT-C4-A" });
  await db.collection("patients").deleteMany({ patientId: "PAT-C4-B" });
  await db.collection("coordinators").deleteMany({ coordinatorId: "COORD-APOLLO-C4" });

  await db.collection("patients").insertMany([
    {
      patientId: "PAT-C4-A",
      firstName: "Aarav",
      lastName: "Sharma",
      email: "pat.c4.a@example.test",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    },
    {
      patientId: "PAT-C4-B",
      firstName: "Diya",
      lastName: "Rao",
      email: "pat.c4.b@example.test",
      organizationId: "ORG-OTHER",
      siteId: "SITE-BLR",
    },
  ]);

  await db.collection("coordinators").insertOne({
    coordinatorId: "COORD-APOLLO-C4",
    email: "coord.c4@apollo.test",
    role: "coordinator",
    organizationId: "ORG-APOLLO",
    siteId: "SITE-HYD",
  });

  return { store, engine };
}

test("C4.1 Returns chronological milestones for own request with zero donor PII or staff internals", async () => {
  const { engine } = await createHarness();
  const coordActor = {
    userId: "COORD-APOLLO-C4",
    role: "coordinator",
    organizationId: "ORG-APOLLO",
    siteId: "SITE-HYD",
  };
  const bcActor = {
    userId: "BC-STAFF-SECRET-9",
    role: "blood_centre",
    organizationId: "ORG-APOLLO",
    siteId: "SITE-HYD",
  };
  const labActor = {
    userId: "LAB-STAFF-SECRET-7",
    role: "lab",
    organizationId: "ORG-APOLLO",
    siteId: "SITE-HYD",
  };

  const req = await engine.createRequest(
    {
      patientId: "PAT-C4-A",
      patientName: "Aarav Sharma",
      bloodGroup: "B+",
      city: "Hyderabad",
      hospital: "Apollo Hospital",
      unitsRequired: 1,
      urgency: "URGENT",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
      antibodyHistoryStatus: "recorded",
      antibodyHistory: [],
    },
    coordActor
  );
  await engine.assignCoordinator(req.requestId, coordActor);
  await engine.generateMatches(req.requestId, coordActor);
  await engine.coordinatorReview(req.requestId, "APPROVE", coordActor, {
    selectedDonorIds: ["DNR-C4-SECRET-001"],
  });
  await engine.dispatchOutreach(req.requestId, coordActor);
  await engine.recordDonorResponse(
    req.requestId,
    "DNR-C4-SECRET-001",
    "ACCEPTED",
    { userId: "DNR-C4-SECRET-001", role: "donor" },
    "Accepted"
  );
  await engine.recordScreeningOutcome(req.requestId, "DNR-C4-SECRET-001", "PASSED", bcActor);
  await engine.recordDonation(req.requestId, "DNR-C4-SECRET-001", "UNIT-SECRET-777", bcActor, {
    collectedUnits: 1,
    collectedAt: new Date(Date.now() - 30_000).toISOString(),
  });
  await engine.recordCrossmatch(req.requestId, "UNIT-SECRET-777", true, labActor, {
    notes: "Internal lab note: IAT negative",
  });
  await engine.authorizeUnit(req.requestId, "UNIT-SECRET-777", labActor, {
    notes: "Internal clearance note",
  });
  await new Promise((r) => setTimeout(r, 5));
  await engine.completeRequest(req.requestId, coordActor, "Completed");

  const patAToken = signJWT(
    { userId: "PAT-C4-A", email: "pat.c4.a@example.test", role: "patient" },
    JWT_SECRET
  );
  const res = await timelineGet(
    new Request("http://localhost/api/patient/PAT-C4-A/timeline", {
      headers: { Authorization: `Bearer ${patAToken}` },
    }),
    { params: Promise.resolve({ patientId: "PAT-C4-A" }) }
  );
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.success, true);
  assert.equal(data.requests.length, 1);

  const labels = data.requests[0].events.map((e) => e.label);
  assert.deepEqual(labels, [
    "Request Submitted",
    "Coordinator Assigned",
    "Compatibility Check",
    "Donors Invited",
    "Donor Accepted",
    "Screening Passed",
    "Donation Completed",
    "Crossmatch Compatible",
    "Unit Authorized",
    "Transfusion Fulfilled",
  ]);

  // Verify chronological timestamps
  const timestamps = data.requests[0].events.map((e) => Date.parse(e.timestamp));
  for (let i = 1; i < timestamps.length; i++) {
    assert.ok(timestamps[i] >= timestamps[i - 1], "Timeline events must be chronologically sorted");
  }

  // Zero donor PII or internal staff/unit leaks
  const serialized = JSON.stringify(data);
  for (const forbidden of [
    "DNR-C4-SECRET-001",
    "SecretDonorFirst",
    "SecretDonorLast",
    "9876543210",
    "UNIT-SECRET-777",
    "BC-STAFF-SECRET-9",
    "LAB-STAFF-SECRET-7",
    "Internal lab note",
    "Internal clearance note",
  ]) {
    assert.equal(serialized.includes(forbidden), false, `Timeline leaked forbidden field: ${forbidden}`);
  }
});

test("C4.2 Enforces ownership, denies cross-patient and unauthorized roles, and enforces coordinator org/site scope", async () => {
  await createHarness();

  // Unauthenticated -> 401
  assert.equal(
    (
      await timelineGet(new Request("http://localhost/api/patient/PAT-C4-A/timeline"), {
        params: Promise.resolve({ patientId: "PAT-C4-A" }),
      })
    ).status,
    401
  );

  // Patient B requesting Patient A's timeline -> 403
  const patBToken = signJWT(
    { userId: "PAT-C4-B", email: "pat.c4.b@example.test", role: "patient" },
    JWT_SECRET
  );
  assert.equal(
    (
      await timelineGet(
        new Request("http://localhost/api/patient/PAT-C4-A/timeline", {
          headers: { Authorization: `Bearer ${patBToken}` },
        }),
        { params: Promise.resolve({ patientId: "PAT-C4-A" }) }
      )
    ).status,
    403
  );

  // Non-patient/non-coordinator roles -> 403
  for (const role of ["donor", "blood_centre", "lab"]) {
    const token = signJWT({ userId: `USER-${role}`, role }, JWT_SECRET);
    assert.equal(
      (
        await timelineGet(
          new Request("http://localhost/api/patient/PAT-C4-A/timeline", {
            headers: { Authorization: `Bearer ${token}` },
          }),
          { params: Promise.resolve({ patientId: "PAT-C4-A" }) }
        )
      ).status,
      403
    );
  }

  // Cross-org coordinator requesting Patient A -> 403
  const otherCoordToken = signJWT(
    {
      userId: "COORD-OTHER",
      role: "coordinator",
      organizationId: "ORG-OTHER",
      siteId: "SITE-HYD",
    },
    JWT_SECRET
  );
  assert.equal(
    (
      await timelineGet(
        new Request("http://localhost/api/patient/PAT-C4-A/timeline", {
          headers: { Authorization: `Bearer ${otherCoordToken}` },
        }),
        { params: Promise.resolve({ patientId: "PAT-C4-A" }) }
      )
    ).status,
    403
  );

  // Authorized same-org/site coordinator -> 200
  const validCoordToken = signJWT(
    {
      userId: "COORD-APOLLO-C4",
      email: "coord.c4@apollo.test",
      role: "coordinator",
      organizationId: "ORG-APOLLO",
      siteId: "SITE-HYD",
    },
    JWT_SECRET
  );
  assert.equal(
    (
      await timelineGet(
        new Request("http://localhost/api/patient/PAT-C4-A/timeline", {
          headers: { Authorization: `Bearer ${validCoordToken}` },
        }),
        { params: Promise.resolve({ patientId: "PAT-C4-A" }) }
      )
    ).status,
    200
  );
});

test("C4.3 Deduplicates repeated event IDs and handles missing/empty history honestly without fabrication", async () => {
  await createHarness();

  const syntheticRequest = {
    requestId: "REQ-C4-DEDUP",
    status: "CREATED",
    input: {
      patientId: "PAT-C4-A",
      patientName: "Aarav Sharma",
      bloodGroup: "B+",
      city: "Hyderabad",
      hospital: "Apollo Hospital",
    },
    candidates: [],
    approvedCandidateIds: [],
    requiredDonors: 1,
    acceptedDonorsCount: 0,
    declinedDonorsCount: 0,
    isEscalated: false,
    auditTrail: [
      {
        eventId: "EVT-1",
        timestamp: "2026-12-06T08:05:00.000Z",
        fromStatus: "CREATED",
        toStatus: "CREATED",
        action: "SCREENING_PASSED",
        actorRole: "blood_centre",
        actorId: "BC-1",
        metadata: { clinicalEventId: "CLN-1" },
      },
      {
        eventId: "EVT-1",
        timestamp: "2026-12-06T08:05:00.000Z",
        fromStatus: "CREATED",
        toStatus: "CREATED",
        action: "SCREENING_PASSED",
        actorRole: "blood_centre",
        actorId: "BC-1",
        metadata: { clinicalEventId: "CLN-1" },
      },
      {
        eventId: "EVT-0",
        timestamp: "2026-12-06T08:00:00.000Z",
        fromStatus: "CREATED",
        toStatus: "CREATED",
        action: "REQUEST_CREATED",
        actorRole: "patient",
        actorId: "PAT-C4-A",
      },
    ],
    clinicalEvents: [
      {
        clinicalEventId: "CLN-1",
        type: "SCREENING",
        requestId: "REQ-C4-DEDUP",
        donorId: "DNR-1",
        outcome: "PASSED",
        recordedBy: "BC-1",
        recordedByRole: "blood_centre",
        verifiedAt: "2026-12-06T08:05:00.000Z",
      },
    ],
    notifications: [],
    createdAt: "2026-12-06T08:00:00.000Z",
    updatedAt: "2026-12-06T08:05:00.000Z",
  };

  const timeline = buildSanitizedTimelineForRequest(syntheticRequest);
  assert.equal(timeline.events.length, 2);
  assert.equal(timeline.events[0].eventId, "EVT-0");
  assert.equal(timeline.events[1].eventId, "EVT-1");

  // Missing history stays empty without fabricating events
  const emptyTimeline = buildSanitizedTimelineForRequest({
    ...syntheticRequest,
    auditTrail: [],
    clinicalEvents: [],
  });
  assert.deepEqual(emptyTimeline.events, []);

  // Patient with zero persisted requests returns empty requests array
  const patAToken = signJWT(
    { userId: "PAT-C4-A", email: "pat.c4.a@example.test", role: "patient" },
    JWT_SECRET
  );
  const emptyRes = await timelineGet(
    new Request("http://localhost/api/patient/PAT-C4-A/timeline", {
      headers: { Authorization: `Bearer ${patAToken}` },
    }),
    { params: Promise.resolve({ patientId: "PAT-C4-A" }) }
  );
  assert.equal(emptyRes.status, 200);
  const emptyData = await emptyRes.json();
  assert.deepEqual(emptyData.requests, []);
});
