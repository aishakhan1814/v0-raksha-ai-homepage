import crypto from "crypto";
import { hashPasswordSync } from "../auth.ts";
import { extractNonEmptyString } from "../authorization/ownership.ts";

export const SANDBOX_ORG_ID = "ORG-SANDBOX-HYD";
export const SANDBOX_SITE_ID = "SITE-SANDBOX-01";
export const SANDBOX_ENVIRONMENT_LABEL = "SANDBOX_VERIFICATION";

export interface ProvisionSandboxOptions {
  accountPassword?: string;
}

export interface ProvisionSandboxResult {
  success: true;
  organizationId: string;
  siteId: string;
  isSynthetic: true;
  isDemo: false;
  syntheticEnvironment: string;
  coordinatorCount: number;
  staffCount: number;
  patientCount: number;
  donorCount: number;
  accounts: Array<{
    role: "patient" | "donor" | "coordinator" | "lab";
    userId: string;
    email: string;
    name: string;
    organizationId: string;
    siteId: string;
    isSynthetic: true;
    isDemo: false;
  }>;
  shortlistDonorsSummary: Array<{
    donorId: string;
    bloodType: string;
    city: string;
    hasLoginAccount: boolean;
  }>;
}

function buildSandboxDonors(now: string, passwordHash: string) {
  const donors = [
    {
      donorId: "DNR-SANDBOX-101",
      firstName: "Aarav",
      lastName: "Reddy (Sandbox)",
      name: "Aarav Reddy (Sandbox)",
      email: "sandbox.donor101@rakshai-sandbox.local",
      phone: "+919000110101",
      bloodType: "B+",
      city: "Hyderabad",
      state: "Telangana",
      latitude: 17.4239,
      longitude: 78.4483,
      hasConditions: "no",
      conditions: "",
      lastDonated: "2025-02-15",
      consentNotify: true,
      donationCount: 4,
      extendedAntigens: [],
      availability: ["available"],
      isActive: true,
      passwordHash,
      hasLoginAccount: true,
    },
    {
      donorId: "DNR-SANDBOX-102",
      firstName: "Meera",
      lastName: "Kulkarni (Sandbox)",
      name: "Meera Kulkarni (Sandbox)",
      email: "sandbox.donor102@rakshai-sandbox.local",
      phone: "+919000110102",
      bloodType: "O+",
      city: "Hyderabad",
      state: "Telangana",
      latitude: 17.4156,
      longitude: 78.4347,
      hasConditions: "no",
      conditions: "",
      lastDonated: "2025-03-01",
      consentNotify: true,
      donationCount: 3,
      extendedAntigens: [],
      availability: ["available"],
      isActive: true,
      passwordHash,
      hasLoginAccount: true,
    },
    {
      donorId: "DNR-SANDBOX-103",
      firstName: "Karthik",
      lastName: "Nair (Sandbox)",
      name: "Karthik Nair (Sandbox)",
      email: "sandbox.donor103@rakshai-sandbox.local",
      phone: "+919000110103",
      bloodType: "B+",
      city: "Hyderabad",
      state: "Telangana",
      latitude: 17.4412,
      longitude: 78.3914,
      hasConditions: "no",
      conditions: "",
      lastDonated: "2025-01-20",
      consentNotify: true,
      donationCount: 2,
      extendedAntigens: [],
      availability: ["available"],
      isActive: true,
      passwordHash: null,
      hasLoginAccount: false,
    },
    {
      donorId: "DNR-SANDBOX-104",
      firstName: "Divya",
      lastName: "Sharma (Sandbox)",
      name: "Divya Sharma (Sandbox)",
      email: "sandbox.donor104@rakshai-sandbox.local",
      phone: "+919000110104",
      bloodType: "O-",
      city: "Hyderabad",
      state: "Telangana",
      latitude: 17.3984,
      longitude: 78.4812,
      hasConditions: "no",
      conditions: "",
      lastDonated: "2025-02-10",
      consentNotify: true,
      donationCount: 2,
      extendedAntigens: [],
      availability: ["available"],
      isActive: true,
      passwordHash: null,
      hasLoginAccount: false,
    },
    {
      donorId: "DNR-SANDBOX-105",
      firstName: "Rohan",
      lastName: "Verma (Sandbox)",
      name: "Rohan Verma (Sandbox)",
      email: "sandbox.donor105@rakshai-sandbox.local",
      phone: "+919000110105",
      bloodType: "B-",
      city: "Hyderabad",
      state: "Telangana",
      latitude: 17.4504,
      longitude: 78.3808,
      hasConditions: "no",
      conditions: "",
      lastDonated: "2025-04-10",
      consentNotify: true,
      donationCount: 1,
      extendedAntigens: [],
      availability: ["available"],
      isActive: true,
      passwordHash: null,
      hasLoginAccount: false,
    },
    {
      donorId: "DNR-SANDBOX-106",
      firstName: "Ananya",
      lastName: "Iyer (Sandbox)",
      name: "Ananya Iyer (Sandbox)",
      email: "sandbox.donor106@rakshai-sandbox.local",
      phone: "+919000110106",
      bloodType: "B+",
      city: "Secunderabad",
      state: "Telangana",
      latitude: 17.4399,
      longitude: 78.4983,
      hasConditions: "no",
      conditions: "",
      lastDonated: "2025-02-05",
      consentNotify: true,
      donationCount: 5,
      extendedAntigens: [],
      availability: ["available"],
      isActive: true,
      passwordHash,
      hasLoginAccount: true,
    },
    {
      donorId: "DNR-SANDBOX-107",
      firstName: "Vikram",
      lastName: "Desai (Sandbox)",
      name: "Vikram Desai (Sandbox)",
      email: "sandbox.donor107@rakshai-sandbox.local",
      phone: "+919000110107",
      bloodType: "O+",
      city: "Hyderabad",
      state: "Telangana",
      latitude: 17.3616,
      longitude: 78.4747,
      hasConditions: "no",
      conditions: "",
      lastDonated: "2025-03-18",
      consentNotify: true,
      donationCount: 2,
      extendedAntigens: [],
      availability: ["available"],
      isActive: true,
      passwordHash: null,
      hasLoginAccount: false,
    },
  ];

  return donors.map((d) => ({
    donorId: d.donorId,
    donor_id: d.donorId,
    firstName: d.firstName,
    lastName: d.lastName,
    name: d.name,
    email: d.email,
    phone: d.phone,
    bloodType: d.bloodType,
    bloodGroup: d.bloodType,
    city: d.city,
    state: d.state,
    latitude: d.latitude,
    longitude: d.longitude,
    hasConditions: d.hasConditions,
    conditions: d.conditions,
    lastDonated: d.lastDonated,
    consentNotify: d.consentNotify,
    donationCount: d.donationCount,
    extendedAntigens: d.extendedAntigens,
    availability: d.availability,
    isActive: d.isActive,
    ...(d.passwordHash ? { passwordHash: d.passwordHash } : {}),
    hasLoginAccount: d.hasLoginAccount,
    organizationId: SANDBOX_ORG_ID,
    orgId: SANDBOX_ORG_ID,
    siteId: SANDBOX_SITE_ID,
    isSynthetic: true,
    isDemo: false,
    syntheticEnvironment: SANDBOX_ENVIRONMENT_LABEL,
    createdAt: now,
    updatedAt: now,
  }));
}

async function assertNoClinicalCollision(
  col: any,
  idQuery: Record<string, any>,
  email: string,
  label: string
) {
  const existingById = await col.findOne(idQuery);
  if (existingById && existingById.isSynthetic !== true) {
    throw new Error(`Conflict: Non-synthetic record already owns ${label}`);
  }
  const existingByEmail = await col.findOne({ email: email.toLowerCase() });
  if (existingByEmail && existingByEmail.isSynthetic !== true) {
    throw new Error(`Conflict: Non-synthetic record already owns email '${email}'`);
  }
}

export async function provisionSyntheticSandbox(
  db: any,
  options: ProvisionSandboxOptions = {}
): Promise<ProvisionSandboxResult> {
  if (!db || typeof db.collection !== "function") {
    throw new Error("Persistent database handle is required for sandbox provisioning");
  }

  const rawPassword = extractNonEmptyString(
    options.accountPassword || process.env.SANDBOX_ACCOUNT_PASSWORD
  );
  if (!rawPassword || rawPassword.length < 12) {
    throw new Error(
      "SANDBOX_ACCOUNT_PASSWORD (or accountPassword) must be at least 12 characters"
    );
  }

  const passwordHash = hashPasswordSync(rawPassword);
  const now = new Date().toISOString();

  const coordinatorDoc = {
    coordinatorId: "COORD-SANDBOX-01",
    email: "sandbox.coordinator@rakshai-sandbox.local",
    name: "Dr. Nandini Rao (Sandbox Coordinator)",
    role: "coordinator",
    organizationId: SANDBOX_ORG_ID,
    orgId: SANDBOX_ORG_ID,
    siteId: SANDBOX_SITE_ID,
    isSynthetic: true,
    isDemo: false,
    syntheticEnvironment: SANDBOX_ENVIRONMENT_LABEL,
    passwordHash,
    createdAt: now,
    updatedAt: now,
  };

  const labDoc = {
    staffId: "LAB-SANDBOX-01",
    userId: "LAB-SANDBOX-01",
    email: "sandbox.lab@rakshai-sandbox.local",
    name: "NIMS Hematology Lab (Sandbox)",
    role: "lab",
    organizationId: SANDBOX_ORG_ID,
    orgId: SANDBOX_ORG_ID,
    siteId: SANDBOX_SITE_ID,
    isSynthetic: true,
    isDemo: false,
    syntheticEnvironment: SANDBOX_ENVIRONMENT_LABEL,
    passwordHash,
    createdAt: now,
    updatedAt: now,
  };

  const patientDoc = {
    patientId: "PAT-SANDBOX-001",
    email: "sandbox.patient@rakshai-sandbox.local",
    phone: "+919000110001",
    firstName: "Riya",
    lastName: "Menon (Sandbox)",
    name: "Riya Menon (Sandbox)",
    bloodType: "B+",
    bloodGroup: "B+",
    city: "Hyderabad",
    state: "Telangana",
    latitude: 17.4239,
    longitude: 78.4483,
    hospital: "Rainbow Children's Hospital, Banjara Hills",
    diagnosis: "Beta Thalassemia Major",
    diagnosisSource: "clinician_verified",
    age: 11,
    antibodyHistoryStatus: "not_recorded",
    antibodyHistorySource: "not_recorded",
    organizationId: SANDBOX_ORG_ID,
    orgId: SANDBOX_ORG_ID,
    siteId: SANDBOX_SITE_ID,
    isSynthetic: true,
    isDemo: false,
    syntheticEnvironment: SANDBOX_ENVIRONMENT_LABEL,
    passwordHash,
    createdAt: now,
    updatedAt: now,
  };

  const donorDocs = buildSandboxDonors(now, passwordHash);

  await assertNoClinicalCollision(
    db.collection("coordinators"),
    { coordinatorId: coordinatorDoc.coordinatorId },
    coordinatorDoc.email,
    coordinatorDoc.coordinatorId
  );
  await assertNoClinicalCollision(
    db.collection("staff_users"),
    { $or: [{ staffId: labDoc.staffId }, { userId: labDoc.userId }] },
    labDoc.email,
    labDoc.staffId
  );
  await assertNoClinicalCollision(
    db.collection("patients"),
    { patientId: patientDoc.patientId },
    patientDoc.email,
    patientDoc.patientId
  );

  for (const donor of donorDocs) {
    await assertNoClinicalCollision(
      db.collection("donors"),
      { donorId: donor.donorId },
      donor.email,
      donor.donorId
    );
  }

  await db.collection("coordinators").updateOne(
    { coordinatorId: coordinatorDoc.coordinatorId },
    { $set: coordinatorDoc },
    { upsert: true }
  );

  await db.collection("staff_users").updateOne(
    { staffId: labDoc.staffId },
    { $set: labDoc },
    { upsert: true }
  );

  await db.collection("patients").updateOne(
    { patientId: patientDoc.patientId },
    { $set: patientDoc },
    { upsert: true }
  );

  for (const donor of donorDocs) {
    await db.collection("donors").updateOne(
      { donorId: donor.donorId },
      { $set: donor },
      { upsert: true }
    );
  }

  return {
    success: true,
    organizationId: SANDBOX_ORG_ID,
    siteId: SANDBOX_SITE_ID,
    isSynthetic: true,
    isDemo: false,
    syntheticEnvironment: SANDBOX_ENVIRONMENT_LABEL,
    coordinatorCount: 1,
    staffCount: 1,
    patientCount: 1,
    donorCount: donorDocs.length,
    accounts: [
      {
        role: "patient",
        userId: patientDoc.patientId,
        email: patientDoc.email,
        name: patientDoc.name,
        organizationId: SANDBOX_ORG_ID,
        siteId: SANDBOX_SITE_ID,
        isSynthetic: true,
        isDemo: false,
      },
      {
        role: "coordinator",
        userId: coordinatorDoc.coordinatorId,
        email: coordinatorDoc.email,
        name: coordinatorDoc.name,
        organizationId: SANDBOX_ORG_ID,
        siteId: SANDBOX_SITE_ID,
        isSynthetic: true,
        isDemo: false,
      },
      {
        role: "lab",
        userId: labDoc.staffId,
        email: labDoc.email,
        name: labDoc.name,
        organizationId: SANDBOX_ORG_ID,
        siteId: SANDBOX_SITE_ID,
        isSynthetic: true,
        isDemo: false,
      },
      ...donorDocs
        .filter((d) => d.hasLoginAccount)
        .map((d) => ({
          role: "donor" as const,
          userId: d.donorId,
          email: d.email,
          name: d.name,
          organizationId: SANDBOX_ORG_ID,
          siteId: SANDBOX_SITE_ID,
          isSynthetic: true as const,
          isDemo: false as const,
        })),
    ],
    shortlistDonorsSummary: donorDocs.map((d) => ({
      donorId: d.donorId,
      bloodType: d.bloodType,
      city: d.city,
      hasLoginAccount: d.hasLoginAccount,
    })),
  };
}

export function verifySandboxProvisionSecret(
  providedSecret: string | null | undefined,
  configuredSecret: string | null | undefined
): boolean {
  const cleanConfigured = extractNonEmptyString(configuredSecret);
  const cleanProvided = extractNonEmptyString(providedSecret);
  if (!cleanConfigured || cleanConfigured.length < 24 || !cleanProvided) {
    return false;
  }
  const digestA = crypto.createHash("sha256").update(cleanConfigured).digest();
  const digestB = crypto.createHash("sha256").update(cleanProvided).digest();
  return crypto.timingSafeEqual(digestA, digestB);
}
