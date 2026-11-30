/**
 * tests/test_notification_feature_flag.mjs
 *
 * Verifies that the ENABLE_LIVE_NOTIFICATIONS feature flag correctly
 * controls which notification provider the factory and engine use.
 *
 * Tests:
 *   1. Flag unset   → isLiveNotificationsEnabled() returns false
 *   2. Flag "false" → isLiveNotificationsEnabled() returns false
 *   3. Flag "true"  → isLiveNotificationsEnabled() returns true
 *   4. Flag "1"     → isLiveNotificationsEnabled() returns false (strict check)
 *   5. Flag off     → buildNotificationProvider() returns MockNotificationProvider
 *   6. Flag on      → buildNotificationProvider() returns SnsCompatibleNotificationProvider
 *   7. Engine default (flag off) → engine uses MockNotificationProvider
 *   8. Engine default (flag on)  → engine uses SnsCompatibleNotificationProvider
 *   9. Explicitly injected dispatcher always wins (flag is irrelevant)
 *  10. No live messages sent when flag is off (dispatch returns mock result)
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { isLiveNotificationsEnabled, buildNotificationProvider } from "../lib/coordination/notifications/provider-factory.ts";
import { MockNotificationProvider } from "../lib/coordination/notifications/mock-provider.ts";
import { SnsCompatibleNotificationProvider } from "../lib/coordination/notifications/sns-provider.ts";
import { NotificationDispatcher } from "../lib/coordination/notifications/dispatcher.ts";
import { CoordinationEngine } from "../lib/coordination/engine.ts";

// ── Helper: temporarily set an env var, run fn, then restore ──────────────────
async function withEnv(key, value, fn) {
  const original = process.env[key];
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
  try {
    return await fn();
  } finally {
    if (original === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = original;
    }
  }
}

// ── 1. Flag unset → false ─────────────────────────────────────────────────────
test("1. ENABLE_LIVE_NOTIFICATIONS unset → isLiveNotificationsEnabled() = false", async () => {
  await withEnv("ENABLE_LIVE_NOTIFICATIONS", undefined, () => {
    assert.equal(isLiveNotificationsEnabled(), false);
  });
});

// ── 2. Flag "false" → false ───────────────────────────────────────────────────
test("2. ENABLE_LIVE_NOTIFICATIONS=false → isLiveNotificationsEnabled() = false", async () => {
  await withEnv("ENABLE_LIVE_NOTIFICATIONS", "false", () => {
    assert.equal(isLiveNotificationsEnabled(), false);
  });
});

// ── 3. Flag "true" → true ────────────────────────────────────────────────────
test("3. ENABLE_LIVE_NOTIFICATIONS=true → isLiveNotificationsEnabled() = true", async () => {
  await withEnv("ENABLE_LIVE_NOTIFICATIONS", "true", () => {
    assert.equal(isLiveNotificationsEnabled(), true);
  });
});

// ── 4. Flag "1" → false (strict exact-string check) ──────────────────────────
test("4. ENABLE_LIVE_NOTIFICATIONS=1 → isLiveNotificationsEnabled() = false (strict check)", async () => {
  await withEnv("ENABLE_LIVE_NOTIFICATIONS", "1", () => {
    assert.equal(isLiveNotificationsEnabled(), false);
  });
});

// ── 5. Flag off → factory returns MockNotificationProvider ───────────────────
test("5. Flag off → buildNotificationProvider() returns MockNotificationProvider", async () => {
  await withEnv("ENABLE_LIVE_NOTIFICATIONS", undefined, () => {
    const provider = buildNotificationProvider();
    assert.ok(
      provider instanceof MockNotificationProvider,
      `Expected MockNotificationProvider, got ${provider.constructor.name}`
    );
    assert.equal(provider.name, "mock_provider");
  });
});

// ── 6. Flag on → factory returns SnsCompatibleNotificationProvider ────────────
test("6. Flag on → buildNotificationProvider() returns SnsCompatibleNotificationProvider", async () => {
  await withEnv("ENABLE_LIVE_NOTIFICATIONS", "true", () => {
    const provider = buildNotificationProvider();
    assert.ok(
      provider instanceof SnsCompatibleNotificationProvider,
      `Expected SnsCompatibleNotificationProvider, got ${provider.constructor.name}`
    );
    assert.equal(provider.name, "aws_sns");
  });
});

// ── 7. Engine default (flag off) → uses MockNotificationProvider ─────────────
test("7. Engine default (flag off) → engine uses mock provider internally", async () => {
  await withEnv("ENABLE_LIVE_NOTIFICATIONS", undefined, async () => {
    const engine = new CoordinationEngine();
    const dispatcher = engine.getDispatcher();
    // Dispatch a minimal payload and confirm the result is from the mock
    const result = await dispatcher.dispatch({
      notificationId: "test-nid-001",
      idempotencyKey: "test-ikey-flag-off",
      requestId: "req-001",
      donorId: "dnr-001",
      donorPhone: "+919876543210",
      channel: "SMS",
      message: "Test message — flag off"
    });
    assert.equal(result.provider, "mock_provider", "Expected mock_provider when flag is off");
    assert.equal(result.deliveryStatus, "DELIVERED");
  });
});

// ── 8. Engine default (flag on) → uses SnsCompatibleNotificationProvider ──────
test("8. Engine default (flag on) → engine uses SNS provider internally", async () => {
  await withEnv("ENABLE_LIVE_NOTIFICATIONS", "true", async () => {
    const engine = new CoordinationEngine();
    const dispatcher = engine.getDispatcher();
    // Dispatch a minimal payload; SNS in dryRun=false still validates E.164
    // and returns a failure when AWS SDK is not configured — that's the
    // expected behaviour here (no real message sent, provider is confirmed).
    const result = await dispatcher.dispatch({
      notificationId: "test-nid-002",
      idempotencyKey: "test-ikey-flag-on",
      requestId: "req-002",
      donorId: "dnr-002",
      donorPhone: "+919876543210",
      channel: "SMS",
      message: "Test message — flag on"
    });
    // Provider identity confirms the SNS path was selected
    assert.equal(result.provider, "aws_sns", "Expected aws_sns when ENABLE_LIVE_NOTIFICATIONS=true");
  });
});

// ── 9. Injected dispatcher always wins regardless of flag ─────────────────────
test("9. Explicitly injected dispatcher overrides factory (flag is irrelevant)", async () => {
  await withEnv("ENABLE_LIVE_NOTIFICATIONS", "true", async () => {
    // Even with the flag on, an injected mock dispatcher must be respected
    const forcedMock = new MockNotificationProvider();
    const forcedDispatcher = new NotificationDispatcher({ provider: forcedMock });
    const engine = new CoordinationEngine(undefined, forcedDispatcher);
    const result = await engine.getDispatcher().dispatch({
      notificationId: "test-nid-003",
      idempotencyKey: "test-ikey-inject",
      requestId: "req-003",
      donorId: "dnr-003",
      donorPhone: "+919876543210",
      channel: "SMS",
      message: "Injected dispatcher test"
    });
    assert.equal(result.provider, "mock_provider",
      "Injected mock dispatcher must win even when flag is on");
  });
});

// ── 10. Flag off → dispatch produces mock result, no external call ────────────
test("10. Flag off → dispatch returns mock result, no external call made", async () => {
  await withEnv("ENABLE_LIVE_NOTIFICATIONS", undefined, async () => {
    const provider = buildNotificationProvider();
    assert.ok(provider instanceof MockNotificationProvider);
    const result = await provider.send({
      notificationId: "test-nid-004",
      idempotencyKey: "test-ikey-no-external",
      requestId: "req-004",
      donorId: "dnr-004",
      donorPhone: "+919876543210",
      channel: "WHATSAPP",
      message: "Flag-off no-external test"
    });
    assert.equal(result.success, true);
    assert.equal(result.provider, "mock_provider");
    assert.ok(result.providerMessageId?.startsWith("MOCK-MSG-"),
      "Mock provider message ID should start with MOCK-MSG-");
  });
});
