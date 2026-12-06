import { hashPasswordSync } from "../auth.ts";
import { resolveMongoDatabaseName } from "../mongodb.ts";
import type { BloodRequestRecord } from "../coordination/types.ts";

export class DemoIsolationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DemoIsolationError";
  }
}

export const ALLOWED_LOCAL_DEMO_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
export const ALLOWED_DEMO_DB_NAMES = new Set(["raksha_demo", "raksha_demo_local", "raksha_test"]);

export const DEMO_ORG_ID = "ORG-DEMO-LOCAL";
export const DEMO_SITE_ID = "SITE-DEMO-01";
export const DEMO_REQUEST_ID = "REQ-DEMO-C1C4-001";

export function assertIsolatedDemoDatabaseTarget(options: {
  uri?: string;
  databaseName?: string;
  db?: any;
} = {}): { mode: "in_memory_test" | "local_mongodb"; databaseName: string } {
  if (process.env.ENABLE_DEMO_MODE !== "true") {
    throw new DemoIsolationError("Demo mode requires ENABLE_DEMO_MODE=true.");
  }

  if (
    process.env.NODE_ENV === "production" ||
    Boolean(process.env.VERCEL) ||
    process.env.VERCEL_ENV === "production" ||
    process.env.VERCEL_ENV === "preview"
  ) {
    throw new DemoIsolationError("Demo mode is strictly forbidden in Vercel or production environments.");
  }

  if (Boolean(process.env.NODE_TEST_CONTEXT) && options.db?.isInMemory === true) {
    return { mode: "in_memory_test", databaseName: "raksha_test_in_memory" };
  }

  const rawUri = (options.uri ?? process.env.MONGODB_URI ?? "").trim();
  if (!rawUri) {
    throw new DemoIsolationError("Demo mode requires an explicit local mongodb:// URI.");
  }
  if (/^mongodb\+srv:/i.test(rawUri)) {
    throw new DemoIsolationError("Demo mode rejects mongodb+srv:// remote cluster URIs.");
  }
  if (!/^mongodb:\/\//i.test(rawUri)) {
    throw new DemoIsolationError("Demo mode requires a valid local mongodb:// URI.");
  }

  // Parse host list between mongodb://[userinfo@] and /[db][?query]
  const withoutScheme = rawUri.replace(/^mongodb:\/\//i, "");
  const authorityAndRest = withoutScheme.split("/")[0] || "";
  const hostPortPart = authorityAndRest.includes("@")
    ? authorityAndRest.split("@").slice(1).join("@")
    : authorityAndRest;
  const hosts = hostPortPart.split(",").map((h) => h.trim()).filter(Boolean);

  if (hosts.length === 0) {
    throw new DemoIsolationError("Demo mode could not verify MongoDB host.");
  }

  for (const hostEntry of hosts) {
    const hostname = hostEntry.startsWith("[")
      ? hostEntry.slice(0, hostEntry.indexOf("]") + 1).toLowerCase()
      : hostEntry.split(":")[0].toLowerCase();
    if (!ALLOWED_LOCAL_DEMO_HOSTS.has(hostname)) {
      throw new DemoIsolationError(
        `Demo mode rejected non-loopback MongoDB host '${hostname}'. Only localhost/127.0.0.1 is permitted.`
      );
    }
  }

  const effectiveDbName = resolveMongoDatabaseName({
    uri: rawUri,
    databaseName: options.databaseName ?? process.env.MONGODB_DB_NAME,
  });

  if (!ALLOWED_DEMO_DB_NAMES.has(effectiveDbName)) {
    throw new DemoIsolationError(
      `Demo mode rejected database '${effectiveDbName}'. Allowed demo databases: ${Array.from(ALLOWED_DEMO_DB_NAMES).join(", ")}.`
    );
  }

  if (options.db?.databaseName && options.db.databaseName !== effectiveDbName) {
    throw new DemoIsolationError(
      `Demo mode database handle mismatch: expected '${effectiveDbName}', got '${options.db.databaseName}'.`
    );
  }

  return { mode: "local_mongodb", databaseName: effectiveDbName };
}

export interface DemoCredentials {
  coordinator: { id: string; email: string; password: string };
  bloodCentre: { id: string; email: string; password: string };
  lab: { id: string; email: string; password: string };
  patient: { id: string; email: string; password: string };
}

export async function seedDemoData(options: {
  db: any;
  uri?: string;
  databaseName?: string;
  demoPassword?: string;
}): Promise<{
  success: true;
  databaseName: string;
  organizationId: string;
  siteId: string;
  requestId: string;
  credentials: DemoCredentials;
}> {
  const verified = assertIsolatedDemoDatabaseTarget({
    uri: options.uri,
    databaseName: options.databaseName,
    db: options.db,
  });

  const rawDemoPassword = options.demoPassword ?? process.env.DEMO_ACCOUNT_PASSWORD;
  if (typeof rawDemoPassword !== "string" || rawDemoPassword.length < 12) {
    throw new DemoIsolationError(
      "Demo seeding requires DEMO_ACCOUNT_PASSWORD (at least 12 characters) in local environment configuration."
    );
  }
  const demoPassword = rawDemoPassword;

  const nowIso = new Date().toISOString();
  const passwordHash = hashPasswordSync(demoPassword);

  const credentials: DemoCredentials = {
    coordinator: { id: "COORD-DEMO-01", email: "demo.coordinator@demo.rakshai.local", password: demoPassword },
    bloodCentre: { id: "BC-DEMO-01", email: "demo.bloodcentre@demo.rakshai.local", password: demoPassword },
    lab: { id: "LAB-DEMO-01", email: "demo.lab@demo.rakshai.local", password: demoPassword },
    patient: { id: "PAT-DEMO-001", email: "demo.patient@demo.rakshai.local", password: demoPassword },
  };

  await options.db.collection("coordinators").updateOne(
    { coordinatorId: credentials.coordinator.id },
    {
      $setOnInsert: {
        coordinatorId: credentials.coordinator.id,
        email: credentials.coordinator.email,
        name: "Demo Coordinator (Simulated)",
        role: "coordinator",
        organizationId: DEMO_ORG_ID,
        orgId: DEMO_ORG_ID,
        siteId: DEMO_SITE_ID,
        passwordHash,
        isDemo: true,
        demoLabel: "SIMULATED_ACADEMIC_DEMO",
        createdAt: nowIso,
      },
    },
    { upsert: true }
  );

  await options.db.collection("staff_users").updateOne(
    { staffId: credentials.bloodCentre.id, role: "blood_centre" },
    {
      $setOnInsert: {
        staffId: credentials.bloodCentre.id,
        email: credentials.bloodCentre.email,
        name: "Demo Blood Centre Staff (Simulated)",
        role: "blood_centre",
        organizationId: DEMO_ORG_ID,
        orgId: DEMO_ORG_ID,
        siteId: DEMO_SITE_ID,
        passwordHash,
        isDemo: true,
        demoLabel: "SIMULATED_ACADEMIC_DEMO",
        createdAt: nowIso,
      },
    },
    { upsert: true }
  );

  await options.db.collection("staff_users").updateOne(
    { staffId: credentials.lab.id, role: "lab" },
    {
      $setOnInsert: {
        staffId: credentials.lab.id,
        email: credentials.lab.email,
        name: "Demo Lab Staff (Simulated)",
        role: "lab",
        organizationId: DEMO_ORG_ID,
        orgId: DEMO_ORG_ID,
        siteId: DEMO_SITE_ID,
        passwordHash,
        isDemo: true,
        demoLabel: "SIMULATED_ACADEMIC_DEMO",
        createdAt: nowIso,
      },
    },
    { upsert: true }
  );

  await options.db.collection("patients").updateOne(
    { patientId: credentials.patient.id },
    {
      $setOnInsert: {
        patientId: credentials.patient.id,
        firstName: "Demo Patient",
        lastName: "(Simulated)",
        email: credentials.patient.email,
        phone: "+910000000001",
        bloodGroup: "B+",
        city: "Demo City",
        hospital: "Demo Academic Medical Centre (Simulated)",
        organizationId: DEMO_ORG_ID,
        orgId: DEMO_ORG_ID,
        siteId: DEMO_SITE_ID,
        antibodyHistoryStatus: "recorded",
        antibodyHistory: [],
        emailVerified: true,
        passwordHash,
        isDemo: true,
        demoLabel: "SIMULATED_ACADEMIC_DEMO",
        createdAt: nowIso,
      },
    },
    { upsert: true }
  );

  const demoDonors = [
    {
      donorId: "DNR-DEMO-001",
      firstName: "Demo Donor 1",
      lastName: "(Simulated)",
      bloodType: "B+",
      city: "Demo City",
      latitude: 12.9716,
      longitude: 77.5946,
      phone: "+910000000101",
      hasConditions: "no",
      lastDonated: "2024-01-01",
      consentNotify: false,
      organizationId: DEMO_ORG_ID,
      orgId: DEMO_ORG_ID,
      siteId: DEMO_SITE_ID,
      isDemo: true,
      demoLabel: "SIMULATED_ACADEMIC_DEMO",
      createdAt: nowIso,
    },
    {
      donorId: "DNR-DEMO-002",
      firstName: "Demo Donor 2",
      lastName: "(Simulated)",
      bloodType: "O+",
      city: "Demo City",
      latitude: 12.9716,
      longitude: 77.5946,
      phone: "+910000000102",
      hasConditions: "no",
      lastDonated: "2023-11-15",
      consentNotify: false,
      organizationId: DEMO_ORG_ID,
      orgId: DEMO_ORG_ID,
      siteId: DEMO_SITE_ID,
      isDemo: true,
      demoLabel: "SIMULATED_ACADEMIC_DEMO",
      createdAt: nowIso,
    },
  ];

  for (const donor of demoDonors) {
    await options.db.collection("donors").updateOne(
      { donorId: donor.donorId },
      { $setOnInsert: donor },
      { upsert: true }
    );
    await options.db.collection("donors").updateOne(
      { donorId: donor.donorId, isDemo: true, latitude: { $exists: false } },
      { $set: { latitude: donor.latitude, longitude: donor.longitude } }
    );
  }

  const demoRequest: BloodRequestRecord & { isDemo: true; demoLabel: string } = {
    requestId: DEMO_REQUEST_ID,
    status: "ACCEPTED_FULFILLED",
    organizationId: DEMO_ORG_ID,
    orgId: DEMO_ORG_ID,
    siteId: DEMO_SITE_ID,
    isDemo: true,
    demoLabel: "SIMULATED_ACADEMIC_DEMO",
    input: {
      patientId: credentials.patient.id,
      patientName: "Demo Patient (Simulated)",
      bloodGroup: "B+",
      city: "Demo City",
      unitsRequired: 1,
      urgency: "URGENT",
      hospital: "Demo Academic Medical Centre (Simulated)",
      antibodyHistoryStatus: "recorded",
      antibodyHistory: [],
      organizationId: DEMO_ORG_ID,
      orgId: DEMO_ORG_ID,
      siteId: DEMO_SITE_ID,
    },
    candidates: [
      {
        donorId: "DNR-DEMO-001",
        donorName: "Demo Donor 1 (Simulated)",
        bloodGroup: "B+",
        city: "Demo City",
        distanceKm: 2,
        isAboCompatible: true,
        isAntigenCompatible: true,
        alloimmunizationRisk: "LOW",
        compositeScore: 95,
        clinicalScore: 95,
        daysSinceLastDonation: 300,
        activityStatus: "ACTIVE",
        selectedForOutreach: true,
        responseStatus: "ACCEPTED",
        tier: "PRIMARY",
        respondedAt: nowIso,
        responseChannel: "SIMULATED",
        isSimulated: true,
      },
    ],
    backupCandidates: [
      {
        donorId: "DNR-DEMO-002",
        donorName: "Demo Donor 2 (Simulated)",
        bloodGroup: "O+",
        city: "Demo City",
        distanceKm: 4,
        isAboCompatible: true,
        isAntigenCompatible: true,
        alloimmunizationRisk: "LOW",
        compositeScore: 88,
        clinicalScore: 88,
        daysSinceLastDonation: 350,
        activityStatus: "ACTIVE",
        selectedForOutreach: false,
        responseStatus: "PENDING",
        tier: "BACKUP",
        isSimulated: true,
      },
    ],
    clinicalMatchingStatus: { status: "READY" },
    approvedCandidateIds: ["DNR-DEMO-001"],
    requiredDonors: 1,
    acceptedDonorsCount: 1,
    declinedDonorsCount: 0,
    isEscalated: false,
    auditTrail: [
      {
        eventId: "EVT-DEMO-CREATED-001",
        timestamp: nowIso,
        fromStatus: "CREATED",
        toStatus: "CREATED",
        action: "REQUEST_CREATED",
        actorRole: "patient",
        actorId: credentials.patient.id,
        reason: "Simulated academic demo request created",
        metadata: { requestId: DEMO_REQUEST_ID, isDemo: true },
      },
      {
        eventId: "EVT-DEMO-ACCEPTED-001",
        timestamp: nowIso,
        fromStatus: "AWAITING_RESPONSES",
        toStatus: "ACCEPTED_FULFILLED",
        action: "DONOR_ACCEPTED",
        actorRole: "donor",
        actorId: "DNR-DEMO-001",
        reason: "Simulated donor acceptance (no outreach dispatched)",
        metadata: { requestId: DEMO_REQUEST_ID, isDemo: true },
      },
    ],
    notifications: [],
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  await options.db.collection("blood_requests").updateOne(
    { requestId: DEMO_REQUEST_ID },
    { $setOnInsert: demoRequest },
    { upsert: true }
  );

  return {
    success: true,
    databaseName: verified.databaseName,
    organizationId: DEMO_ORG_ID,
    siteId: DEMO_SITE_ID,
    requestId: DEMO_REQUEST_ID,
    credentials,
  };
}
