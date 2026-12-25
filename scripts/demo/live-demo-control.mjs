import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getPersistentDb } from "../../lib/mongodb.ts";
import { hashPasswordSync } from "../../lib/auth.ts";
import {
  DEMO_ORG_ID,
  DEMO_REQUEST_ID,
  DEMO_SITE_ID,
} from "../../lib/demo/seed.ts";
import {
  LIVE_DEMO_STATE_COLLECTION,
  LIVE_DEMO_STATE_DOC_ID,
} from "../../lib/demo/live-gate.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_DATASET_PATH = path.resolve(__dirname, "../../data/demo/rakshai_30_donors.json");

const DEMO_COLLECTIONS_TO_CLEAN = [
  "patients",
  "donors",
  "coordinators",
  "staff_users",
  "blood_requests",
  "coordination_audit_logs",
  "in_app_notifications",
  "appointments",
  "pre_lab_reports",
  "transfusion_cycles",
  "donor_opt_outs",
  "idempotency_keys",
  "revoked_sessions",
  "chat_history",
  "org_rag_documents",
  "org_rag_chunks",
  "org_rag_audit_logs",
];

function buildDemoCleanupFilter(collectionName) {
  const demoIdRegex = /^(COORD-DEMO-|LAB-DEMO-|BC-DEMO-|PAT-DEMO-|DNR-DEMO-|REQ-DEMO-)/;
  if (collectionName === "blood_requests") {
    return {
      $or: [
        { isDemo: true },
        { "input.organizationId": DEMO_ORG_ID },
        { "input.patientId": /^PAT-DEMO-/ },
        { requestId: /^REQ-DEMO-/ },
      ],
    };
  }
  if (collectionName === "coordination_audit_logs") {
    return {
      $or: [
        { isDemo: true },
        { actorId: demoIdRegex },
        { requestId: /^REQ-DEMO-/ },
      ],
    };
  }
  if (collectionName === "in_app_notifications") {
    return {
      $or: [
        { isDemo: true },
        { userId: demoIdRegex },
        { requestId: /^REQ-DEMO-/ },
      ],
    };
  }
  if (collectionName === "appointments" || collectionName === "pre_lab_reports") {
    return {
      $or: [
        { isDemo: true },
        { donorId: /^DNR-DEMO-/ },
        { patientId: /^PAT-DEMO-/ },
        { requestId: /^REQ-DEMO-/ },
      ],
    };
  }
  if (collectionName === "revoked_sessions") {
    return { userId: demoIdRegex };
  }
  if (collectionName === "idempotency_keys") {
    return {
      $or: [
        { isDemo: true },
        { key: /REQ-DEMO-|DNR-DEMO-/ },
      ],
    };
  }
  if (collectionName === "coordinators") {
    return { $or: [{ isDemo: true }, { coordinatorId: /^COORD-DEMO-/ }] };
  }
  if (collectionName === "staff_users") {
    return { $or: [{ isDemo: true }, { staffId: /^(BC-DEMO-|LAB-DEMO-)/ }] };
  }
  if (collectionName === "patients") {
    return { $or: [{ isDemo: true }, { patientId: /^PAT-DEMO-/ }] };
  }
  if (collectionName === "donors") {
    return { $or: [{ isDemo: true }, { donorId: /^DNR-DEMO-/ }] };
  }
  return { isDemo: true };
}

export async function startLiveDemo(db, options = {}) {
  const password = options.password ?? process.env.DEMO_ACCOUNT_PASSWORD;
  if (typeof password !== "string" || password.trim().length < 12) {
    throw new Error(
      "DEMO_ACCOUNT_PASSWORD must be set (minimum 12 characters) to start the live demo."
    );
  }

  const nowIso = new Date().toISOString();
  const passwordHash = hashPasswordSync(password);

  await db.collection(LIVE_DEMO_STATE_COLLECTION).updateOne(
    { _id: LIVE_DEMO_STATE_DOC_ID },
    {
      $set: {
        active: true,
        startedAt: nowIso,
        demoOrgId: DEMO_ORG_ID,
        demoSiteId: DEMO_SITE_ID,
      },
    },
    { upsert: true }
  );

  // 1. Coordinator, Blood Centre, Lab
  await db.collection("coordinators").updateOne(
    { coordinatorId: "COORD-DEMO-01" },
    {
      $set: {
        coordinatorId: "COORD-DEMO-01",
        email: "demo.coordinator@demo.rakshai.local",
        name: "Demo Coordinator (Synthetic)",
        role: "coordinator",
        organizationId: DEMO_ORG_ID,
        orgId: DEMO_ORG_ID,
        siteId: DEMO_SITE_ID,
        passwordHash,
        emailVerified: true,
        isDemo: true,
        isSynthetic: true,
        updatedAt: nowIso,
      },
      $setOnInsert: { createdAt: nowIso },
    },
    { upsert: true }
  );

  await db.collection("staff_users").updateOne(
    { staffId: "BC-DEMO-01", role: "blood_centre" },
    {
      $set: {
        staffId: "BC-DEMO-01",
        email: "demo.bloodcentre@demo.rakshai.local",
        name: "Demo Blood Centre (Synthetic)",
        role: "blood_centre",
        organizationId: DEMO_ORG_ID,
        orgId: DEMO_ORG_ID,
        siteId: DEMO_SITE_ID,
        passwordHash,
        emailVerified: true,
        isDemo: true,
        isSynthetic: true,
        updatedAt: nowIso,
      },
      $setOnInsert: { createdAt: nowIso },
    },
    { upsert: true }
  );

  await db.collection("staff_users").updateOne(
    { staffId: "LAB-DEMO-01", role: "lab" },
    {
      $set: {
        staffId: "LAB-DEMO-01",
        email: "demo.lab@demo.rakshai.local",
        name: "Demo Laboratory (Synthetic)",
        role: "lab",
        organizationId: DEMO_ORG_ID,
        orgId: DEMO_ORG_ID,
        siteId: DEMO_SITE_ID,
        passwordHash,
        emailVerified: true,
        isDemo: true,
        isSynthetic: true,
        updatedAt: nowIso,
      },
      $setOnInsert: { createdAt: nowIso },
    },
    { upsert: true }
  );

  // 2. Demo Patient
  await db.collection("patients").updateOne(
    { patientId: "PAT-DEMO-001" },
    {
      $set: {
        patientId: "PAT-DEMO-001",
        email: "demo.patient@demo.rakshai.local",
        name: "Aarav Demo Patient (Synthetic)",
        firstName: "Aarav",
        lastName: "Demo (Synthetic)",
        bloodGroup: "B+",
        city: "Hyderabad",
        phone: "+919000000199",
        organizationId: DEMO_ORG_ID,
        orgId: DEMO_ORG_ID,
        siteId: DEMO_SITE_ID,
        passwordHash,
        emailVerified: true,
        isDemo: true,
        isSynthetic: true,
        updatedAt: nowIso,
      },
      $setOnInsert: { createdAt: nowIso },
    },
    { upsert: true }
  );

  // 3. 30-Donor Matching Pool + 7 Login-Enabled Demo Donors (DNR-DEMO-101..107)
  const datasetPath = options.datasetPath || DEFAULT_DATASET_PATH;
  const donorRecords = JSON.parse(fs.readFileSync(datasetPath, "utf8"));
  for (const donor of donorRecords) {
    const isLoginEnabled = donor.loginEnabled === true;
    await db.collection("donors").updateOne(
      { donorId: donor.donorId },
      {
        $set: {
          ...donor,
          organizationId: DEMO_ORG_ID,
          orgId: DEMO_ORG_ID,
          siteId: DEMO_SITE_ID,
          emailVerified: true,
          isDemo: true,
          isSynthetic: true,
          demoLabel: "SIMULATED_ACADEMIC_DEMO",
          ...(isLoginEnabled ? { passwordHash } : {}),
          updatedAt: nowIso,
        },
        $setOnInsert: { createdAt: nowIso },
      },
      { upsert: true }
    );
  }

  // 4. Sample Demo Blood Request
  await db.collection("blood_requests").updateOne(
    { requestId: DEMO_REQUEST_ID },
    {
      $setOnInsert: {
        requestId: DEMO_REQUEST_ID,
        status: "CREATED",
        isDemo: true,
        isSynthetic: true,
        demoLabel: "SIMULATED_ACADEMIC_DEMO",
        input: {
          patientId: "PAT-DEMO-001",
          patientName: "Aarav Demo Patient (Synthetic)",
          bloodGroup: "B+",
          city: "Hyderabad",
          latitude: 17.4948,
          longitude: 78.3996,
          unitsRequired: 1,
          urgency: "URGENT",
          hospital: "Apollo Clinic Kukatpally (Demo)",
          antibodyHistory: [],
          antibodyHistoryStatus: "recorded",
          organizationId: DEMO_ORG_ID,
          orgId: DEMO_ORG_ID,
          siteId: DEMO_SITE_ID,
        },
        candidates: [],
        backupCandidates: [],
        approvedCandidateIds: [],
        requiredDonors: 1,
        acceptedDonorsCount: 0,
        declinedDonorsCount: 0,
        notifications: [],
        auditTrail: [],
        clinicalEvents: [],
        collectedUnits: [],
        unitAuthorized: false,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    },
    { upsert: true }
  );

  return {
    active: true,
    databaseName: db.databaseName,
    donorsSeeded: donorRecords.length,
    loginAccounts: {
      patient: "demo.patient@demo.rakshai.local",
      donor: "demo.donor103@demo.rakshai.local (101-107)",
      coordinator: "demo.coordinator@demo.rakshai.local",
      bloodCentre: "demo.bloodcentre@demo.rakshai.local",
      lab: "demo.lab@demo.rakshai.local",
    },
  };
}

export async function stopLiveDemo(db) {
  await db.collection(LIVE_DEMO_STATE_COLLECTION).deleteOne({ _id: LIVE_DEMO_STATE_DOC_ID });

  const deletedCounts = {};
  for (const colName of DEMO_COLLECTIONS_TO_CLEAN) {
    const res = await db.collection(colName).deleteMany(buildDemoCleanupFilter(colName));
    deletedCounts[colName] = res?.deletedCount ?? 0;
  }

  return {
    active: false,
    databaseName: db.databaseName,
    deletedCounts,
  };
}

export async function getLiveDemoStatus(db) {
  const state = await db
    .collection(LIVE_DEMO_STATE_COLLECTION)
    .findOne({ _id: LIVE_DEMO_STATE_DOC_ID });
  const demoCounts = {};
  for (const colName of DEMO_COLLECTIONS_TO_CLEAN) {
    demoCounts[colName] = await db
      .collection(colName)
      .countDocuments(buildDemoCleanupFilter(colName));
  }
  return {
    active: Boolean(state?.active === true),
    databaseName: db.databaseName,
    startedAt: state?.startedAt ?? null,
    demoCounts,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const doStart = args.includes("--start");
  const doStop = args.includes("--stop");
  const doStatus = args.includes("--status");

  if (!doStart && !doStop && !doStatus) {
    console.error("Usage: node --env-file=.env.local --experimental-strip-types scripts/demo/live-demo-control.mjs [--start | --stop | --status]");
    process.exit(1);
  }

  const db = await getPersistentDb();
  try {
    if (doStart) {
      const result = await startLiveDemo(db);
      console.log(JSON.stringify({ action: "START", ...result }, null, 2));
    } else if (doStop) {
      const result = await stopLiveDemo(db);
      console.log(JSON.stringify({ action: "STOP", ...result }, null, 2));
    } else {
      const result = await getLiveDemoStatus(db);
      console.log(JSON.stringify({ action: "STATUS", ...result }, null, 2));
    }
  } finally {
    if (typeof db?.client?.close === "function") {
      await db.client.close();
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error("Live demo control failed:", err.message);
    process.exit(1);
  });
}
