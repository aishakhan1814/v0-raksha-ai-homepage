# RakshAI — Gate 0.1 Handoff (Secure Donor Re-engagement Endpoint)

**Date:** 2026-12-04  
**Base Commit:** `bae40fb` (uncommitted Gate 0.1 changes below)  
**Branch:** `main`

---

## 1. Exact Files Changed / Added
- **Modified:** [`app/api/outreach/reengage/route.ts`](file:///Users/jashwath/.gemini/antigravity/scratch/v0-raksha-ai-homepage/app/api/outreach/reengage/route.ts)
- **Modified:** [`lib/coordination/notifications/dispatcher.ts`](file:///Users/jashwath/.gemini/antigravity/scratch/v0-raksha-ai-homepage/lib/coordination/notifications/dispatcher.ts)
- **Modified:** [`lib/coordination/store.ts`](file:///Users/jashwath/.gemini/antigravity/scratch/v0-raksha-ai-homepage/lib/coordination/store.ts)
- **Modified:** [`lib/coordination/types.ts`](file:///Users/jashwath/.gemini/antigravity/scratch/v0-raksha-ai-homepage/lib/coordination/types.ts)
- **Modified:** [`lib/coordination/notifications/interface.ts`](file:///Users/jashwath/.gemini/antigravity/scratch/v0-raksha-ai-homepage/lib/coordination/notifications/interface.ts)
- **Added (Tests):** [`tests/test_reengage_security.mjs`](file:///Users/jashwath/.gemini/antigravity/scratch/v0-raksha-ai-homepage/tests/test_reengage_security.mjs)
- **Updated (Handoff):** [`docs/RAKSHAI_GATE_0_1_HANDOFF.md`](file:///Users/jashwath/.gemini/antigravity/scratch/v0-raksha-ai-homepage/docs/RAKSHAI_GATE_0_1_HANDOFF.md)

---

## 2. Coordinator Identity Verification & Authorization Model (Fail-Closed)
1. **Role Guard (`authorizeCoordinator`):** Rejects unauthenticated callers (`401`) and non-coordinator roles (`403`).
2. **Coordinator Identity Binding (`app/api/auth/signin/route.ts` -> `coordinators`):**
   - Requires a non-empty `auth.user.userId` from the verified JWT session.
   - Queries `coordinators` strictly by `{ coordinatorId: auth.user.userId }` (never falling back to an ambiguous `$or` email lookup).
   - Fails closed (`403`) if zero or multiple `coordinators` records match `coordinatorId`, if `coordinatorDoc.role` is non-coordinator, or if `auth.user.email` and `coordinatorDoc.email` do not match case-insensitively.
3. **Organization / Site Scope Check (`isCoordinatorScopeAuthorized`, Fail-Closed):**
   - Resolves `orgId` (`organizationId || orgId`) and `siteId` separately for both the persisted recipient and the `coordinators` record (never conflating `orgId` with `siteId`).
   - Missing scope on either side (`!orgId && !siteId`) always fails closed (`403`).
   - **Site-scoped coordinator (`coordinator.siteId` present):** Requires `recipient.siteId === coordinator.siteId` (and matching `orgId` if both carry one). A site coordinator never gains access to another site even when `orgId` matches.
   - **Organization-scoped coordinator (`coordinator.orgId` present, no `siteId`):** Requires `recipient.orgId === coordinator.orgId`. Because RakshAI has no separate `sites` → `organizations` lookup collection in its schema, a site-only recipient lacking `orgId`/`organizationId` cannot be verified as belonging to the organization and fails closed (`403`).
4. **Outreach Reason Validation (`validateOutreachReason`):**
   - Defaults to `"Follow-up coordination"` when omitted; otherwise requires a non-empty plain-text string `<= 160` chars with no control characters (`[\x00-\x1F\x7F]`, including `\r`/`\n`/`\t`), rejecting invalid input with `400`.

---

## 3. Idempotency Guarantee, Failure & Retry Semantics
- **Atomic Persistent Claim (`CoordinationStore.claimIdempotencyKey`):**
  - Before calling `provider.send()`, `NotificationDispatcher.dispatch()` awaits `ensureIdempotencyUniqueIndex(db)` (which requires `createIndex({ key: 1 }, { unique: true })` to succeed — never swallowed) and requires `findOneAndUpdate` on `coordination_idempotency` (no non-atomic `findOne` + `updateOne` fallback). If either requirement is unavailable, it fails closed with `CoordinationPersistenceUnavailableError` before provider submission.
  - Does **not** rely on the in-memory `idempotencyCache` for cross-instance concurrency control.
  - **Actual Guarantee:** At-most-once provider submission per `idempotencyKey` across `IN_PROGRESS`, `COMPLETED`, `FAILED_FINAL`, and `AMBIGUOUS` states. **Exactly-once external delivery is not claimed** because external SMS/SNS providers do not enforce RakshAI's `idempotencyKey`.
- **Ownership Enforcement (`completeIdempotencyClaim`):**
  - Finalizing a claim requires matching `{ key, ownerId, state: "IN_PROGRESS" }` with `matchedCount === 1` (and equivalent ownership verification in memory). If ownership was lost, `completeIdempotencyClaim()` throws `CoordinationPersistenceUnavailableError`.
- **Explicit State & Failure/Retry Semantics:**
  - **`SENT` / `DELIVERED` (`COMPLETED`):** Returns the persisted `NotificationRecord` without calling `provider.send()` again.
  - **`IN_PROGRESS` (non-expired lease):** Rejects concurrent duplicate submission (`deliveryStatus: "IN_PROGRESS"`, HTTP `409` from `/api/outreach/reengage`).
  - **Expired `IN_PROGRESS` (`leaseExpiresAt <= now`):** Never automatically reclaimed or re-submitted. Atomically transitions to `AMBIGUOUS` while preserving `idempotencyKey` and operation metadata (`notificationId`, `requestId`, `donorId`, `destinationMasked`, `previousOwnerId`, `expiredAt`). Subsequent requests return `AMBIGUOUS` (`502`) and require manual reconciliation (or a new `idempotencyKey` after verifying external delivery).
  - **Confirmed transient failure (`retryable === true`, `ambiguous !== true`):** Retried up to `maxRetries` within the request; if still failing, recorded as `FAILED_RETRYABLE` (`deliveryStatus: "FAILED"`, HTTP `502`), permitting a subsequent caller retry with the same key.
  - **Confirmed permanent / unspecified failure (`retryable === false` or omitted, `ambiguous !== true`):** Recorded as `FAILED_FINAL` (`deliveryStatus: "FAILED"`, HTTP `502`); subsequent retries with the same key return the failed record without re-sending.
  - **Ambiguous provider outcome (provider throws transport/timeout error or returns `ambiguous: true`):** Immediately halts retries and records `AMBIGUOUS` (`deliveryStatus: "AMBIGUOUS"`, HTTP `502`). Subsequent retries with the same key do **not** blindly re-submit.
- **Validation & Recipient Scoping:** Caller keys (`x-idempotency-key` or `body.idempotencyKey`) must match `/^[A-Za-z0-9_.:-]{1,128}$/` (`400` otherwise) and are prefixed as `REENGAGE:${recipientId}:${callerKey}`.
- **Protected `saveIdempotencyKey()` & Minimized Metadata:**
  - `saveIdempotencyKey()` never overwrites existing `IN_PROGRESS`, `COMPLETED`, `AMBIGUOUS`, or `FAILED_FINAL` records (`$setOnInsert` in MongoDB, guarded in memory/mock stores).
  - Full `messageBody` is omitted from persisted claim metadata and `NotificationRecord` in `coordination_idempotency` (only identifiers and `destinationMasked` are persisted).
- **Retention & Bounded Replay Protection (7-Day TTL):**
  - `coordination_idempotency` has a MongoDB TTL index on `createdAt` with `expireAfterSeconds: 604800` (**7 days**).
  - Records may be deleted automatically after that 7-day retention period.
  - Reusing an `idempotencyKey` after its record has expired and been deleted can permit another provider submission.
  - Accordingly, this is a **bounded (7-day) replay-protection guarantee**, not permanent deduplication.

---

## 4. Patient Consent Evidence & Fail-Closed Behaviour
- **Inspected Sources:** `app/register/patient/page.tsx` (`consent1`, `consent2`), `app/api/blood/request/route.ts` (`consent1`, `consent2`, `notif`), and `app/api/donor/register/route.ts` (`consentNotify`).
- **Finding:** Donors store `consentNotify` and use `donor_opt_outs` (`store.isDonorOptedOut()`). Patients only store general registration flags (`consent1`, `consent2`) and have **no explicit outreach consent or opt-out schema** in RakshAI.
- **Behaviour:**
  - **Donors:** Blocked (`403`) if `consentNotify === false` or `store.isDonorOptedOut()` is `true`.
  - **Patients:** Always fail closed (`403` `"Outreach blocked: patient outreach consent and opt-out are not implemented."`) without assuming consent or applying donor opt-outs.
- **Pre-Dispatch Recheck:** `verifyRecipientConsent()` is re-evaluated immediately before `dispatcher.dispatch()`.

---

## 5. Dispatch / Audit Consistency & Response Integrity
- Removed the `inactive_users` update so outreach dispatch never marks an inactive user active.
- `NotificationDispatcher.dispatch()` durably records the attempt and outcome in `coordination_idempotency` (keyed by `idempotencyKey`) before returning `dispatchRecord`.
- Provider failures (`deliveryStatus === "FAILED"`) return `502` (`success: false`) without writing an `outreach_logs` success record.
- On `SENT` / `DELIVERED`, `outreach_logs` is upserted idempotently via `updateOne({ idempotencyKey }, { $setOnInsert: { notificationId, ... } }, { upsert: true })`, referencing `dispatchRecord.notificationId` and storing `destinationMasked` only.
- **Audit Failure Handling:** If `outreach_logs` persistence fails after a successful dispatch, the endpoint returns `503` (`success: false`, `dispatched: true`, `auditPersisted: false`, `idempotencyKey`, `notificationId`) rather than reporting a false `200` audit success. Retrying with the same `idempotencyKey` hits `NotificationDispatcher`'s durable `coordination_idempotency` record (preventing duplicate external delivery) and completes the `outreach_logs` upsert.

---

## 6. Remaining Limitations
1. **Legacy Unscoped Records & No `sites` Collection:** RakshAI has no dedicated `organizations` or `sites` collection, and default registration routes do not populate `organizationId`/`orgId`/`siteId`. Unscoped records fail closed (`403`), and site-only recipients cannot be resolved to an organization coordinator without `organizationId`/`orgId` on the recipient record.
2. **Patient Outreach Unavailable:** Patient re-engagement remains blocked (`403`) until an explicit patient outreach consent and opt-out model is added.
3. **Non-Atomic Cross-System Operations:** External provider dispatch, `coordination_idempotency`, `donor_opt_outs`, and `outreach_logs` are not atomic across provider and MongoDB; safe retry via `NotificationDispatcher` idempotency prevents duplicate sends if `outreach_logs` fails after dispatch.
4. **Live Notifications Gated Off:** `ENABLE_LIVE_NOTIFICATIONS` remains unset/`false` (`MockNotificationProvider` active).

---

## 7. Tests Executed & Actual Results
- **TypeScript (`npx tsc --noEmit`):** Exit `0` (0 errors).
- **Focused Node.js Suites:**
  ```bash
  MONGODB_URI="mongodb://127.0.0.1:27017/raksha?serverSelectionTimeoutMS=100&connectTimeoutMS=100" \
    node --experimental-strip-types --test \
    tests/test_reengage_security.mjs \
    tests/test_notification_feature_flag.mjs \
    tests/test_coordination_mongo_durability.mjs \
    tests/test_inbound_webhooks.mjs \
    tests/test_donor_coordination_workflow.mjs
  ```
  - **Result:** **66 / 66 passed**, `0` failed, `0` skipped (`340.4ms`).
  - `tests/test_reengage_security.mjs` (**15 / 15 passed**): unauthorized/non-coordinator rejection, fail-closed org scope, canonical identity + PII masking + no `inactive_users` mutation, donor `consentNotify: false` & `donor_opt_outs`, patient consent fail-closed, cross-recipient idempotency scoping + retry deduplication + invalid key rejection, missing/invalid recipient + `502` provider failure, distinct org vs. site scope hierarchy, `503` audit failure + safe idempotent retry, concurrent same-key protection across separate dispatchers, failure/ambiguity/expired-lease-to-AMBIGUOUS semantics, strict coordinator identity & email binding, outreach reason validation, fail-closed unique index / missing atomic op / ownership loss / omitted `retryable` defaults, and `saveIdempotencyKey()` overwrite protection + `messageBody` omission.
