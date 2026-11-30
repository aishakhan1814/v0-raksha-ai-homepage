/**
 * Notification Provider Factory
 *
 * Reads the ENABLE_LIVE_NOTIFICATIONS environment variable and returns
 * the appropriate INotificationProvider instance:
 *
 *   ENABLE_LIVE_NOTIFICATIONS unset / "false"  → MockNotificationProvider  (default)
 *   ENABLE_LIVE_NOTIFICATIONS = "true"          → SnsCompatibleNotificationProvider (live path)
 *
 * Production remains safe by default: no live outreach can occur unless the
 * flag is explicitly set to "true" in the runtime environment.
 *
 * To enable live SMS via AWS SNS, set the following in your environment:
 *   ENABLE_LIVE_NOTIFICATIONS=true
 *   AWS_ACCESS_KEY_ID=...
 *   AWS_SECRET_ACCESS_KEY=...
 *   AWS_REGION=ap-south-1          (or your preferred region)
 *
 * Do NOT set ENABLE_LIVE_NOTIFICATIONS=true on Vercel/Render until all
 * regulatory and testing gates have been passed.
 */

import { INotificationProvider } from "./interface.ts";
import { MockNotificationProvider } from "./mock-provider.ts";
import { SnsCompatibleNotificationProvider } from "./sns-provider.ts";

/**
 * Returns true only when ENABLE_LIVE_NOTIFICATIONS is the exact string "true".
 * Any other value (including "1", "yes", "TRUE") keeps the mock active.
 */
export function isLiveNotificationsEnabled(): boolean {
  return process.env.ENABLE_LIVE_NOTIFICATIONS === "true";
}

/**
 * Builds and returns the active notification provider based on the feature flag.
 *
 * When the live path is selected, a prominent warning is emitted to the server
 * log so it is immediately visible that real outreach is active.
 */
export function buildNotificationProvider(): INotificationProvider {
  if (isLiveNotificationsEnabled()) {
    console.warn(
      "[RakshAI] LIVE NOTIFICATIONS ENABLED — real SMS/SNS outreach is active. " +
      "Ensure ENABLE_LIVE_NOTIFICATIONS=true is intentional and AWS credentials are configured."
    );
    // dryRun: false → real AWS SNS Publish calls are made when credentials exist.
    // The SnsCompatibleNotificationProvider already fails safely when AWS SDK
    // credentials are absent.
    return new SnsCompatibleNotificationProvider({ dryRun: false });
  }

  // Default: mock provider — no external calls, no charges, no real messages.
  return new MockNotificationProvider();
}
