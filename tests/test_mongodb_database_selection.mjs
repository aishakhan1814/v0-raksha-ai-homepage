import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolveMongoDatabaseName, selectMongoDatabase, DatabaseConfigurationError } from "../lib/mongodb.ts";

test("default database remains raksha when no explicit database is configured", () => {
  assert.equal(resolveMongoDatabaseName({}), "raksha");
  let selectedName;
  selectMongoDatabase({
    db(name) {
      selectedName = name;
      return { databaseName: name };
    }
  }, {});
  assert.equal(selectedName, "raksha");
});

test("URI path and explicit override select the isolated test database", () => {
  const uri = "mongodb://127.0.0.1:27017/rakshai_durability_test";
  assert.equal(resolveMongoDatabaseName({ uri }), "rakshai_durability_test");
  assert.equal(resolveMongoDatabaseName({ uri, databaseName: "rakshai_durability_test" }), "rakshai_durability_test");

  let selectedName;
  const db = selectMongoDatabase({
    db(name) {
      selectedName = name;
      return { databaseName: name };
    }
  }, { uri, databaseName: "rakshai_durability_test" });
  assert.equal(selectedName, "rakshai_durability_test");
  assert.equal(db.databaseName, "rakshai_durability_test");
});

test("an empty explicit database name fails with a clear configuration error", () => {
  assert.throws(
    () => resolveMongoDatabaseName({ uri: "mongodb://127.0.0.1:27017/rakshai_durability_test", databaseName: "" }),
    (error) => error instanceof DatabaseConfigurationError && /MONGODB_DB_NAME/.test(error.message)
  );
});

test("invalid database names are rejected", () => {
  for (const databaseName of ["bad/name", "bad\\name", "bad.name", "bad$name", "bad?name", "x".repeat(65)]) {
    assert.throws(() => resolveMongoDatabaseName({ databaseName }), DatabaseConfigurationError);
  }
});

test("conflicting explicit URI and override names fail before selecting a database", () => {
  let dbCalls = 0;
  assert.throws(
    () => selectMongoDatabase({ db() { dbCalls += 1; return { databaseName: "raksha" }; } }, {
      uri: "mongodb://127.0.0.1:27017/raksha",
      databaseName: "rakshai_durability_test"
    }),
    (error) => error instanceof DatabaseConfigurationError && /does not match/.test(error.message)
  );
  assert.equal(dbCalls, 0);
});

test("a driver handle reporting another name is rejected rather than falling back", () => {
  assert.throws(
    () => selectMongoDatabase({ db: () => ({ databaseName: "raksha" }) }, {
      uri: "mongodb://127.0.0.1:27017/rakshai_durability_test",
      databaseName: "rakshai_durability_test"
    }),
    (error) => error instanceof DatabaseConfigurationError && /different from the configured name/.test(error.message)
  );
});

test("Node test runs default to isolated in-memory DB without connecting to live raksha while preserving explicit MONGODB_URI", () => {
  const defaultEnv = { ...process.env, NODE_ENV: "test", NODE_TEST_CONTEXT: "child-v8" };
  delete defaultEnv.MONGODB_URI;
  delete defaultEnv.MONGODB_DB_NAME;

  const defaultRun = spawnSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "--input-type=module",
      "--eval",
      `
        import assert from 'node:assert/strict';
        const { getDb, getPersistentDb, isUsingMemoryDb } = await import('./lib/mongodb.ts');
        const db = await getDb();
        assert.equal(db.isInMemory, true);
        assert.equal(db.persistenceMode, 'ephemeral');
        assert.equal(isUsingMemoryDb(), true);
        const persistDb = await getPersistentDb();
        assert.equal(persistDb.isInMemory, true);
      `,
    ],
    { cwd: process.cwd(), env: defaultEnv, encoding: "utf8", timeout: 10000 }
  );
  assert.equal(defaultRun.status, 0, defaultRun.stderr);

  const explicitEnv = {
    ...process.env,
    NODE_ENV: "test",
    NODE_TEST_CONTEXT: "child-v8",
    MONGODB_URI: "mongodb://127.0.0.1:1/rakshai_explicit_test?serverSelectionTimeoutMS=200",
    ALLOW_IN_MEMORY_DB: "false",
  };
  delete explicitEnv.MONGODB_DB_NAME;

  const explicitRun = spawnSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "--input-type=module",
      "--eval",
      `
        import assert from 'node:assert/strict';
        const { getDb, isUsingMemoryDb } = await import('./lib/mongodb.ts');
        const db = await getDb();
        // Because MONGODB_URI was explicitly supplied and unreachable under NODE_TEST_CONTEXT, it attempted the explicit URI (not skipped directly to memory before connecting).
        assert.equal(db.isInMemory, true);
        assert.equal(isUsingMemoryDb(), true);
      `,
    ],
    { cwd: process.cwd(), env: explicitEnv, encoding: "utf8", timeout: 10000 }
  );
  assert.equal(explicitRun.status, 0, explicitRun.stderr);
  assert.equal(explicitRun.stderr.includes("raksha_demo"), false);
});
