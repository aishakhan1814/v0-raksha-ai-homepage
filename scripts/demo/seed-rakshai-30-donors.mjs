import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { MongoClient } from "mongodb";
import { hashPasswordSync } from "../../lib/auth.ts";
import { selectMongoDatabase } from "../../lib/mongodb.ts";
import {
  assertIsolatedDemoDatabaseTarget,
  DEMO_ORG_ID,
  DEMO_SITE_ID,
  DemoIsolationError,
} from "../../lib/demo/seed.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_DATASET_PATH = path.resolve(__dirname, "../../data/demo/rakshai_30_donors.json");

const REQUIRED_BLOOD_GROUPS = ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"];
const VALID_HISTORY_TYPES = new Set(["FIRST_TIME", "PREVIOUS_DONOR"]);
const EXPECTED_DEMO_LABEL = "SIMULATED_ACADEMIC_DEMO";

export function loadDemoDonorDataset(datasetPath = DEFAULT_DATASET_PATH) {
  const raw = fs.readFileSync(datasetPath, "utf8");
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error("Dataset JSON must be an array of donor records.");
  }
  return parsed;
}

export function validateDemoDonorDataset(records) {
  const errors = [];

  if (!Array.isArray(records) || records.length !== 30) {
    errors.push(`Expected exactly 30 donor records, found ${Array.isArray(records) ? records.length : 0}.`);
    return { valid: false, errors, summary: null };
  }

  const donorIds = new Set();
  const phones = new Set();
  const emails = new Set();
  const bloodGroupsFound = new Set();

  let loginEnabledCount = 0;
  let matchingOnlyCount = 0;

  for (let i = 0; i < records.length; i++) {
    const d = records[i];
    const label = d?.donorId || `index[${i}]`;

    if (typeof d?.donorId !== "string" || !d.donorId.trim()) {
      errors.push(`${label}: missing or invalid donorId.`);
    } else if (donorIds.has(d.donorId)) {
      errors.push(`${label}: duplicate donorId '${d.donorId}'.`);
    } else {
      donorIds.add(d.donorId);
    }

    if ("password" in d) {
      errors.push(`${label}: plaintext 'password' field must not be present.`);
    }
    if ("passwordHash" in d) {
      errors.push(`${label}: 'passwordHash' must not be pre-stored in JSON dataset.`);
    }

    if (d?.loginEnabled === true) {
      loginEnabledCount += 1;
    } else if (d?.loginEnabled === false) {
      matchingOnlyCount += 1;
    } else {
      errors.push(`${label}: 'loginEnabled' must be a boolean (true for 7 login accounts, false for 23 matching-only).`);
    }

    // Required string fields
    for (const field of ["firstName", "lastName", "phone", "email", "bloodType", "bloodGroup", "blood_group", "city", "hasConditions", "registrationDate"]) {
      if (typeof d?.[field] !== "string" || !d[field].trim()) {
        errors.push(`${label}: missing or invalid required string field '${field}'.`);
      }
    }

    // Duplicate phone / email checks
    if (typeof d?.phone === "string" && d.phone.trim()) {
      const normalizedPhone = d.phone.trim().replace(/\s+/g, "");
      if (phones.has(normalizedPhone)) {
        errors.push(`${label}: duplicate phone '${d.phone}'.`);
      } else {
        phones.add(normalizedPhone);
      }
    }
    if (typeof d?.email === "string" && d.email.trim()) {
      const normalizedEmail = d.email.trim().toLowerCase();
      if (emails.has(normalizedEmail)) {
        errors.push(`${label}: duplicate email '${d.email}'.`);
      } else {
        emails.add(normalizedEmail);
      }
    }

    // Blood group checks
    if (typeof d?.bloodType === "string" && REQUIRED_BLOOD_GROUPS.includes(d.bloodType)) {
      bloodGroupsFound.add(d.bloodType);
    } else {
      errors.push(`${label}: invalid bloodType '${d?.bloodType}'.`);
    }
    if (d?.bloodGroup !== d?.bloodType) {
      errors.push(`${label}: bloodGroup ('${d?.bloodGroup}') must match bloodType ('${d?.bloodType}').`);
    }

    // Coordinates & Hyderabad-only locality checks
    if (
      typeof d?.latitude !== "number" ||
      typeof d?.longitude !== "number" ||
      !Number.isFinite(d.latitude) ||
      !Number.isFinite(d.longitude) ||
      d.latitude < 17.2 ||
      d.latitude > 17.65 ||
      d.longitude < 78.2 ||
      d.longitude > 78.7
    ) {
      errors.push(`${label}: coordinates (${d?.latitude}, ${d?.longitude}) must be valid Greater Hyderabad coordinates.`);
    }
    if (typeof d?.city !== "string" || !d.city.toLowerCase().includes("hyderabad")) {
      errors.push(`${label}: city ('${d?.city}') must be within Hyderabad.`);
    }
    if (typeof d?.locality !== "string" || !d.locality.trim()) {
      errors.push(`${label}: missing or invalid Hyderabad locality.`);
    }
    if (d?.state !== "Telangana") {
      errors.push(`${label}: state ('${d?.state}') must be 'Telangana'.`);
    }

    // Consent & boolean fields
    for (const boolField of ["consentShare", "consentNotify", "consentData", "consentAge", "emailVerified"]) {
      if (typeof d?.[boolField] !== "boolean") {
        errors.push(`${label}: '${boolField}' must be a boolean.`);
      }
    }

    // Donation history type (optional null for missing-history test case)
    if (d?.donationHistoryType !== null && d?.donationHistoryType !== undefined) {
      if (!VALID_HISTORY_TYPES.has(d.donationHistoryType)) {
        errors.push(`${label}: invalid donationHistoryType '${d.donationHistoryType}'.`);
      }
    }

    // Demo & scope tags
    if (d?.isDemo !== true) {
      errors.push(`${label}: isDemo must be true.`);
    }
    if (d?.demoLabel !== EXPECTED_DEMO_LABEL) {
      errors.push(`${label}: demoLabel must be '${EXPECTED_DEMO_LABEL}'.`);
    }
    if (d?.organizationId !== DEMO_ORG_ID || d?.orgId !== DEMO_ORG_ID) {
      errors.push(`${label}: organizationId/orgId must be '${DEMO_ORG_ID}'.`);
    }
    if (d?.siteId !== DEMO_SITE_ID) {
      errors.push(`${label}: siteId must be '${DEMO_SITE_ID}'.`);
    }
  }

  if (donorIds.size !== 30) {
    errors.push(`Expected 30 unique donorIds, found ${donorIds.size}.`);
  }
  if (loginEnabledCount !== 7) {
    errors.push(`Expected exactly 7 login-enabled records, found ${loginEnabledCount}.`);
  }
  if (matchingOnlyCount !== 23) {
    errors.push(`Expected exactly 23 matching-only records, found ${matchingOnlyCount}.`);
  }
  for (const bg of REQUIRED_BLOOD_GROUPS) {
    if (!bloodGroupsFound.has(bg)) {
      errors.push(`Missing required blood group '${bg}' across dataset.`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    summary: {
      totalRecords: records.length,
      uniqueDonorIds: donorIds.size,
      loginEnabledCount,
      matchingOnlyCount,
      bloodGroupsRepresented: REQUIRED_BLOOD_GROUPS.filter((bg) => bloodGroupsFound.has(bg)),
      uniquePhones: phones.size,
      uniqueEmails: emails.size,
    },
  };
}

export function prepareDonorDocumentsForPersistence(records, demoPassword) {
  const nowIso = new Date().toISOString();
  const loginAccounts = [];

  const documents = records.map((record) => {
    const { loginEnabled, ...rest } = record;
    const baseDoc = {
      ...rest,
      hasConditions: String(rest.hasConditions).trim().toLowerCase(),
      email: String(rest.email).trim().toLowerCase(),
      phone: String(rest.phone).trim(),
      updatedAt: nowIso,
    };

    if (loginEnabled === true) {
      const passwordHash = hashPasswordSync(demoPassword);
      loginAccounts.push({
        donorId: baseDoc.donorId,
        email: baseDoc.email,
        phone: baseDoc.phone,
        bloodType: baseDoc.bloodType,
        city: baseDoc.city,
        password: demoPassword,
      });
      return {
        ...baseDoc,
        passwordHash,
      };
    }

    return baseDoc;
  });

  // Final safety check: ensure zero plaintext passwords in prepared persistence documents
  for (const doc of documents) {
    if ("password" in doc) {
      throw new Error(`Security violation: plaintext password detected in prepared document for ${doc.donorId}.`);
    }
  }

  return { documents, loginAccounts };
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const isDryRun = args.has("--dry-run");

  const records = loadDemoDonorDataset();
  const validation = validateDemoDonorDataset(records);

  if (!validation.valid) {
    console.error("Dry-run validation FAILED:");
    for (const err of validation.errors) {
      console.error(` - ${err}`);
    }
    process.exit(1);
  }

  if (isDryRun) {
    // Dry-run validates prepared documents without connecting to MongoDB or printing any passwords.
    const syntheticHashCheck = prepareDonorDocumentsForPersistence(records, "DRY_RUN_VALIDATION_PLACEHOLDER_12");
    const hashedCount = syntheticHashCheck.documents.filter((d) => typeof d.passwordHash === "string" && d.passwordHash.startsWith("scrypt$")).length;
    const unhashedCount = syntheticHashCheck.documents.filter((d) => !("passwordHash" in d)).length;
    if (hashedCount !== 7 || unhashedCount !== 23) {
      console.error(`Dry-run preparation mismatch: hashed=${hashedCount}, matchingOnly=${unhashedCount}`);
      process.exit(1);
    }

    console.log(
      JSON.stringify(
        {
          mode: "dry-run",
          valid: true,
          ...validation.summary,
          preparedHashedAccounts: hashedCount,
          preparedMatchingOnlyRecords: unhashedCount,
          plaintextPasswordsInDocuments: 0,
        },
        null,
        2
      )
    );
    return;
  }

  // Live local demo seed mode
  const { databaseName } = assertIsolatedDemoDatabaseTarget();
  if (databaseName !== "raksha_demo") {
    throw new DemoIsolationError(
      `30-donor seed requires database 'raksha_demo', got '${databaseName}'.`
    );
  }

  const demoPassword = process.env.DEMO_ACCOUNT_PASSWORD;
  if (typeof demoPassword !== "string" || demoPassword.length < 12) {
    throw new DemoIsolationError(
      "Demo seeding requires DEMO_ACCOUNT_PASSWORD (at least 12 characters) in local environment configuration."
    );
  }

  const uri = process.env.MONGODB_URI?.trim();
  const { documents, loginAccounts } = prepareDonorDocumentsForPersistence(records, demoPassword);

  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000, connectTimeoutMS: 5000 });
  await client.connect();
  try {
    const db = selectMongoDatabase(client, { uri, databaseName });
    const donorsCol = db.collection("donors");

    let upsertedCount = 0;
    let modifiedCount = 0;
    let matchedCount = 0;

    for (const doc of documents) {
      const result = await donorsCol.updateOne(
        { donorId: doc.donorId },
        {
          $set: doc,
          $setOnInsert: { createdAt: new Date().toISOString() },
        },
        { upsert: true }
      );
      upsertedCount += result.upsertedCount || 0;
      modifiedCount += result.modifiedCount || 0;
      matchedCount += result.matchedCount || 0;
    }

    console.log(
      JSON.stringify(
        {
          success: true,
          databaseName,
          collection: "donors",
          totalProcessed: documents.length,
          upsertedCount,
          matchedCount,
          modifiedCount,
        },
        null,
        2
      )
    );

    console.log("\n=== 7 LOGIN-ENABLED DEMO DONOR CREDENTIALS (LOCAL TERMINAL ONLY) ===");
    for (const acct of loginAccounts) {
      console.log(
        `${acct.donorId} | ${acct.bloodType} | ${acct.city} | email: ${acct.email} | phone: ${acct.phone} | password: ${acct.password}`
      );
    }
  } finally {
    await client.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().catch((err) => {
    console.error("30-donor demo seed blocked or failed:", err?.message || err);
    process.exit(1);
  });
}
