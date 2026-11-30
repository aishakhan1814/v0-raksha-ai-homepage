import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CoordinationStore, CoordinationPersistenceUnavailableError } from "../lib/coordination/store.ts";

function createSharedMongoDb() {
  const tables = new Map();

  function getTable(name) {
    if (!tables.has(name)) {
      tables.set(name, []);
    }
    return tables.get(name);
  }

  return {
    isInMemory: false,
    persistenceMode: "mongodb",
    collection(name) {
      return {
        createIndex: async () => `${name}_idx`,
        async updateOne(filter, update, options = {}) {
          const table = getTable(name);
          const idx = table.findIndex((doc) => {
            return Object.entries(filter).every(([k, v]) => doc[k] === v);
          });
          if (idx >= 0) {
            if (update.$set) Object.assign(table[idx], structuredClone(update.$set));
            return { acknowledged: true, matchedCount: 1, upsertedCount: 0 };
          }
          if (options.upsert) {
            const newDoc = { ...structuredClone(filter), ...(update.$set ? structuredClone(update.$set) : {}) };
            table.push(newDoc);
            return { acknowledged: true, matchedCount: 0, upsertedCount: 1 };
          }
          return { acknowledged: true, matchedCount: 0, upsertedCount: 0 };
        },
        async findOne(filter) {
          const table = getTable(name);
          if (filter.$or) {
            const found = table.find((doc) => {
              return filter.$or.some((subQuery) => {
                return Object.entries(subQuery).every(([k, v]) => doc[k] === v);
              });
            });
            return found ? structuredClone(found) : null;
          }
          const found = table.find((doc) => {
            return Object.entries(filter).every(([k, v]) => doc[k] === v);
          });
          return found ? structuredClone(found) : null;
        },
        async deleteMany(filter) {
          const table = getTable(name);
          const initialLen = table.length;
          let remaining;
          if (filter.$or) {
            remaining = table.filter((doc) => {
              return !filter.$or.some((subQuery) => {
                return Object.entries(subQuery).every(([k, v]) => doc[k] === v);
              });
            });
          } else {
            remaining = table.filter((doc) => {
              return !Object.entries(filter).every(([k, v]) => doc[k] === v);
            });
          }
          tables.set(name, remaining);
          return { acknowledged: true, deletedCount: initialLen - remaining.length };
        },
        find(query = {}) {
          const table = getTable(name);
          return {
            toArray: async () => structuredClone(table)
          };
        }
      };
    }
  };
}

test("Production Mongo mode persists donor opt-outs, webhook dedup, and idempotency across instances with zero disk writes", async () => {
  const testDir = fs.mkdtempSync(path.join(os.tmpdir(), "raksha-durability-test-"));
  const sharedDb = createSharedMongoDb();
  const dbProvider = async () => sharedDb;

  try {
    // Instance 1 writes state
    const instance1 = new CoordinationStore({ dataDir: testDir, useMongo: true, dbProvider });

    // 1. Donor opt-out
    await instance1.saveDonorOptOut({
      donorId: "DNR-PROD-001",
      phoneNormalized: "+919876500001",
      phoneMasked: "+91 98*** **001",
      channel: "SMS",
      reason: "Donor texted STOP",
      optedOutAt: new Date().toISOString()
    });

    // 2. Webhook dedup
    const isDup1 = await instance1.isWebhookDuplicate("MSG-TWILIO-999");
    assert.equal(isDup1, false);
    await instance1.saveWebhookDedup("MSG-TWILIO-999", { requestId: "REQ-DURABLE-1" });

    // 3. Idempotency key
    const hasKey1 = await instance1.hasIdempotencyKey("IDEMP-DISPATCH-1");
    assert.equal(hasKey1, false);
    await instance1.saveIdempotencyKey("IDEMP-DISPATCH-1", { status: "DISPATCHED", count: 3 });

    // VERIFY ZERO DISK WRITES TO testDir
    assert.equal(fs.existsSync(path.join(testDir, "donor_opt_outs.json")), false, "Must not write donor_opt_outs.json in Mongo mode");
    assert.equal(fs.existsSync(path.join(testDir, "webhook_dedup.json")), false, "Must not write webhook_dedup.json in Mongo mode");

    // Instance 2 (simulating fresh serverless instance/cold start) reads state from shared Mongo
    const instance2 = new CoordinationStore({ dataDir: testDir, useMongo: true, dbProvider });

    // Verify opt-out survived across instances
    assert.equal(await instance2.isDonorOptedOut("DNR-PROD-001"), true);
    assert.equal(await instance2.isDonorOptedOut(undefined, "+919876500001"), true);
    assert.equal(await instance2.isDonorOptedOut(undefined, "9876500001"), true);
    assert.equal(await instance2.isDonorOptedOut("DNR-PROD-OTHER"), false);

    const allOptOuts = await instance2.listOptOuts();
    assert.equal(allOptOuts.length, 1);
    assert.equal(allOptOuts[0].donorId, "DNR-PROD-001");

    // Verify webhook dedup survived across instances
    assert.equal(await instance2.isWebhookDuplicate("MSG-TWILIO-999"), true);
    assert.equal(await instance2.isWebhookDuplicate("MSG-TWILIO-NEW"), false);

    // Verify idempotency survived across instances
    assert.equal(await instance2.hasIdempotencyKey("IDEMP-DISPATCH-1"), true);
    assert.equal(await instance2.hasIdempotencyKey("IDEMP-DISPATCH-2"), false);
    const idempRecord = await instance2.getIdempotencyKey("IDEMP-DISPATCH-1");
    assert.deepEqual(idempRecord, { status: "DISPATCHED", count: 3 });

    // Verify remove opt-out persists to Mongo
    await instance2.removeDonorOptOut("DNR-PROD-001");
    assert.equal(await instance2.isDonorOptedOut("DNR-PROD-001"), false);

    // Instance 3 confirms removal in Mongo
    const instance3 = new CoordinationStore({ dataDir: testDir, useMongo: true, dbProvider });
    assert.equal(await instance3.isDonorOptedOut("DNR-PROD-001"), false);
    assert.equal((await instance3.listOptOuts()).length, 0);

  } finally {
    fs.rmSync(testDir, { recursive: true, force: true });
  }
});

test("Fail-closed: when Mongo is down in production path, store throws CoordinationPersistenceUnavailableError and does not fallback to disk", async () => {
  const testDir = fs.mkdtempSync(path.join(os.tmpdir(), "raksha-failclosed-test-"));
  const unavailableDbProvider = async () => {
    throw new Error("Mongo cluster unreachable");
  };
  const store = new CoordinationStore({ dataDir: testDir, useMongo: true, dbProvider: unavailableDbProvider });

  try {
    await assert.rejects(
      store.saveDonorOptOut({ donorId: "DNR-FAIL", phoneNormalized: "+919999999999", phoneMasked: "...", channel: "SMS", optedOutAt: new Date().toISOString() }),
      CoordinationPersistenceUnavailableError
    );

    await assert.rejects(
      store.isDonorOptedOut("DNR-FAIL"),
      CoordinationPersistenceUnavailableError
    );

    await assert.rejects(
      store.isWebhookDuplicate("MSG-FAIL-1"),
      CoordinationPersistenceUnavailableError
    );

    await assert.rejects(
      store.saveWebhookDedup("MSG-FAIL-1"),
      CoordinationPersistenceUnavailableError
    );

    await assert.rejects(
      store.saveIdempotencyKey("IDEMP-FAIL-1"),
      CoordinationPersistenceUnavailableError
    );

    await assert.rejects(
      store.hasIdempotencyKey("IDEMP-FAIL-1"),
      CoordinationPersistenceUnavailableError
    );

    // Ensure zero disk files were written as fallback
    assert.equal(fs.existsSync(path.join(testDir, "donor_opt_outs.json")), false);
    assert.equal(fs.existsSync(path.join(testDir, "webhook_dedup.json")), false);
  } finally {
    fs.rmSync(testDir, { recursive: true, force: true });
  }
});

test("NotificationDispatcher propagates store errors without swallowing them", async () => {
  const { NotificationDispatcher } = await import("../lib/coordination/notifications/dispatcher.ts");
  const { MockNotificationProvider } = await import("../lib/coordination/notifications/mock-provider.ts");

  const failingStore = {
    async getIdempotencyKey() {
      throw new CoordinationPersistenceUnavailableError("Mongo read failure");
    },
    async saveIdempotencyKey() {
      throw new CoordinationPersistenceUnavailableError("Mongo write failure");
    }
  };

  const dispatcher = new NotificationDispatcher({
    provider: new MockNotificationProvider(),
    store: failingStore
  });

  const payload = {
    notificationId: "NOTIF-FAIL-01",
    idempotencyKey: "IDEMP-FAIL-01",
    requestId: "REQ-FAIL-01",
    donorId: "DNR-01",
    donorPhone: "+919876543210",
    channel: "SMS",
    message: "Test message"
  };

  // dispatch must propagate store failure
  await assert.rejects(
    dispatcher.dispatch(payload),
    /Mongo read failure/
  );

  // recordIdempotency must propagate store failure
  await assert.rejects(
    dispatcher.recordIdempotency("IDEMP-FAIL-01"),
    /Mongo write failure/
  );
});

test("WebhookProcessor uses store as authoritative single source of truth and syncs local cache", async () => {
  const { WebhookProcessor } = await import("../lib/coordination/webhooks/processor.ts");
  const { WebhookDeduplicator } = await import("../lib/coordination/webhooks/security.ts");
  const { SmsWebhookAdapter } = await import("../lib/coordination/webhooks/adapters/sms-adapter.ts");
  const { CoordinationEngine } = await import("../lib/coordination/engine.ts");

  const testDir = fs.mkdtempSync(path.join(os.tmpdir(), "raksha-proc-test-"));
  try {
    const sharedDb = createSharedMongoDb();
    const store = new CoordinationStore({ useMongo: true, dbProvider: async () => sharedDb });
    const localDedup = new WebhookDeduplicator({ filePath: path.join(testDir, "dedup.json") });
    const engine = new CoordinationEngine(store);
    const processor = new WebhookProcessor(engine, { deduplicator: localDedup });

    const msgId = `SM-REMOTE-INST-${Date.now()}`;

    // Pre-seed a deduplication record directly into store/Mongo (simulating another serverless instance)
    await store.saveWebhookDedup(msgId);
    assert.equal(localDedup.cache.has(msgId), false); // Local cache does not have it yet

    const smsAdapter = new SmsWebhookAdapter();
    const payload = JSON.stringify({
      From: "+919876543210",
      Body: "YES",
      MessageSid: msgId,
      timestamp: new Date().toISOString()
    });

    const req = new Request("http://localhost/api/coordination/webhooks/sms", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-mock-signature": "valid-mock-signature",
        "x-webhook-timestamp": new Date().toISOString()
      }
    });

    // Processor must detect duplicate via authoritative store AND sync local cache
    const result = await processor.processWebhook(smsAdapter, req, payload);
    assert.equal(result.duplicate, true);
    assert.equal(result.message.includes("Duplicate webhook delivery ignored"), true);

    // Local deduplicator must now have it in cache
    assert.equal(localDedup.isDuplicate(msgId), true);
  } finally {
    fs.rmSync(testDir, { recursive: true, force: true });
  }
});
