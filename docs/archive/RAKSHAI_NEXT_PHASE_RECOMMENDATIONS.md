# RakshAI â€” Next Phase Recommendations

**Prepared:** 2026-11-26  
**Basis:** Current source inspection and test execution in `RAKSHAI_PHASE_2_EXECUTION_HANDOFF.md`. These are recommendations only; no next-phase implementation was started.

## Mandatory prototype blockers

1. **Enforce authenticated patient identity for request creation and SOS (P0 security/workflow) â€” implemented and targeted-tested.** `POST /api/blood/request` now supports password-backed first-time signup and authenticated patient requests; `GET /api/blood/request` is role-gated and patient-filtered; SOS uses the authenticated patient and stored record. `tests/test_patient_request_authorization.mjs` covers authorization, spoofed identity, and stored-profile binding. Residual limitation: signup email/phone ownership is not independently verified.
2. **Make persistence failure explicit and verify restart durability (P0 data integrity).** Stop returning successful request creation when the only write is process memory or a backing write fails. Confirm configured MongoDB connection, writes, reads, and restart recovery in a safe local/test environment. Keep production memory fallback disabled. Current store catches write errors and retains ephemeral in-process records.
3. **Repair the red Node regression suite (P1 workflow) — RESOLVED for test isolation.** The 19 donor/webhook failures were caused by persistent opt-out state and cross-suite synthetic fixture collision, not a verified matching defect. Tests now use isolated temporary persistence and the repository-root full suite passes 89/89 (0 failed, 0 skipped).
4. **Complete logout and account switching across every dashboard path (P1 security/privacy).** Route donor and patient dashboard logout buttons through the signout endpoint, clear authentication and patient-specific cached keys, and avoid rendering prior-account data while a new profile loads. Test the HTTP-only cookie expiry and client state reset for donor, patient, and coordinator flows in browser-like conditions.
5. **Ground donor and patient dashboard history in records or honest unavailable/empty states (P1 data integrity).** Remove/isolate sample history and impacts; distinguish a genuine empty result from a failed history API. Do not estimate donation, transfusion, Hb, eligibility, or recipient-impact values.

## Optional improvements after blockers

1. Add a shared runtime-validated request schema (for example, the existing project validation convention) used by both the API and engine; currently the contract is a TypeScript interface plus engine checks.
2. Make tests deterministic and isolated from persistent JSON opt-out/dedup files — RESOLVED for the affected Node suites with per-test temporary storage and synthetic fixtures.
3. Restore or deliberately decommission the remote model endpoint, then document which matching decisions use the deterministic fallback. Keep ML output explicitly retrospective and non-clinical.
4. Review broader mock/demo dashboard content and label any retained demonstrations clearly so it cannot be mistaken for personal clinical history.
5. Add operator-visible health checks for MongoDB and notification provider configuration without exposing secrets or personal data.

## Recommended next task

The identity authorization blocker has been addressed in code and targeted tests. The next recommended task is mandatory item 2: make persistence failure explicit and verify request durability across restart before treating successful submission as durable.

## Verification update â€” 2026-11-26

Mandatory item 3 (Node test regressions) is **RESOLVED for test isolation**. Root cause and evidence are in `RAKSHAI_TEST_FAILURE_INVESTIGATION.md`; all Node tests pass from the repository root: 89 passed, 0 failed, 0 skipped. Test fixtures use scoped temporary persistence and distinct synthetic donor phones; production opt-out semantics are preserved. Mandatory item 2 remains the single recommended next task: make persistence failures explicit and verify durable request storage/restart recovery in a safe local/test environment. Do not conflate the test-only scoped JSON stores with production persistence verification.

## Verification update — persistence failure handling (2026-11-26)

The fail-honestly portion of mandatory persistence item 2 is **IMPLEMENTED AND TESTED** for critical write paths and coordination storage. The full Node suite passes 95/95. This does not prove the database is durable: no `MONGODB_URI` or reachable local MongoDB was available, so actual Mongo writes, reads, and process restart recovery remain **NOT TESTED**.

### Current mandatory blockers (ranked)

1. **P0 — Verify configured MongoDB persistence and restart recovery.** In a safe nonproduction environment, configure MongoDB, write synthetic patient/request/audit records, restart the application, and verify reads. Confirm unavailable database paths return failure and do not rely on process memory. Avoid production data. Rotate the previously source-embedded credential first if it was real.
2. **P1 — Make patient signup and initial request atomic or recoverable.** Patient profile insertion and coordination request creation are separate operations; a request persistence failure can leave a patient record without the intended initial request. Add an idempotent transaction/outbox or compensating workflow only after the database environment and desired semantics are established.
3. **P1 — Move mutable opt-out and webhook dedup state to shared durable storage before multi-instance production.** Current JSON files are local-filesystem scoped and cannot guarantee cross-instance state. Preserve STOP enforcement and dedup semantics.
4. **P1 — Make notification dispatch idempotency durable before enabling real delivery.** Process-local idempotency state can be lost on restart. Keep provider delivery mocked until durable deduplication and operator safeguards are validated.

### Optional improvements

- Make the Mongo database name configurable and document required runtime environment variables.
- Add non-sensitive operator health reporting for the database persistence mode.
- Continue labeling mock providers and local model fallback accurately; no remote model or notification integration was verified here.

## Single recommended next task

Perform the P0 nonproduction MongoDB write/read/restart acceptance check using synthetic data only. Do not begin a broader migration or enable external notifications until that evidence is available.


## MongoDB durability verification status — 2026-11-26

The mandatory restart-recovery acceptance check is **BLOCKED BY ENVIRONMENT; DURABILITY NOT VERIFIED**. Local MongoDB server binary and listener are unavailable, `MONGODB_URI` is absent, and Docker's daemon is unusable. Do not claim Mongo durability from fake-provider tests. No records were written, no process restart was run, and no production access was attempted.

The next task must first make a safe local MongoDB test service available or provide a verified nonproduction connection. Before writes, confirm the isolated target database; `lib/mongodb.ts` currently selects the hardcoded `raksha` database. Then perform synthetic patient/request/audit writes, reads, update, direct Mongo inspection, and process restart recovery.

Regression verification remains green: full Node suite 95 passed, 0 failed, 0 skipped. Detailed infrastructure checks and all exact commands are in `RAKSHAI_MONGODB_DURABILITY_VERIFICATION.md`.

## Local MongoDB durability run — stopped safely (2026-11-26)

Direct `mongosh` ping of the provided local test target succeeded and identified `rakshai_durability_test`. The application, however, hardcodes `client.db("raksha")` in `lib/mongodb.ts:216`, even when `MONGODB_URI` names another database. No application writes were made, in accordance with the isolation boundary. The Node MongoDB driver is also not resolvable in the workspace. Therefore durability remains **NOT VERIFIED**; direct database reachability is not app integration.

**Next task (highest priority):** add explicit configurable database selection to the database factory, preserving `raksha` as the default; add tests proving effective selection; ensure the declared Mongo driver is available; then repeat patient/request/audit write-read-update-restart verification on `rakshai_durability_test` only. Never point that run to `raksha`.

## Database selection configuration — completed (2026-11-26)

The application database factory now supports and validates `MONGODB_DB_NAME`, otherwise uses the URI database path, while preserving `raksha` as the fallback default. Conflicting configuration and invalid/empty names fail before a database handle is selected. Six targeted tests pass.

RakshAI's actual driver factory successfully connected read-only to `rakshai_durability_test`; it reported `persistenceMode=mongodb`, `isInMemory=false`, and the exact expected database. No records were written. Database selection is now **VERIFIED**; write/read/update/restart durability remains **NOT TESTED**.

The driver package was correctly declared but absent from local `node_modules`; it is now resolvable without changes to package.json or package-lock.json. Full Node suite passed 101/101 with no skips. See `RAKSHAI_DATABASE_CONFIGURATION_FIX_HANDOFF.md` for evidence and commands.

**Single recommended next task:** verify synthetic patient/request/audit persistence across an application process restart, using only `rakshai_durability_test` and asserting the effective database before the first write.

## Verification update — core MongoDB restart recovery complete (2026-11-26)

The exact isolated local test database `rakshai_durability_test` is now **VERIFIED for tested core paths**. With the application driver and coordination store, a synthetic patient was inserted, read, updated, and recovered after the writing process exited. An authenticated request POST created and persisted a linked blood request and workflow audit event; an explicit synthetic audit event was also persisted. A separate process reasserted the database/mode and recovered all records, exact request/audit IDs and timestamps, updated patient marker, and relationship. The patient GET handler returned the request after restart. The Mongo service was not restarted. Records remain in the test database.

This is application persistence-process recovery, not a full Next.js server restart. Other collections and failover are untested; live Mongo failure was not induced. The full Node suite passes 101/101 with no skips. Detailed evidence is in `RAKSHAI_FINAL_MONGODB_DURABILITY_HANDOFF.md`.

### Current next mandatory work

1. **P1 — Make patient signup and its initial request atomic or recoverable.** Patient profile and coordination request are currently separate writes. Test failure after profile creation and ensure the client receives honest state without a misleading successful request.
2. **P1 — Move opt-out and webhook dedup data to shared durable storage before multi-instance production.** Existing JSON is filesystem-scoped.
3. **P1 — Make notification dispatch idempotency durable before enabling real delivery.** Current dispatch idempotency is process-local.

### Single recommended next task

Implement and test atomic or recoverable patient signup plus initial request persistence. Keep all tests synthetic and notifications disabled.
