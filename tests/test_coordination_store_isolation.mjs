import test, { afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CoordinationEngine } from "../lib/coordination/engine.ts";
import { CoordinationStore } from "../lib/coordination/store.ts";

let testDataDir;
let previousTestDataDir;

beforeEach(() => {
  testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rakshai-store-isolation-"));
});

afterEach(() => {
  if (testDataDir) fs.rmSync(testDataDir, { recursive: true, force: true });
  testDataDir = undefined;
});

test("isolated test scopes do not inherit opt-outs saved by a previous test", async () => {
  previousTestDataDir = testDataDir;
  const store = new CoordinationStore({ dataDir: testDataDir, useMongo: false });
  await store.saveDonorOptOut({
    donorId: "SYNTHETIC-OPTED-OUT",
    phoneNormalized: "+919876543240",
    channel: "SMS",
    reason: "Synthetic isolation regression"
  });

  assert.equal(await store.isDonorOptedOut("SYNTHETIC-OPTED-OUT", "+919876543240"), true);
  assert.equal(fs.existsSync(path.join(testDataDir, "donor_opt_outs.json")), true);
});

test("opt-outs persist within one storage scope and only exclude the matching identity or phone", async () => {
  assert.notEqual(testDataDir, previousTestDataDir);
  const store = new CoordinationStore({ dataDir: testDataDir, useMongo: false });
  assert.equal(await store.isDonorOptedOut("SYNTHETIC-OPTED-OUT", "+919876543240"), false);

  await store.saveDonorOptOut({
    donorId: "SYNTHETIC-OPTED-OUT",
    phoneNormalized: "+919876543240",
    channel: "SMS",
    reason: "Synthetic isolation regression"
  });

  const restartedStore = new CoordinationStore({ dataDir: testDataDir, useMongo: false });
  assert.equal(await restartedStore.isDonorOptedOut("SYNTHETIC-OPTED-OUT", "+919876543240"), true);
  assert.equal(await restartedStore.isDonorOptedOut("SYNTHETIC-DISTINCT", "+919876543241"), false);

  restartedStore.setDonors([
    {
      donorId: "SYNTHETIC-OPTED-OUT",
      bloodType: "B+",
      city: "Hyderabad",
      phone: "+919876543240",
      hasConditions: "no",
      lastDonated: "2024-01-01",
      consentNotify: true
    },
    {
      donorId: "SYNTHETIC-DISTINCT",
      bloodType: "B+",
      city: "Hyderabad",
      phone: "+919876543241",
      hasConditions: "no",
      lastDonated: "2024-01-01",
      consentNotify: true
    }
  ]);
  const engine = new CoordinationEngine(restartedStore);
  const request = await engine.createRequest({
    patientId: "SYNTHETIC-PATIENT",
    patientName: "Synthetic Patient",
    bloodGroup: "B+",
    city: "Hyderabad",
    hospital: "Synthetic Hospital",
    unitsRequired: 1,
    antibodyHistoryStatus: "recorded",
    antibodyHistory: []
  }, { userId: "SYNTHETIC-PATIENT", role: "patient" });
  const matched = await engine.generateMatches(request.requestId, { userId: "SYNTHETIC-COORD", role: "coordinator" });
  const candidateIds = matched.candidates.map((candidate) => candidate.donorId);

  assert.equal(candidateIds.includes("SYNTHETIC-OPTED-OUT"), false);
  assert.equal(candidateIds.includes("SYNTHETIC-DISTINCT"), true);
});
