import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import crypto from "node:crypto";
import fs from "node:fs";

const repositoryRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const syntheticUnavailableMongoUri = "mongodb://127.0.0.1:1/rakshai_config_test?serverSelectionTimeoutMS=200";

function assertNoSensitiveOutput(result, sensitiveValues = []) {
  for (const value of [syntheticUnavailableMongoUri, ...sensitiveValues]) {
    assert.equal(result.stdout.includes(value), false);
    assert.equal(result.stderr.includes(value), false);
  }
}

function runIsolated(source, overrides = {}) {
  const env = { ...process.env, ...overrides };
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete env[key];
  }
  return spawnSync(process.execPath, ["--experimental-strip-types", "-e", source], {
    cwd: repositoryRoot,
    encoding: "utf8",
    timeout: 15000,
    env,
  });
}

test("production authentication refuses a missing JWT_SECRET without exposing values", () => {
  const source = `
    const { getDb } = await import('./lib/mongodb.ts');
    try { await getDb(); } catch {}
    try { await import('./lib/auth.ts'); process.exitCode = 1; }
    catch (error) {
      if (error.message !== 'JWT_SECRET must be set to a non-default value of at least 32 characters in production.') process.exitCode = 2;
    }
  `;
  const result = runIsolated(source, {
    NODE_ENV: "production",
    JWT_SECRET: undefined,
    MONGODB_URI: syntheticUnavailableMongoUri,
  });
  assert.equal(result.status, 0, "expected production auth configuration failure without printing config values");
  assertNoSensitiveOutput(result);
});

test("production authentication rejects the known development fallback and short secrets", () => {
  const source = `
    const { getDb } = await import('./lib/mongodb.ts');
    try { await getDb(); } catch {}
    try { await import('./lib/auth.ts'); process.exitCode = 1; }
    catch (error) {
      if (error.message !== 'JWT_SECRET must be set to a non-default value of at least 32 characters in production.') process.exitCode = 2;
    }
  `;
  for (const secret of ["super_secret_rakshaai_jwt_key", "too-short"]) {
    const result = runIsolated(source, {
      NODE_ENV: "production",
      JWT_SECRET: secret,
      MONGODB_URI: syntheticUnavailableMongoUri,
    });
    assert.equal(result.status, 0, "invalid production JWT configuration must fail closed");
    assertNoSensitiveOutput(result, [secret]);
  }
});

test("production authentication accepts a configured synthetic secret", () => {
  const secret = crypto.randomBytes(32).toString("hex");
  const source = `
    const { getDb } = await import('./lib/mongodb.ts');
    try { await getDb(); } catch {}
    const { JWT_SECRET } = await import('./lib/auth.ts');
    if (JWT_SECRET.length < 32) process.exitCode = 1;
  `;
  const result = runIsolated(source, {
    NODE_ENV: "production",
    JWT_SECRET: secret,
    MONGODB_URI: syntheticUnavailableMongoUri,
  });
  assert.equal(result.status, 0, "synthetic configured secret is accepted without printing it");
  assertNoSensitiveOutput(result, [secret]);
});

test("production database refuses an absent Atlas URI instead of attempting localhost", () => {
  const source = `
    const { getDb } = await import('./lib/mongodb.ts');
    try { await getDb(); process.exitCode = 1; }
    catch (error) {
      if (error.message !== 'Persistent database unavailable; a durable operation could not be confirmed.') process.exitCode = 2;
    }
  `;
  const result = runIsolated(source, {
    NODE_ENV: "production",
    MONGODB_URI: undefined,
    MONGODB_DB_NAME: undefined,
  });
  assert.equal(result.status, 0, "missing production database configuration must fail closed without localhost access");
  assertNoSensitiveOutput(result);
});

test("server AI integrations never consume a client-prefixed Gemini key", () => {
  const files = ["app/api/chat/route.ts", "app/api/translate/route.ts", "lib/rag-matcher.ts"];
  for (const file of files) {
    const source = fs.readFileSync(path.join(repositoryRoot, file), "utf8");
    assert.match(source, /process\.env\.GEMINI_API_KEY/);
    assert.doesNotMatch(source, /NEXT_PUBLIC_GEMINI_API_KEY/);
  }
});
