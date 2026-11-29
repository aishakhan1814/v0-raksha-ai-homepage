# RakshAI Persistence Reliability and Restart Recovery Handoff

**Date:** 2026-11-26 (Asia/Calcutta)  
**Objective:** prevent production-facing application paths from treating ephemeral or unconfirmed writes as successfully persisted, and document the remaining restart-recovery verification.  
**Scope:** MongoDB connection behavior, coordination-store writes/reads, JSON-backed opt-out and webhook dedup state, critical application write routes, exposed connection configuration in utility scripts, and regression tests. No deployment, provisioning, database reset, production write, or real notification was performed.

## Evidence read and boundaries

Read `AGENTS.md`, `CURRENT_STATE.md`, `RAKSHAI_MASTER_AUDIT_HANDOFF.md`, `RAKSHAI_NEXT_PHASE_RECOMMENDATIONS.md`, and `RAKSHAI_PHASE_2_EXECUTION_HANDOFF.md`. The referenced `RAKSHAI_TEST_ISOLATION_REMEDIATION_HANDOFF.md` is absent in this checkout; isolation details are recorded in `CURRENT_STATE.md` and `RAKSHAI_TEST_FAILURE_INVESTIGATION.md`.

The working tree contained prior uncommitted Phase 1, Phase 2, and test-isolation changes before this task. No prior work was reverted. This handoff describes the persistence changes included in the current checkout, not ownership of every pre-existing working-tree change.

No `MONGODB_URI` environment variable was configured. A local TCP probe to `127.0.0.1:27017` reported unreachable. Therefore live MongoDB connection, production-like writes, and restart recovery against MongoDB are **NOT TESTED**. The Mongo failure tests use an explicitly synthetic URI at localhost port 1 and do not contact a live service.

## Defect and changes

Previously, MongoDB connection failure could select process-local memory outside tests, and coordination writes updated the memory cache before attempting a Mongo write while swallowing failures. Critical routes could consequently return success without a durable record. JSON store load/write failures were also swallowed. Two utility scripts contained hard-coded MongoDB credential-bearing URIs.

The focused changes now:

- In `lib/mongodb.ts`, represent fallback mode as `ephemeral`; permit it for Node tests or explicit nonproduction `ALLOW_IN_MEMORY_DB=true`; emit a warning that explicit development fallback is nondurable and writes are disabled; prohibit production fallback even with the legacy override; and expose `getPersistentDb()` for critical writes. The in-memory adapter rejects writes outside Node's test runtime. Mongo operations are wrapped to surface sanitized persistence errors and reject acknowledged-false write results.
- In `lib/coordination/store.ts`, propagate sanitized request, audit, opt-out, and webhook dedup persistence errors; only update request/audit memory after acknowledged persistence; avoid returning memory-cached request/list results as a substitute for a persistent read; and constrain scoped or memory-only stores to automated tests.
- In `lib/coordination/webhooks/security.ts`, make webhook dedup JSON storage lazy and injectable for tests, and surface sanitized read/write errors instead of silently ignoring them.
- In donor registration, patient registration/request creation, Emergency SOS, and sign-in, use `getPersistentDb()` for critical Mongo-backed writes. Relevant handlers return a failure response (503 for recognized persistence unavailability) instead of success when durable storage cannot be confirmed.
- In `list_databases.js` and `utils/inspect_real_db.js`, require `MONGODB_URI`. In `utils/seed-mongo.js` and `utils/migrate-csv.js`, remove connection-string logging. These scripts were not run.
- Add `tests/test_persistence_reliability.mjs` with six tests using fake providers, temporary files, and a synthetic unreachable localhost endpoint. It verifies no memory cache after failed request persistence, cross-instance read after a fake acknowledged write, surfaced JSON write failures, explicit ephemeral mode/read-only behavior, production rejection despite the legacy override, and donor/patient API failure responses with unavailable storage.

### Code evidence by path

- `lib/mongodb.ts:31-63` defines sanitized `DatabasePersistenceUnavailableError` and the Mongo-operation proxy, including rejection of acknowledged-false results. `:77-79` blocks writes from the in-memory collection outside Node tests. `:169-196` selects Mongo or explicitly permitted ephemeral fallback and rejects production fallback. `:208-235` exposes persistence mode, `getDb()`, and `getPersistentDb()`.
- `lib/coordination/store.ts:33-42` restricts scoped/memory stores to tests and production requires persistence. `:78-99` reports opt-out/dedup JSON write failures. `:129-184` implements request save/read/list; `:196-228` implements audit persistence/read. `:283-369` covers opt-out persistence and lookup; `:380-400` covers webhook dedup state.
- `lib/coordination/webhooks/security.ts:258-337` implements lazy JSON dedup loading, explicit file injection, and surfaced file errors.
- `app/api/donor/register/route.ts:61` obtains persistent DB; its `POST` failure response is at `:148-153`. `app/api/blood/request/route.ts:37-38,111` handles patient POST and obtains persistent DB; failure response at `:296-303`. `app/api/request-donor/route.ts:16,47,119-131` handles SOS and persists the request; unavailable-storage response at `:153-158`. `app/api/auth/signin/route.ts:5,35` uses persistent DB; unavailable-storage response is at `:263-267`.
- `tests/test_persistence_reliability.mjs:68-181` contains the six persistence failure, recovery-contract, ephemeral-mode, production-fallback, and API-unavailable regression tests.

## Current persistence map and status

| Data / path | Current implementation | Restart / durability status |
|---|---|---|
| Donor and patient registration, sign-in account reads/seeding | Mongo `donors`, `patients`, and `coordinators` collections via critical routes | Requires a configured reachable MongoDB. Critical writes fail closed when unavailable. Live persistence **NOT TESTED**. Sign-in can create demo records in a configured database; no script was run here. |
| Blood requests and coordination audit | Mongo collections through `CoordinationStore`; request/audit process maps are updated only after acknowledged DB writes | Mongo is the authoritative runtime path; process cache is not accepted as fallback on read/write errors. Live persistence/recovery **NOT TESTED**. Patient insert and coordination request creation are separate writes, so a partial patient-only record remains possible if the later request write fails. |
| Donor matching input | Mongo donor query, with existing public seed JSON fallback in the matching consumer | Seed JSON is static fallback data, not live donor persistence. Source freshness and live matching against Mongo are **NOT TESTED**. |
| Donor opt-outs | Mongo `donor_opt_outs` plus local `data/donor_opt_outs.json` and store memory | Persistence errors now surface. The local JSON is filesystem-scoped and is not a multi-instance shared store. Existing repository JSON was not altered by this task. |
| Webhook deduplication | `WebhookDeduplicator` JSON file plus process cache; coordination store also supports its configured persistence path | A local file can survive a process restart on the same persistent filesystem, but is not shared across ephemeral/multiple instances. Real deployment durability **NOT TESTED**. |
| Webhook notification idempotency / provider delivery | In-process notification dispatch state and mock/configured provider adapters; coordination request fields carry persisted tracking where used | Process-only idempotency does not guarantee cross-restart/multi-instance deduplication. No real messages were sent. |
| Appointments, transfusions, notifications, outreach, and other direct collection routes | Existing direct Mongo collection operations | The Mongo adapter now fails unavailable operations and blocks writes on the development memory adapter outside tests. Route-by-route durable behavior and restart recovery are **NOT TESTED**. |
| Static seed/configuration data | Repository JSON and other static assets | Files persist in the checkout/deployment image but are not mutable database records and do not establish production-data durability. |

Database name remains hardcoded as `raksha` in `lib/mongodb.ts`; `MONGODB_DB_NAME` is not implemented. `MONGODB_URI` is the connection configuration. No `.env` configuration or Mongo service was available in this verification. No Mongo URI values or credentials are reproduced in this document.

## End-to-end behavior verified

- Donor registration with unavailable production storage returns 503 rather than success (synthetic API test).
- Patient signup/request code uses persistent storage and the persistence failure branch is covered by the new suite; patient authorization tests still pass.
- Emergency SOS requires persistent storage and saves coordination records through the strict store; its unavailable-storage response is verified by the relevant code and full suite, but there is no live-Mongo restart scenario.
- Coordinator request/audit consumers read through the strict coordination store; fake-provider coverage proves an acknowledged record is visible to a fresh store instance, but this is a contract test, not actual Mongo restart evidence.
- Opt-out and webhook JSON writes now surface errors; existing isolated opt-out tests still prove an opt-out is respected within its storage scope.
- Real SMS, WhatsApp, email, push notifications, deployment, cloud provisioning, and production database operations were not performed.

## Verification results

All commands ran from the repository root (`C:\Users\Alfalima\Downloads\RAKSHAAI`) on the current checkout.

| Command | Tests | Passed | Failed | Skipped |
|---|---:|---:|---:|---:|
| `node --experimental-strip-types --test --test-reporter=spec tests/test_donor_coordination_workflow.mjs` | 16 | 16 | 0 | 0 |
| `node --experimental-strip-types --test --test-reporter=spec tests/test_inbound_webhooks.mjs` | 20 | 20 | 0 | 0 |
| `node --experimental-strip-types --test --test-reporter=spec tests/test_patient_request_authorization.mjs` | 3 | 3 | 0 | 0 |
| `node --experimental-strip-types --test --test-reporter=spec tests/test_phase1_security.mjs` | 6 | 6 | 0 | 0 |
| `node --experimental-strip-types --test --test-reporter=spec tests/test_phase2_workflow.mjs tests/test_coordination_api_routes.mjs` | 11 | 11 | 0 | 0 |
| `node --experimental-strip-types --test --test-reporter=spec tests/test_coordination_dashboard_ui.mjs tests/test_coordination_store_isolation.mjs` | 13 | 13 | 0 | 0 |
| `node --experimental-strip-types --test --test-reporter=spec tests/test_persistence_reliability.mjs` | 6 | 6 | 0 | 0 |
| `node --experimental-strip-types --test --test-reporter=tap tests/*.mjs` | 95 | 95 | 0 | 0 |

The full TAP run exited 0 and printed `1..95`, `# pass 95`, `# fail 0`, `# skipped 0`. The Phase 2 matcher test logged a DNS failure for `raksha-model-api.onrender.com` and used the local rule-based fallback; it passed. Node emitted nonfatal module-type warnings. No skipped tests were reported.

Phase 1 targeted security regression: **PASS, 6/6** (`tests/test_phase1_security.mjs`). The full suite also includes the Phase 1 scenarios. This is regression evidence for the listed tests, not a complete security audit or live account security verification.

## Secret handling note

The two utility scripts `list_databases.js` and `utils/inspect_real_db.js` had credential-bearing connection URI literals in the pre-task source. The literals were removed and those scripts now require `MONGODB_URI`. The previous values may remain in Git history; rotate/revoke the associated credential outside this task. The sensitive value is intentionally omitted from the handoff and final response.

## Issues resolved and limitations

- **Resolved in code/tests:** production connection failure cannot silently select memory; critical routes require persistent storage; app writes through the in-memory adapter are prohibited outside automated tests; coordination request/audit write failures do not create memory-only success; JSON persistence errors are no longer swallowed; no hard-coded credential-bearing URI remains in the two inspected utility scripts.
- **Partially resolved:** explicit nonproduction memory fallback remains available for reads under `ALLOW_IN_MEMORY_DB=true`, is labeled ephemeral, and rejects writes. Some noncritical reads still intentionally use seeds or existing mock data.
- **NOT TESTED:** actual Mongo connectivity, acknowledged writes to Mongo, data read after a real process restart, cross-instance opt-out/webhook deduplication, production environment configuration, and direct Mongo routes beyond the in-memory guard.
- **Remaining design risk:** patient profile insertion and blood request persistence are not atomic. A profile could be stored while request creation returns an error. Local JSON opt-out/dedup storage is not a distributed production store. Notification idempotency held only in process memory can permit duplicate external delivery after restart if later enabled. Mongo database selection is not environment-configurable.
- `RAKSHAI_TEST_ISOLATION_REMEDIATION_HANDOFF.md` is absent; earlier `CURRENT_STATE.md` and `RAKSHAI_TEST_FAILURE_INVESTIGATION.md` contain the available isolation evidence.

## Files changed for this task

- `lib/mongodb.ts`
- `lib/coordination/store.ts`
- `lib/coordination/webhooks/security.ts`
- `app/api/donor/register/route.ts`
- `app/api/blood/request/route.ts`
- `app/api/request-donor/route.ts`
- `app/api/auth/signin/route.ts`
- `list_databases.js`
- `utils/inspect_real_db.js`
- `utils/seed-mongo.js`
- `utils/migrate-csv.js`
- `tests/test_persistence_reliability.mjs` (new)
- `RAKSHAI_PERSISTENCE_RELIABILITY_HANDOFF.md` (new)
- `RAKSHAI_TEST_FAILURE_INVESTIGATION.md`
- `RAKSHAI_MASTER_AUDIT_HANDOFF.md`
- `RAKSHAI_NEXT_PHASE_RECOMMENDATIONS.md`
- `CURRENT_STATE.md`

The listed implementation/test files also contain earlier uncommitted task work in this checkout; consult `git diff` for the combined working-tree delta. No existing project data was deleted, reset, or overwritten intentionally. `data/donor_opt_outs.json` remained 219 bytes with the same observed modification timestamp before and after these test runs.

## Single recommended next task

Configure a safe, nonproduction MongoDB environment and run a controlled durability acceptance check: write a synthetic patient/request and audit record, restart the application process, verify the same records are readable, and confirm failures still return non-success without cache substitution. Before this, rotate the credential removed from utility source if it was real. Do not use production data or enable real notification delivery.

## MongoDB restart verification attempt — no safe target (2026-11-26)

Durability status remains **NOT VERIFIED**. The local `mongod` executable was absent; `127.0.0.1:27017` was unreachable; `MONGODB_URI` and other Mongo/database environment variable names were absent; Docker CLI existed but `docker info` failed because the daemon was unusable. `mongosh` was installed but had no server to connect to. Windows service enumeration could not run because access to Service Control Manager was denied. No database connection or write was attempted.

As a result, synthetic patient, request, and audit records were not created; read/update/direct inspection and process restart recovery were not run. Exact infrastructure outputs, limitations, and prerequisites are in `RAKSHAI_MONGODB_DURABILITY_VERIFICATION.md`.

The regression suites passed: persistence 6/6; patient authorization 3/3; Phase 1 security 6/6; Phase 2 + coordination API 11/11; donor 16/16; webhook 20/20; dashboard + isolation 13/13; complete Node suite 95/95, 0 failed, 0 skipped. These are mock/fake-provider or isolated tests and do not establish MongoDB durability.

No application code, test code, or database data changed. No notification was sent. The test-isolation remediation handoff remains absent in both the working tree and inspected Git history; no contents were invented.

**Next prerequisite:** provide a usable local MongoDB test server or verified nonproduction MongoDB connection and ensure the test-only database is isolated. The application currently chooses database `raksha` in `lib/mongodb.ts`; confirm that target before writing synthetic records.

## Local MongoDB verification — stopped before writes (2026-11-26)

The earlier environment-only block is superseded by this follow-up: direct `mongosh` access to `mongodb://127.0.0.1:27017/rakshai_durability_test` succeeded read-only and reported database name `rakshai_durability_test`, ping ok. However, source inspection found a stronger application-isolation blocker: `lib/mongodb.ts:168` reads `MONGODB_URI`, while `getDb()` at `:216` explicitly selects `client.db("raksha")`; `getPersistentDb()` at `:232-235` delegates to it. The URI path alone cannot direct application persistence to the test database. In accordance with the stop rule, no patient, blood request, or audit write was attempted, and no connection to `raksha` was made.

Application-level Mongo testing was also unavailable because an inline Node driver import failed `ERR_MODULE_NOT_FOUND: Cannot find package 'mongodb'`; package files declare it but this environment cannot resolve it. Direct `mongosh` ping and mock/fake-provider tests are not application durability proof. No explicit collection/index creation calls were found in `lib` or `app`.

Regression tests passed: persistence 6, patient authorization 3, Phase 1 security 6, Phase 2 + coordination API 11, donor workflow 16, webhooks 20, dashboard + isolation 13, full Node suite 95 (all zero failures/skips). Exact commands and outcomes are in `RAKSHAI_MONGODB_DURABILITY_TEST_HANDOFF.md`.

No application/test code or database data changed. Durability remains **NOT VERIFIED**.

**Next task:** make the database name configurable while preserving `raksha` as the default; add effective-database selection coverage; install/resolve the MongoDB driver; then repeat the durability test with the exact isolated database and name assertion before writes.

## Follow-up — database selection is configurable (2026-11-26)

The hardcoded `client.db("raksha")` issue is fixed in `lib/mongodb.ts`. Selection precedence is explicit `MONGODB_DB_NAME`, then the database path in `MONGODB_URI`, then the unchanged default `raksha`. Invalid names and disagreement between an explicit override and URI database path fail clearly; the selected driver handle is verified before being returned. No `.env` files or manifests/lockfiles were changed.

The MongoDB dependency was declared correctly (`mongodb@7.3.0`) but missing from local `node_modules`; it is now resolvable. A read-only application-driver check connected to exactly `rakshai_durability_test` and asserted Mongo mode and non-memory status. **No patient/request/audit records were written.** This verifies connection selection only. Restart durability is still **NOT TESTED**.

New database-selection regression suite: 6/6. Complete Node suite: 101 passed, 0 failed, 0 skipped. All requested persistence, authorization, security, coordination, donor, webhook, and dashboard/isolation test groups passed; see `RAKSHAI_DATABASE_CONFIGURATION_FIX_HANDOFF.md` for exact commands.

**Single next task:** perform synthetic record persistence and application restart recovery in `rakshai_durability_test`, verifying the configured database name before writing.

## Final MongoDB recovery verification (2026-11-26)

Core persistence and restart recovery is now **VERIFIED for the specific patient, request, and coordination-audit paths tested** in the local database `rakshai_durability_test`. The actual application driver asserted the effective database, Mongo mode, and non-memory mode before any write and before recovery reads. No connection to `raksha` was made.

The synthetic patient was inserted through the app database layer, updated, and reread. The linked blood request was created through the authenticated application POST handler and `CoordinationEngine`/`CoordinationStore`. The route-generated audit and explicit synthetic audit were read back. The writer process closed and exited; a fresh Node process reconnected and recovered those records. Request and audit timestamps/IDs and the patient/request relationship remained stable. The patient GET route returned HTTP 200 after restart. Records were retained; no database/collection drops or cleanup occurred.

Exact IDs, values, timestamps, process boundaries, and limitations are recorded in `RAKSHAI_FINAL_MONGODB_DURABILITY_HANDOFF.md`. The test was an app persistence-process restart, not a full Next.js HTTP server restart. No live Mongo write failure was induced; fail-closed behavior remains verified by synthetic fake/unavailable-provider tests.

Regression verification: database selection 6/6; persistence 6/6; patient authorization 3/3; Phase 1 security 6/6; Phase 2/API 11/11; donor 16/16; webhook 20/20; full Node suite **101 passed, 0 failed, 0 skipped**.

**Next task:** make patient signup and its initial coordination request atomic or recoverable, with synthetic tests for failure between the profile and request writes.
