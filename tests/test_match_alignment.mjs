import test, { afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { POST as matchPost } from "../app/api/match/route.ts";
import { signJWT, JWT_SECRET } from "../lib/auth.ts";
import { getPersistentDb } from "../lib/mongodb.ts";
import { CoordinationEngine, setCoordinationEngineForTesting } from "../lib/coordination/engine.ts";
import { CoordinationStore } from "../lib/coordination/store.ts";
import { NotificationDispatcher } from "../lib/coordination/notifications/dispatcher.ts";
import { MockNotificationProvider } from "../lib/coordination/notifications/mock-provider.ts";

let dataDir;
let store;
let engine;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rakshai-match-test-"));
  store = new CoordinationStore({ dataDir, useMongo: false });
  const dispatcher = new NotificationDispatcher({
    provider: new MockNotificationProvider(),
    maxRetries: 0,
    store,
  });
  engine = new CoordinationEngine(store, dispatcher);
  setCoordinationEngineForTesting(engine);
});

afterEach(() => {
  setCoordinationEngineForTesting(null);
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  dataDir = undefined;
});

function postMatch(body, token) {
  return matchPost(
    new Request("http://localhost/api/match", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    })
  );
}

async function seedCoordinator(db, suffix, orgId = "ORG-M", siteId = "SITE-M1") {
  const coordinatorId = `COORD-MATCH-${suffix}`;
  const email = `match.${suffix}@raksha.ai`;
  await db.collection("coordinators").insertOne({
    coordinatorId,
    email,
    role: "coordinator",
    ...(orgId ? { orgId } : {}),
    ...(siteId ? { siteId } : {}),
  });
  return signJWT({ userId: coordinatorId, email, role: "coordinator" }, JWT_SECRET);
}

test("1. Hard clinical filters reject ABO/RhD-incompatible, antigen-conflicting, deferred, and <90d donors", async () => {
  const db = await getPersistentDb();
  const suffix = Date.now();
  const coordToken = await seedCoordinator(db, `clin-${suffix}`, "ORG-CLIN", "SITE-CLIN");

  const dayMs = 24 * 60 * 60 * 1000;
  const oldDate = new Date(Date.now() - 120 * dayMs).toISOString().split("T")[0];
  const recentDate = new Date(Date.now() - 30 * dayMs).toISOString().split("T")[0];

  await db.collection("donors").insertMany([
    {
      donorId: `D-OK-${suffix}`,
      firstName: "Eligible",
      lastName: "Donor",
      bloodGroup: "O-",
      city: "Hyderabad",
      phone: "+919876501001",
      email: "ok@example.test",
      hasConditions: "no",
      lastDonated: oldDate,
      extendedAntigens: ["K-", "E-"],
      consentNotify: true,
      orgId: "ORG-CLIN",
      siteId: "SITE-CLIN",
    },
    {
      donorId: `D-ABO-BAD-${suffix}`,
      firstName: "Wrong",
      lastName: "Abo",
      bloodGroup: "AB+",
      city: "Hyderabad",
      hasConditions: "no",
      lastDonated: oldDate,
      extendedAntigens: ["K-"],
      orgId: "ORG-CLIN",
      siteId: "SITE-CLIN",
    },
    {
      donorId: `D-KELL-BAD-${suffix}`,
      firstName: "Kell",
      lastName: "Conflict",
      bloodGroup: "O+",
      city: "Hyderabad",
      hasConditions: "no",
      lastDonated: oldDate,
      extendedAntigens: ["Kell"],
      orgId: "ORG-CLIN",
      siteId: "SITE-CLIN",
    },
    {
      donorId: `D-DEFERRED-${suffix}`,
      firstName: "Deferred",
      lastName: "Donor",
      bloodGroup: "O+",
      city: "Hyderabad",
      hasConditions: "no",
      eligibilityStatus: "Not Eligible",
      lastDonated: oldDate,
      extendedAntigens: ["K-"],
      orgId: "ORG-CLIN",
      siteId: "SITE-CLIN",
    },
    {
      donorId: `D-INTERVAL-${suffix}`,
      firstName: "Recent",
      lastName: "Interval",
      bloodGroup: "O+",
      city: "Hyderabad",
      hasConditions: "no",
      lastDonated: recentDate,
      extendedAntigens: ["K-"],
      orgId: "ORG-CLIN",
      siteId: "SITE-CLIN",
    },
  ]);

  const res = await postMatch(
    { blood_group: "A+", city: "Hyderabad", antibody_history: ["Kell"] },
    coordToken
  );
  assert.equal(res.status, 200);
  const data = await res.json();

  assert.equal(data.success, true);
  assert.deepEqual(
    data.top_matches.map((m) => m.donor_id),
    [`D-OK-${suffix}`]
  );
  // PII must never be exposed in match response
  assert.equal(data.top_matches[0].donor_phone, undefined);
  assert.equal(data.top_matches[0].donor_email, undefined);
  assert.ok(data.clinical_disclaimer);
});

test("2. Consent fail-closed (missing, null, false rejected; true allowed) and opt-out restrictions are enforced", async () => {
  const db = await getPersistentDb();
  const suffix = Date.now();
  const coordToken = await seedCoordinator(db, `opt-${suffix}`, "ORG-OPT", "SITE-OPT");

  const oldDate = new Date(Date.now() - 120 * 24 * 60 * 60 * 1000).toISOString().split("T")[0];
  const optedOutId = `D-OPTEDOUT-${suffix}`;
  const noConsentId = `D-NOCONSENT-${suffix}`;
  const missingConsentId = `D-MISSINGCONSENT-${suffix}`;
  const nullConsentId = `D-NULLCONSENT-${suffix}`;
  const okId = `D-CONSENTOK-${suffix}`;

  await db.collection("donors").insertMany([
    {
      donorId: optedOutId,
      firstName: "OptedOut",
      lastName: "Donor",
      bloodGroup: "O+",
      city: "Hyderabad",
      phone: "+919876501011",
      hasConditions: "no",
      lastDonated: oldDate,
      consentNotify: true,
      orgId: "ORG-OPT",
      siteId: "SITE-OPT",
    },
    {
      donorId: noConsentId,
      firstName: "NoConsent",
      lastName: "Donor",
      bloodGroup: "O+",
      city: "Hyderabad",
      phone: "+919876501012",
      hasConditions: "no",
      lastDonated: oldDate,
      consentNotify: false,
      orgId: "ORG-OPT",
      siteId: "SITE-OPT",
    },
    {
      donorId: missingConsentId,
      firstName: "MissingConsent",
      lastName: "Donor",
      bloodGroup: "O+",
      city: "Hyderabad",
      phone: "+919876501014",
      hasConditions: "no",
      lastDonated: oldDate,
      orgId: "ORG-OPT",
      siteId: "SITE-OPT",
    },
    {
      donorId: nullConsentId,
      firstName: "NullConsent",
      lastName: "Donor",
      bloodGroup: "O+",
      city: "Hyderabad",
      phone: "+919876501015",
      hasConditions: "no",
      lastDonated: oldDate,
      consentNotify: null,
      orgId: "ORG-OPT",
      siteId: "SITE-OPT",
    },
    {
      donorId: okId,
      firstName: "ConsentOk",
      lastName: "Donor",
      bloodGroup: "O+",
      city: "Hyderabad",
      phone: "+919876501013",
      hasConditions: "no",
      lastDonated: oldDate,
      consentNotify: true,
      orgId: "ORG-OPT",
      siteId: "SITE-OPT",
    },
  ]);

  await store.saveDonorOptOut({
    donorId: optedOutId,
    phoneNormalized: "+919876501011",
    optedOutAt: new Date().toISOString(),
    source: "SMS",
    rawKeyword: "STOP",
  });

  const res = await postMatch({ blood_group: "O+", city: "Hyderabad", antibodyHistoryStatus: "negative" }, coordToken);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.deepEqual(
    data.top_matches.map((m) => m.donor_id),
    [okId]
  );
});

test("3. Organization and site isolation prevents cross-scope and unscoped donor leakage", async () => {
  const db = await getPersistentDb();
  const suffix = Date.now();
  const coordToken = await seedCoordinator(db, `scope-${suffix}`, "ORG-A", "SITE-A1");
  const oldDate = new Date(Date.now() - 120 * 24 * 60 * 60 * 1000).toISOString().split("T")[0];

  await db.collection("donors").insertMany([
    { donorId: `D-SA1-${suffix}`, firstName: "Match", lastName: "A1", bloodGroup: "O+", city: "Hyderabad", hasConditions: "no", lastDonated: oldDate, consentNotify: true, orgId: "ORG-A", siteId: "SITE-A1" },
    { donorId: `D-SA2-${suffix}`, firstName: "Other", lastName: "A2", bloodGroup: "O+", city: "Hyderabad", hasConditions: "no", lastDonated: oldDate, consentNotify: true, orgId: "ORG-A", siteId: "SITE-A2" },
    { donorId: `D-SB1-${suffix}`, firstName: "Other", lastName: "B1", bloodGroup: "O+", city: "Hyderabad", hasConditions: "no", lastDonated: oldDate, consentNotify: true, orgId: "ORG-B", siteId: "SITE-A1" },
    { donorId: `D-UNSC-${suffix}`, firstName: "Unscoped", lastName: "D", bloodGroup: "O+", city: "Hyderabad", hasConditions: "no", lastDonated: oldDate, consentNotify: true },
  ]);

  const res = await postMatch({ blood_group: "O+", city: "Hyderabad", antibodyHistoryStatus: "negative" }, coordToken);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.deepEqual(
    data.top_matches.map((m) => m.donor_id),
    [`D-SA1-${suffix}`]
  );
});

test("4. Missing or invalid clinical data and missing auth/scope fail closed", async () => {
  assert.equal((await postMatch({ blood_group: "O+", city: "Hyderabad" })).status, 401);

  const db = await getPersistentDb();
  const suffix = Date.now();
  const coordToken = await seedCoordinator(db, `invalid-${suffix}`, "ORG-INV", "SITE-INV");

  assert.equal((await postMatch({ city: "Hyderabad", antibodyHistoryStatus: "negative" }, coordToken)).status, 400);
  assert.equal((await postMatch({ blood_group: "XYZ", city: "Hyderabad", antibodyHistoryStatus: "negative" }, coordToken)).status, 400);
  assert.equal((await postMatch({ blood_group: "O+", antibodyHistoryStatus: "negative" }, coordToken)).status, 400);
  assert.equal(
    (await postMatch({ blood_group: "O+", city: "UnknownCityNowhere", antibodyHistoryStatus: "negative" }, coordToken)).status,
    409
  );
  assert.equal(
    (await postMatch({ blood_group: "O+", city: "Hyderabad" }, coordToken)).status,
    409
  );
  assert.equal(
    (await postMatch({ blood_group: "O+", city: "Hyderabad", antibody_history: [] }, coordToken)).status,
    409
  );
  assert.equal(
    (await postMatch({ blood_group: "O+", city: "Hyderabad", antibodyHistoryStatus: "not_recorded" }, coordToken)).status,
    409
  );
});

test("5. /api/match and CoordinationEngine produce identical candidate eligibility decisions", async () => {
  const db = await getPersistentDb();
  const suffix = Date.now();
  const coordToken = await seedCoordinator(db, `parity-${suffix}`, "ORG-PAR", "SITE-PAR");
  const oldDate = new Date(Date.now() - 120 * 24 * 60 * 60 * 1000).toISOString().split("T")[0];

  const donors = [
    { donorId: `D-P1-${suffix}`, firstName: "P1", lastName: "Ok", bloodGroup: "O-", city: "Hyderabad", hasConditions: "no", lastDonated: oldDate, consentNotify: true, extendedAntigens: ["K-"], orgId: "ORG-PAR", siteId: "SITE-PAR" },
    { donorId: `D-P2-${suffix}`, firstName: "P2", lastName: "Ok", bloodGroup: "A-", city: "Secunderabad", hasConditions: "no", lastDonated: oldDate, consentNotify: true, extendedAntigens: ["K-"], orgId: "ORG-PAR", siteId: "SITE-PAR" },
    { donorId: `D-P3-${suffix}`, firstName: "P3", lastName: "Kell", bloodGroup: "O-", city: "Hyderabad", hasConditions: "no", lastDonated: oldDate, consentNotify: true, extendedAntigens: ["Kell"], orgId: "ORG-PAR", siteId: "SITE-PAR" },
    { donorId: `D-P4-${suffix}`, firstName: "P4", lastName: "Future", bloodGroup: "O-", city: "Hyderabad", hasConditions: "no", lastDonated: "2099-01-01", consentNotify: true, extendedAntigens: ["K-"], orgId: "ORG-PAR", siteId: "SITE-PAR" },
  ];
  await db.collection("donors").insertMany(donors);
  store.getDonors = async () => donors;

  const reqRecord = {
    requestId: `REQ-PAR-${suffix}`,
    status: "CREATED",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    input: {
      patientId: "PAT-PAR",
      patientName: "Parity Patient",
      bloodGroup: "A+",
      city: "Hyderabad",
      hospital: "Apollo",
      urgency: "URGENT",
      antibodyHistory: ["Kell"],
    },
    candidates: [],
    auditTrail: [],
  };
  await store.saveRequest(reqRecord);

  const engineMatched = await engine.generateMatches(reqRecord.requestId, {
    userId: `COORD-MATCH-parity-${suffix}`,
    role: "coordinator",
  });
  const engineIds = engineMatched.candidates.map((c) => c.donorId).sort();

  const apiRes = await postMatch(
    { blood_group: "A+", city: "Hyderabad", antibody_history: ["Kell"] },
    coordToken
  );
  assert.equal(apiRes.status, 200);
  const apiData = await apiRes.json();
  const apiIds = apiData.top_matches.map((m) => m.donor_id).sort();

  assert.deepEqual(apiIds, engineIds);
  assert.deepEqual(apiIds, [`D-P1-${suffix}`, `D-P2-${suffix}`].sort());
});

test("6. Anti-K and extended phenotype filter rejects positive, empty, null, malformed, unverified, and ambiguous data", async () => {
  const db = await getPersistentDb();
  const suffix = Date.now();
  const coordToken = await seedCoordinator(db, `pheno-${suffix}`, "ORG-PH", "SITE-PH");
  const oldDate = new Date(Date.now() - 120 * 24 * 60 * 60 * 1000).toISOString().split("T")[0];

  await db.collection("donors").insertMany([
    { donorId: `D-PH-KNEG-${suffix}`, firstName: "KNeg", lastName: "Only", bloodGroup: "O-", city: "Hyderabad", hasConditions: "no", lastDonated: oldDate, consentNotify: true, extendedAntigens: ["K-"], orgId: "ORG-PH", siteId: "SITE-PH" },
    { donorId: `D-PH-KENEG-${suffix}`, firstName: "KENeg", lastName: "Both", bloodGroup: "O-", city: "Hyderabad", hasConditions: "no", lastDonated: oldDate, consentNotify: true, extendedAntigens: ["K-", "E-"], orgId: "ORG-PH", siteId: "SITE-PH" },
    { donorId: `D-PH-KPOS-${suffix}`, firstName: "KPos", lastName: "D", bloodGroup: "O-", city: "Hyderabad", hasConditions: "no", lastDonated: oldDate, consentNotify: true, extendedAntigens: ["K+"], orgId: "ORG-PH", siteId: "SITE-PH" },
    { donorId: `D-PH-EMPTY-${suffix}`, firstName: "Empty", lastName: "D", bloodGroup: "O-", city: "Hyderabad", hasConditions: "no", lastDonated: oldDate, consentNotify: true, extendedAntigens: [], orgId: "ORG-PH", siteId: "SITE-PH" },
    { donorId: `D-PH-NULL-${suffix}`, firstName: "Null", lastName: "D", bloodGroup: "O-", city: "Hyderabad", hasConditions: "no", lastDonated: oldDate, consentNotify: true, extendedAntigens: null, orgId: "ORG-PH", siteId: "SITE-PH" },
    { donorId: `D-PH-MAL-${suffix}`, firstName: "Mal", lastName: "D", bloodGroup: "O-", city: "Hyderabad", hasConditions: "no", lastDonated: oldDate, consentNotify: true, extendedAntigens: [123], orgId: "ORG-PH", siteId: "SITE-PH" },
    { donorId: `D-PH-UNVER-${suffix}`, firstName: "Unver", lastName: "D", bloodGroup: "O-", city: "Hyderabad", hasConditions: "no", lastDonated: oldDate, consentNotify: true, extendedAntigens: ["C+"], orgId: "ORG-PH", siteId: "SITE-PH" },
    { donorId: `D-PH-AMBIG-${suffix}`, firstName: "Ambig", lastName: "D", bloodGroup: "O-", city: "Hyderabad", hasConditions: "no", lastDonated: oldDate, consentNotify: true, extendedAntigens: ["K-", "Kell"], orgId: "ORG-PH", siteId: "SITE-PH" },
  ]);

  // Anti-K ("Kell"): only verified K-negative donors pass
  const kellRes = await postMatch({ blood_group: "A+", city: "Hyderabad", antibody_history: ["Kell"] }, coordToken);
  assert.equal(kellRes.status, 200);
  const kellData = await kellRes.json();
  assert.deepEqual(
    kellData.top_matches.map((m) => m.donor_id).sort(),
    [`D-PH-KENEG-${suffix}`, `D-PH-KNEG-${suffix}`].sort()
  );

  // Combined Kell + Anti-E: requires both K- and E-
  const multiRes = await postMatch({ blood_group: "A+", city: "Hyderabad", antibody_history: ["Kell", "Anti-E"] }, coordToken);
  assert.equal(multiRes.status, 200);
  const multiData = await multiRes.json();
  assert.deepEqual(
    multiData.top_matches.map((m) => m.donor_id),
    [`D-PH-KENEG-${suffix}`]
  );
});

test("7. External ML response cannot downgrade canonical risk, inject arbitrary fields/PII, or add ineligible donors", async () => {
  const db = await getPersistentDb();
  const suffix = Date.now();
  const coordToken = await seedCoordinator(db, `ml-${suffix}`, "ORG-ML", "SITE-ML");
  const oldDate = new Date(Date.now() - 120 * 24 * 60 * 60 * 1000).toISOString().split("T")[0];

  const eligibleId = `D-ML-OK-${suffix}`;
  const ineligibleId = `D-ML-BAD-${suffix}`;

  await db.collection("donors").insertMany([
    {
      donorId: eligibleId,
      firstName: "Canonical",
      lastName: "Donor",
      bloodGroup: "O+",
      city: "Hyderabad",
      phone: "+919876501111",
      email: "canon@example.test",
      hasConditions: "no",
      lastDonated: oldDate,
      consentNotify: true,
      extendedAntigens: ["K-"],
      orgId: "ORG-ML",
      siteId: "SITE-ML",
    },
    {
      donorId: ineligibleId,
      firstName: "Ineligible",
      lastName: "Donor",
      bloodGroup: "AB+",
      city: "Hyderabad",
      hasConditions: "no",
      lastDonated: oldDate,
      consentNotify: true,
      orgId: "ORG-ML",
      siteId: "SITE-ML",
    },
  ]);

  // Spy on evaluateClinicalCandidates to return MODERATE canonical risk so we can verify ML cannot downgrade it to Low
  const origEval = engine.evaluateClinicalCandidates.bind(engine);
  engine.evaluateClinicalCandidates = async (donors, input) => {
    const res = await origEval(donors, input);
    for (const entry of res.eligibleEntries) {
      entry.candidate.alloimmunizationRisk = "MODERATE";
    }
    return res;
  };

  const origFetch = globalThis.fetch;
  const origModelApi = process.env.NEXT_PUBLIC_MODEL_API;
  process.env.NEXT_PUBLIC_MODEL_API = "https://ml.mock.local";

  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        success: true,
        arbitrary_top_level: "must_be_stripped",
        top_matches: [
          {
            donor_id: eligibleId,
            donor_name: "Spoofed ML Name",
            donor_phone: "+919999999999",
            donor_email: "leak@example.test",
            alloimmunization_risk: "Low", // Attempted downgrade!
            composite_score: 91,
            injected_field: "evil",
          },
          {
            donor_id: ineligibleId, // Rejected by canonical engine!
            composite_score: 99,
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );

  try {
    const res = await postMatch({ blood_group: "O+", city: "Hyderabad", antibodyHistoryStatus: "negative" }, coordToken);
    assert.equal(res.status, 200);
    const data = await res.json();

    assert.equal(data.arbitrary_top_level, undefined);
    assert.equal(data.top_matches.length, 1);
    const match = data.top_matches[0];
    assert.equal(match.donor_id, eligibleId);
    assert.equal(match.donor_name, "Canonical Donor");
    assert.equal(match.alloimmunization_risk, "Moderate"); // Canonical risk preserved, NOT downgraded to Low!
    assert.equal(match.composite_score, 100); // Canonical proximity priority P = 100*(1 - 0/100) preserved!
    assert.equal(match.external_ml_score, 91); // External ML score kept strictly informational
    assert.equal(match.donor_phone, undefined);
    assert.equal(match.donor_email, undefined);
    assert.equal(match.injected_field, undefined);
  } finally {
    globalThis.fetch = origFetch;
    if (origModelApi === undefined) delete process.env.NEXT_PUBLIC_MODEL_API;
    else process.env.NEXT_PUBLIC_MODEL_API = origModelApi;
  }
});

test("8. Patient organization/site isolation restricts results to patient scope and rejects unscoped patients", async () => {
  const db = await getPersistentDb();
  const suffix = Date.now();
  const oldDate = new Date(Date.now() - 120 * 24 * 60 * 60 * 1000).toISOString().split("T")[0];

  const scopedPatientId = `PAT-SCOPED-${suffix}`;
  const unscopedPatientId = `PAT-UNSCOPED-${suffix}`;

  await db.collection("patients").insertMany([
    {
      patientId: scopedPatientId,
      bloodGroup: "O+",
      city: "Hyderabad",
      antibodyHistorySource: "coordinator_recorded",
      antibodyHistory: [],
      orgId: "ORG-PAT",
      siteId: "SITE-PAT1",
    },
    {
      patientId: unscopedPatientId,
      bloodGroup: "O+",
      city: "Hyderabad",
      antibodyHistorySource: "coordinator_recorded",
      antibodyHistory: [],
    },
  ]);

  await db.collection("donors").insertMany([
    { donorId: `D-PAT-MATCH-${suffix}`, firstName: "Pat", lastName: "Match", bloodGroup: "O+", city: "Hyderabad", hasConditions: "no", lastDonated: oldDate, consentNotify: true, orgId: "ORG-PAT", siteId: "SITE-PAT1" },
    { donorId: `D-PAT-SITE2-${suffix}`, firstName: "Pat", lastName: "Site2", bloodGroup: "O+", city: "Hyderabad", hasConditions: "no", lastDonated: oldDate, consentNotify: true, orgId: "ORG-PAT", siteId: "SITE-PAT2" },
    { donorId: `D-PAT-ORGB-${suffix}`, firstName: "Pat", lastName: "OrgB", bloodGroup: "O+", city: "Hyderabad", hasConditions: "no", lastDonated: oldDate, consentNotify: true, orgId: "ORG-OTHER", siteId: "SITE-PAT1" },
  ]);

  const scopedToken = signJWT({ userId: scopedPatientId, role: "patient" }, JWT_SECRET);
  const unscopedToken = signJWT({ userId: unscopedPatientId, role: "patient" }, JWT_SECRET);

  const scopedRes = await postMatch({}, scopedToken);
  assert.equal(scopedRes.status, 200);
  const scopedData = await scopedRes.json();
  assert.deepEqual(
    scopedData.top_matches.map((m) => m.donor_id),
    [`D-PAT-MATCH-${suffix}`]
  );

  const unscopedRes = await postMatch({}, unscopedToken);
  assert.equal(unscopedRes.status, 403);
});

test("9. RAG is strictly reorder-only: cannot modify score/risk/activity/identity, inject fields, duplicate, or drop candidates", async () => {
  const db = await getPersistentDb();
  const suffix = Date.now();
  const coordToken = await seedCoordinator(db, `rag-${suffix}`, "ORG-RAG", "SITE-RAG");
  const oldDate = new Date(Date.now() - 120 * 24 * 60 * 60 * 1000).toISOString().split("T")[0];

  const donor1 = `D-RAG-1-${suffix}`;
  const donor2 = `D-RAG-2-${suffix}`;

  await db.collection("donors").insertMany([
    {
      donorId: donor1,
      firstName: "RagOne",
      lastName: "Donor",
      bloodGroup: "O-",
      city: "Hyderabad",
      phone: "+919876501201",
      email: "rag1@example.test",
      hasConditions: "no",
      lastDonated: oldDate,
      consentNotify: true,
      extendedAntigens: ["K-"],
      orgId: "ORG-RAG",
      siteId: "SITE-RAG",
    },
    {
      donorId: donor2,
      firstName: "RagTwo",
      lastName: "Donor",
      bloodGroup: "O-",
      city: "Hyderabad",
      phone: "+919876501202",
      email: "rag2@example.test",
      hasConditions: "no",
      lastDonated: oldDate,
      consentNotify: true,
      extendedAntigens: ["K-"],
      orgId: "ORG-RAG",
      siteId: "SITE-RAG",
    },
  ]);

  // Compute expected canonical scores directly from CoordinationEngine
  const { eligibleEntries } = await engine.evaluateClinicalCandidates(
    await db.collection("donors").find({ orgId: "ORG-RAG" }).toArray(),
    { patientBlood: "A+", patientCity: "Hyderabad", antibodyHistory: ["Kell"], antibodyHistoryStatus: "recorded" }
  );
  const expectedById = new Map(eligibleEntries.map((e) => [e.candidate.donorId, e.candidate]));
  const expectedOrder = eligibleEntries.map((e) => e.candidate.donorId);

  // Even though rerankMatchesWithRAG local backup adjusts composite_score by -10, sets alloimmunization_risk to Moderate,
  // and injects matchScore + scoreBreakdown, POST /api/match preserves canonical proximity ordering, scores, and risk,
  // while keeping explanatory notes separate.
  const res = await postMatch({ blood_group: "A+", city: "Hyderabad", antibody_history: ["Kell"], antibodyHistoryStatus: "recorded" }, coordToken);
  assert.equal(res.status, 200);
  const data = await res.json();

  assert.equal(data.top_matches.length, 2);
  const returnedIds = data.top_matches.map((m) => m.donor_id);
  assert.deepEqual(returnedIds, expectedOrder); // Deterministic proximity order & tie-break preserved!

  for (const m of data.top_matches) {
    const expected = expectedById.get(m.donor_id);
    assert.ok(expected);
    assert.equal(m.donor_name, expected.donorName);
    assert.equal(m.composite_score, expected.compositeScore); // RAG -10 adjustment NOT applied
    assert.equal(m.alloimmunization_risk, "Low"); // RAG Moderate override NOT applied
    assert.equal(m.matchScore, undefined);
    assert.equal(m.scoreBreakdown, undefined);
    assert.ok(typeof m.rag_explanation === "string" && m.rag_explanation.length > 0);
    assert.equal(m.donor_phone, undefined);
    assert.equal(m.donor_email, undefined);
  }
});

test("10. Explicit antibody mapping normalizes supported aliases and fails closed on unknown/malformed antibodies", async () => {
  const db = await getPersistentDb();
  const suffix = Date.now();
  const coordToken = await seedCoordinator(db, `abmap-${suffix}`, "ORG-AB", "SITE-AB");
  const oldDate = new Date(Date.now() - 120 * 24 * 60 * 60 * 1000).toISOString().split("T")[0];

  const kNegId = `D-AB-KNEG-${suffix}`;
  const kPosId = `D-AB-KPOS-${suffix}`;

  await db.collection("donors").insertMany([
    {
      donorId: kNegId,
      firstName: "KNeg",
      lastName: "Alias",
      bloodGroup: "O-",
      city: "Hyderabad",
      hasConditions: "no",
      lastDonated: oldDate,
      consentNotify: true,
      extendedAntigens: ["K-"],
      orgId: "ORG-AB",
      siteId: "SITE-AB",
    },
    {
      donorId: kPosId,
      firstName: "KPos",
      lastName: "Alias",
      bloodGroup: "O-",
      city: "Hyderabad",
      hasConditions: "no",
      lastDonated: oldDate,
      consentNotify: true,
      extendedAntigens: ["K+"],
      orgId: "ORG-AB",
      siteId: "SITE-AB",
    },
  ]);

  // Supported anti-K aliases ("Kell", "Anti-K", "K") all behave identically
  for (const alias of ["Kell", "Anti-K", "K"]) {
    const res = await postMatch({ blood_group: "A+", city: "Hyderabad", antibody_history: [alias] }, coordToken);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.deepEqual(
      data.top_matches.map((m) => m.donor_id),
      [kNegId]
    );
  }

  // Malformed, empty, non-string, or ambiguous lowercase Rh inputs fail validation (400 / reject)
  for (const badAb of [
    "UnknownAntibody",
    "",
    123,
    "anti-e",
    "anti-c",
  ]) {
    const badRes = await postMatch({ blood_group: "A+", city: "Hyderabad", antibody_history: [badAb] }, coordToken);
    assert.equal(badRes.status, 400, `Expected 400 for malformed antibody: ${String(badAb)}`);

    await assert.rejects(() =>
      engine.evaluateClinicalCandidates([], {
        patientBlood: "A+",
        patientCity: "Hyderabad",
        antibodyHistory: [badAb],
      })
    );
  }

  // Valid clinical but unsupported antibody specificities fail closed to REVIEW (409 / UNRESOLVED_PATIENT_ANTIBODY_HISTORY)
  for (const unsupportedAb of [
    "Anti-Fya",
    "Duffy",
    "Anti-Duffy",
    "Anti-Jka",
    "Kidd",
    "Anti-Kidd",
    "MNS",
    "Anti-MNS",
    "Lewis",
    "Anti-Lewis",
  ]) {
    const revRes = await postMatch({ blood_group: "A+", city: "Hyderabad", antibody_history: [unsupportedAb] }, coordToken);
    assert.equal(revRes.status, 409, `Expected 409 REVIEW for valid unsupported antibody: ${unsupportedAb}`);
    const revData = await revRes.json();
    assert.equal(revData.clinicalMatchingStatus?.status, "REVIEW");
    assert.equal(revData.clinicalMatchingStatus?.reason, "unresolved_patient_antibody_history");
    assert.equal(revData.reviewReason, "UNRESOLVED_PATIENT_ANTIBODY_HISTORY");

    const engineRev = await engine.evaluateClinicalCandidates([], {
      patientBlood: "A+",
      patientCity: "Hyderabad",
      antibodyHistory: [unsupportedAb],
    });
    assert.equal(engineRev.reviewRequired, true);
    assert.equal(engineRev.reviewReason, "UNRESOLVED_PATIENT_ANTIBODY_HISTORY");
    assert.deepEqual(engineRev.eligibleEntries, []);
    assert.deepEqual(engineRev.unsupportedAntibodies, [unsupportedAb]);
  }
});
