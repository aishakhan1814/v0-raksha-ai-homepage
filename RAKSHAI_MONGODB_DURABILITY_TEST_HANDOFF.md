# RakshAI Local MongoDB Durability Test Handoff

**Date:** 2026-11-26 (Asia/Calcutta)  
**Status:** **NOT VERIFIED** — the exact isolated MongoDB target was reachable, but the application cannot select it without changing its database configuration. The user explicitly required stopping before writes in that case.  
**Application/test code changes:** none. **MongoDB writes:** none.

## Scope and inspection

Read `AGENTS.md`, `CURRENT_STATE.md`, `RAKSHAI_PERSISTENCE_RELIABILITY_HANDOFF.md`, `RAKSHAI_MONGODB_DURABILITY_VERIFICATION.md`, `RAKSHAI_MASTER_AUDIT_HANDOFF.md`, `RAKSHAI_NEXT_PHASE_RECOMMENDATIONS.md`, `RAKSHAI_TEST_FAILURE_INVESTIGATION.md`, `lib/mongodb.ts`, coordination storage, relevant patient/request routes, tests, and database scripts.

The older `RAKSHAI_TEST_ISOLATION_REMEDIATION_HANDOFF.md` remains absent from the working tree. `git log --all --oneline -- RAKSHAI_TEST_ISOLATION_REMEDIATION_HANDOFF.md` produced no entries. No content was inferred.

## Database configuration finding — stop condition

`lib/mongodb.ts:168` reads `process.env.MONGODB_URI` (otherwise defaults to a URI ending in `/raksha`). `initClient()` at `:171-178` passes that URI to `MongoClient`. However, `getDb()` at `:212-221` explicitly invokes `client.db("raksha")`. That explicit argument overrides the database path in the URI. `getPersistentDb()` at `:232-235` calls `getDb()` and inherits the same hardcoded selection. No `MONGODB_DB_NAME` setting exists in the implementation.

Therefore setting `MONGODB_URI=mongodb://127.0.0.1:27017/rakshai_durability_test` is **not sufficient** for RakshAI's application integration: its database handle would still select `raksha`. The user prohibited changing normal configuration and required stopping before writes if exact test database isolation could not be guaranteed. I stopped before writes. I did not call any patient/request API or coordination store write against MongoDB.

Collection creation/index observations: no explicit `createCollection`, `createIndex`, `createIndexes`, or `ensureIndex` calls were found under `lib` or `app`. Code requests collection handles and writes documents. This review did not exercise collection/index creation in MongoDB. The MongoDB server's default implicit collection behavior is not evidence that application-specific indexes or constraints exist.

## Safe direct connection check (read-only only)

The only database connection command used was `mongosh` with the exact URI `mongodb://127.0.0.1:27017/rakshai_durability_test`, running `db.getName()` and `{ping: 1}` only. Result:

```json
{"databaseName":"rakshai_durability_test","pingOk":true}
```

This confirms the direct `mongosh` session selected the requested local test database. It did not inspect application behavior or write records. No connection to `raksha` was made by this direct command.

An attempt to use the application's Node MongoDB driver from a read-only inline check failed before connecting: `ERR_MODULE_NOT_FOUND: Cannot find package 'mongodb' imported from .../[eval1]`. The dependency is declared in `package.json` and `package-lock.json`, but it is not installed/resolvable in the current workspace runtime. The Node test suite uses test-mode fake/in-memory adapters and does not fill this integration gap.

## Persistence results

| Requested item | Result |
|---|---|
| Exact database name directly verified | `rakshai_durability_test` (`mongosh` selected DB name plus successful ping). |
| Application integration isolated to exact database | **No** — `getDb()` hardcodes `client.db("raksha")`; stop condition applies. |
| Patient created/read/updated | **NOT RUN**. |
| Blood request created/read/ownership checked | **NOT RUN**. |
| Audit record created/read | **NOT RUN**. |
| Failed-write behavior against actual MongoDB | **NOT RUN**. Existing tests cover synthetic unavailable/fake-provider failures only. |
| Application stopped/restarted | **NOT RUN**. No application process was started for the durability exercise. |
| Values/IDs/relationships/timestamps recovered after restart | **NOT RUN**. |
| Database or collection mutated | **No**. Records created: **none**. |

Direct connectivity is **PARTIALLY VERIFIED**. Application-level persistence and restart durability are **NOT VERIFIED**. No durability claim is made from the direct ping or fake-provider tests.

## Failure handling

The current code's unavailable-storage behavior remains covered by `tests/test_persistence_reliability.mjs`: fake-provider request errors propagate without caching success; JSON write failures surface; in-memory fallback is labeled ephemeral and rejects writes outside Node tests; production fallback is rejected even when the legacy override is set; synthetic donor registration returns unavailable rather than success when its Mongo target is unreachable; synthetic URI details are excluded from response/error output. These are test-harness results, not a real Mongo failure test.

## Regression tests

All commands ran from the repository root. Each exited 0; counts are TAP summaries.

| Command | Total | Passed | Failed | Skipped |
|---|---:|---:|---:|---:|
| `node --experimental-strip-types --test --test-reporter=tap tests/test_persistence_reliability.mjs` | 6 | 6 | 0 | 0 |
| `node --experimental-strip-types --test --test-reporter=tap tests/test_patient_request_authorization.mjs` | 3 | 3 | 0 | 0 |
| `node --experimental-strip-types --test --test-reporter=tap tests/test_phase1_security.mjs` | 6 | 6 | 0 | 0 |
| `node --experimental-strip-types --test --test-reporter=tap tests/test_phase2_workflow.mjs tests/test_coordination_api_routes.mjs` | 11 | 11 | 0 | 0 |
| `node --experimental-strip-types --test --test-reporter=tap tests/test_donor_coordination_workflow.mjs` | 16 | 16 | 0 | 0 |
| `node --experimental-strip-types --test --test-reporter=tap tests/test_inbound_webhooks.mjs` | 20 | 20 | 0 | 0 |
| `node --experimental-strip-types --test --test-reporter=tap tests/test_coordination_dashboard_ui.mjs tests/test_coordination_store_isolation.mjs` | 13 | 13 | 0 | 0 |
| `node --experimental-strip-types --test --test-reporter=tap tests/*.mjs` | 95 | 95 | 0 | 0 |

The full suite printed `1..95`, `# pass 95`, `# fail 0`, `# skipped 0`, exit code 0. These tests do not establish live Mongo persistence. No tests were weakened or skipped. Nonfatal module-type warnings occurred; Phase 2 used the local model fallback after remote DNS failure.

## Required next step

Make the database name explicit/configurable in the application's database factory (or introduce a test-only database handle that is used by the actual application persistence layer), while retaining the normal `raksha` default. Add a regression that asserts the effective DB name. Only then rerun this task using the exact isolated URI and re-verify the connected database name before the first write. Ensure the Node MongoDB dependency is installed/resolvable. Do not write to `raksha` during the follow-up.

## Files changed

- Created `RAKSHAI_MONGODB_DURABILITY_TEST_HANDOFF.md`.
- Updated `CURRENT_STATE.md`, `RAKSHAI_PERSISTENCE_RELIABILITY_HANDOFF.md`, `RAKSHAI_MONGODB_DURABILITY_VERIFICATION.md`, and `RAKSHAI_NEXT_PHASE_RECOMMENDATIONS.md`.
- No application code, test code, database records, or JSON data changed.

## Follow-up — safe database selection fixed (2026-11-26)

The database-selection stop condition from the prior verification is resolved in code. `lib/mongodb.ts` now selects `MONGODB_DB_NAME` when supplied, else the URI path, else the unchanged `raksha` default. It validates names and rejects conflicting explicit URI/override values before `client.db()` selection; it also verifies the selected driver's reported database name. `tests/test_mongodb_database_selection.mjs` covers default, explicit test target, invalid/empty names, mismatch rejection, and driver-handle mismatch.

The earlier driver resolution failure was due to `node_modules/mongodb` being absent even though `mongodb@7.3.0` was declared correctly in package.json and package-lock.json. The package is now resolvable; package manifests/lockfile were not changed.

A read-only process using RakshAI's actual `getDb()` connected via the MongoDB driver to `rakshai_durability_test`; assertions confirmed that name, `isInMemory=false`, `persistenceMode=mongodb`, and not `raksha`. No records or collections were written. This establishes application connection selection only; record persistence and restart recovery remain **NOT TESTED**.

Regression suites passed: DB selection 6, persistence 6, patient auth 3, Phase 1 security 6, Phase 2/API 11, donor 16, webhooks 20, dashboard/isolation 13, full suite **101 passed, 0 failed, 0 skipped**. Regression runs used an unreachable loopback port to ensure they did not contact MongoDB. Full details are in `RAKSHAI_DATABASE_CONFIGURATION_FIX_HANDOFF.md`.

**Next task:** execute the synthetic patient/request/audit write-read-update-restart check against `rakshai_durability_test`, asserting the database name before any write.

## Final durability result — core records recovered after process restart (2026-11-26)

The database-selection fix enabled the actual application driver and persistence layer to run safely against `rakshai_durability_test`. Before writes, every write/read process asserted the exact database name, `isInMemory=false`, and `persistenceMode=mongodb`. No connection to `raksha` occurred.

Created and retained synthetic patient `SYNTH-PATIENT-DURABILITY-0852d6acfe8849f2a922545a38cda8e6`, request `REQ-1795675334393-6055D6`, engine audit `EVT-1795675334393-29543E`, and explicit audit `SYNTH-AUDIT-DURABILITY-0852d6acfe8849f2a922545a38cda8e6`. Patient marker update, request ownership link, request and audit timestamps were verified before exit and after a separate Node application-persistence process restarted. The authenticated patient GET request handler returned the stored request after restart. MongoDB service was left running.

Persistence 6/6, database selection 6/6, patient authorization 3/3, Phase 1 security 6/6, Phase 2/API 11/11, donor 16/16, webhook 20/20, full suite **101 passed, 0 failed, 0 skipped**. Test commands used a dead local port to prevent regression tests touching MongoDB. Exact evidence in `RAKSHAI_FINAL_MONGODB_DURABILITY_HANDOFF.md`.

Durability is **VERIFIED for these tested Mongo-backed paths across separate application persistence processes**. Full Next.js HTTP server restart and other collections were not tested. Failed-write behavior uses synthetic/fake unavailable-storage regression tests; no live server failure was induced.

No code, `.env`, JSON project data, or existing database was changed. Only the named synthetic records were created and retained in the explicitly isolated test database.

**Next task:** make patient signup plus initial request persistence atomic or recoverable, preserving honest error behavior if the second write fails.
