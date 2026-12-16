import test, { afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { CoordinationStore } from "../lib/coordination/store.ts";
import { WebhookDeduplicator } from "../lib/coordination/webhooks/security.ts";

let testDataDir;

beforeEach(() => {
  testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rakshai-persistence-tests-"));
});

afterEach(() => {
  if (testDataDir) fs.rmSync(testDataDir, { recursive: true, force: true });
  testDataDir = undefined;
});

function runIsolatedNode(source, envOverrides) {
  const childEnv = { ...process.env, ...envOverrides };
  delete childEnv.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, [
    "--experimental-strip-types",
    "--input-type=module",
    "--eval",
    source
  ], {
    cwd: process.cwd(),
    env: childEnv,
    encoding: "utf8",
    timeout: 10000
  });
}

function createFakeDb() {
  const requests = new Map();
  const collections = new Map();
  return {
    isInMemory: false,
    persistenceMode: "mongodb",
    collection(name) {
      if (!collections.has(name)) {
        collections.set(name, {
          async updateOne(filter, update) {
            if (name === "blood_requests" && update.$set) {
              requests.set(filter.requestId, structuredClone(update.$set));
            }
            return { acknowledged: true, matchedCount: 0, upsertedCount: 1 };
          },
          async findOne(filter) {
            if (name !== "blood_requests") return null;
            const value = requests.get(filter.requestId);
            return value ? structuredClone(value) : null;
          }
        });
      }
      return collections.get(name);
    }
  };
}

test("coordination write failures are propagated and are not cached as successful records", async () => {
  const db = createFakeDb();
  let unavailable = true;
  const dbProvider = async () => {
    if (unavailable) throw new Error("private connection detail must not escape");
    return db;
  };
  const store = new CoordinationStore({ dataDir: testDataDir, dbProvider });
  const record = { requestId: "REQ-SYNTHETIC-PERSISTENCE-FAIL", status: "CREATED", input: {} };

  await assert.rejects(store.saveRequest(record), (error) => {
    assert.equal(error.name, "CoordinationPersistenceUnavailableError");
    assert.equal(error.message, "Unable to persist blood request.");
    assert.equal(error.message.includes("private connection detail"), false);
    return true;
  });

  unavailable = false;
  assert.equal(await store.getRequest(record.requestId), null);
});

test("acknowledged coordination writes are readable from a new store instance", async () => {
  const db = createFakeDb();
  const dbProvider = async () => db;
  const firstStore = new CoordinationStore({ dataDir: testDataDir, dbProvider });
  const record = { requestId: "REQ-SYNTHETIC-PERSISTENCE-OK", status: "CREATED", input: {} };

  await firstStore.saveRequest(record);
  const restartedStore = new CoordinationStore({ dataDir: testDataDir, dbProvider });
  assert.deepEqual(await restartedStore.getRequest(record.requestId), record);
});

test("opt-out and webhook JSON write failures are surfaced", async () => {
  const blockingFile = path.join(testDataDir, "not-a-directory");
  fs.writeFileSync(blockingFile, "synthetic blocker");

  const store = new CoordinationStore({ dataDir: blockingFile, useMongo: false });
  await assert.rejects(
    store.saveDonorOptOut({ donorId: "SYNTHETIC-DONOR", phoneNormalized: "+919000000001", channel: "SMS", reason: "Synthetic test" }),
    /Unable to persist donor opt-out state/
  );

  const deduplicator = new WebhookDeduplicator({ filePath: path.join(blockingFile, "webhook_dedup.json") });
  assert.throws(() => deduplicator.isDuplicate("SYNTHETIC-MESSAGE-1"), /Unable to persist webhook deduplication state/);
});

test("development memory mode is labeled ephemeral and rejects writes outside tests", () => {
  const source = `
    import assert from 'node:assert/strict';
    const { getDb, getPersistentDb } = await import('./lib/mongodb.ts');
    const db = await getDb();
    assert.equal(db.isInMemory, true);
    assert.equal(db.persistenceMode, 'ephemeral');
    await assert.rejects(getPersistentDb(), /Persistent database unavailable/);
    await assert.rejects(db.collection('synthetic_records').insertOne({ id: 'synthetic' }), /Persistent database unavailable/);
  `;
  const result = runIsolatedNode(source, {
    NODE_ENV: "development",
    ALLOW_IN_MEMORY_DB: "true",
    MONGODB_URI: "mongodb://127.0.0.1:1/raksha?serverSelectionTimeoutMS=200"
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /ephemeral in-memory mode enabled/i);
  assert.equal(result.stderr.includes("mongodb://127.0.0.1:1"), false);
});

test("production rejects MongoDB fallback even when the legacy override is enabled", () => {
  const source = `
    import assert from 'node:assert/strict';
    const { getDb } = await import('./lib/mongodb.ts');
    await assert.rejects(getDb(), /Persistent database unavailable/);
  `;
  const result = runIsolatedNode(source, {
    NODE_ENV: "production",
    ALLOW_IN_MEMORY_DB: "true",
    MONGODB_URI: "mongodb://127.0.0.1:1/raksha?serverSelectionTimeoutMS=200"
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr.includes("mongodb://127.0.0.1:1"), false);
});

test("donor registration returns unavailable instead of success when production storage is down", () => {
  const source = `
    import assert from 'node:assert/strict';
    const { POST } = await import('./app/api/donor/register/route.ts');
    const { POST: createPatientRequest } = await import('./app/api/blood/request/route.ts');
    const response = await POST(new Request('http://localhost/api/donor/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ firstName: 'Synthetic', lastName: 'Donor', phone: '+919000000002', bloodType: 'B+', city: 'Hyderabad', password: 'SyntheticPass2026!', hasConditions: 'no', donationHistoryType: 'FIRST_TIME' })
    }));
    assert.equal(response.status, 503);
    const body = await response.json();
    assert.equal(body.success, false);
    assert.equal(JSON.stringify(body).includes('mongodb://127.0.0.1:1'), false);

    const patientResponse = await createPatientRequest(new Request('http://localhost/api/blood/request', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ firstName: 'Synthetic', lastName: 'Patient', phone: '+919000000003', email: 'persist@example.test', password: 'SyntheticPass2026!', bloodGroup: 'B+', address: 'Synthetic Road, Hyderabad', hospital: 'Synthetic Hospital' })
    }));
    assert.equal(patientResponse.status, 503);
    const patientBody = await patientResponse.json();
    assert.equal(patientBody.success, false);
    assert.equal(JSON.stringify(patientBody).includes('mongodb://127.0.0.1:1'), false);
  `;
  const result = runIsolatedNode(source, {
    NODE_ENV: "production",
    ALLOW_IN_MEMORY_DB: "true",
    JWT_SECRET: "synthetic-production-regression-secret-0123456789abcdef",
    MONGODB_URI: "mongodb://127.0.0.1:1/raksha?serverSelectionTimeoutMS=200"
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr.includes("mongodb://127.0.0.1:1"), false);
});
