# RakshAI MongoDB Durability Verification

**Date:** 2026-11-26 (Asia/Calcutta)  
**Result:** **NOT VERIFIED** — no safe, reachable nonproduction MongoDB was available.  
**Scope:** inspect local database infrastructure, confirm whether a safe target exists, run regression suites that do not require live MongoDB, and document the blocker. No MongoDB was contacted or written to. No application code was changed.

## Documents and history inspected

Read `AGENTS.md`, `CURRENT_STATE.md`, `RAKSHAI_PERSISTENCE_RELIABILITY_HANDOFF.md`, `RAKSHAI_MASTER_AUDIT_HANDOFF.md`, `RAKSHAI_NEXT_PHASE_RECOMMENDATIONS.md`, and `RAKSHAI_TEST_FAILURE_INVESTIGATION.md`.

`RAKSHAI_TEST_ISOLATION_REMEDIATION_HANDOFF.md` does not exist in the working tree (`Test-Path` returned `False`). `git log --all --oneline -- RAKSHAI_TEST_ISOLATION_REMEDIATION_HANDOFF.md` returned no commits. No contents are inferred for that absent file. Test-isolation evidence is present in `CURRENT_STATE.md` and `RAKSHAI_TEST_FAILURE_INVESTIGATION.md`.

## Infrastructure checks

Commands were run from `C:\Users\Alfalima\Downloads\RAKSHAAI`. Connection strings and environment variable values were not printed.

| Check | Result | Evidence |
|---|---|---|
| MongoDB server binary | **Not installed / not found** | `Get-Command mongod` returned no command. |
| MongoDB client | Installed | `Get-Command mongosh` found the client. A client alone is not a server or a connection. |
| Legacy `mongo` binary | Not found | `Get-Command mongo` returned no command. |
| Local Mongo listener | **Unavailable** | .NET TCP probe to `127.0.0.1:27017` returned `LOCAL_MONGODB_PORT_27017_REACHABLE=False`. |
| Windows Mongo service | Could not be enumerated | `Get-Service` failed with “Cannot open Service Control Manager” due to execution permissions. This check is inconclusive; the failed localhost TCP probe independently shows no listener on the expected port. |
| MongoDB connection configuration | **Absent** | `MONGODB_URI_CONFIGURED=False`; enumeration of environment variable names matching Mongo/database configuration returned `DB_ENV_VAR_NAMES=NONE`. No values were emitted. |
| Docker CLI | Installed | `Get-Command docker` found the CLI. |
| Docker daemon | **Not usable** | `docker info --format '{{.ServerVersion}}'` failed; `DOCKER_DAEMON_USABLE=False`. No container was created. |

There is no evidence of an available local test database or configured nonproduction MongoDB connection. No production connection was attempted. The existing synthetic localhost failure tests use port 1; they are isolated test fixtures, not a MongoDB service.

## Durability exercise

The verification stopped before database operations because there was no safe MongoDB target. Accordingly:

| Requested check | Result |
|---|---|
| Verify target database name and environment | **NOT RUN** — no connection target exists. |
| Create synthetic patient | **NOT RUN**; records created: none. |
| Read patient directly from MongoDB | **NOT RUN**. |
| Create associated synthetic blood request | **NOT RUN**; records created: none. |
| Verify request ownership and relationship | **NOT RUN**. |
| Create/read synthetic audit record | **NOT RUN**. |
| Update a record and verify new value | **NOT RUN**. |
| Stop and restart application; recover records | **NOT RUN**. No application server was launched for this check. |
| Verify IDs, relationships, timestamps, and updated values across restart | **NOT RUN**. |
| Inspect MongoDB directly | **NOT RUN**; `mongosh` was not pointed at any database. |

No patient, request, or audit IDs exist from this attempted verification. No real or synthetic database records were created.

## Failure handling evidence

No live failure was induced against a database, because there was no configured test target. Existing automated tests safely exercise unavailable-storage behavior using synthetic data and an unreachable loopback endpoint:

- The persistence regression test confirms donor registration returns unavailable instead of reporting success when storage is unavailable.
- The same suite checks that production mode rejects memory fallback even when the legacy override is set, and that memory writes are rejected outside the automated test runtime.
- The tests check that the synthetic Mongo URI is not included in response bodies or captured error output.
- Coordination request write failures propagate and do not create a memory-cached success; JSON write failures surface.

These results verify application failure-handling contracts in the test harness, not the configuration or behavior of a real Mongo deployment. No credentials or sensitive connection details were printed in responses or logs during this task.

## Regression test results

All commands ran from the repository root. No test was skipped or weakened.

| Command | Tests | Passed | Failed | Skipped |
|---|---:|---:|---:|---:|
| `node --experimental-strip-types --test --test-reporter=spec tests/test_persistence_reliability.mjs` | 6 | 6 | 0 | 0 |
| `node --experimental-strip-types --test --test-reporter=spec tests/test_patient_request_authorization.mjs` | 3 | 3 | 0 | 0 |
| `node --experimental-strip-types --test --test-reporter=spec tests/test_phase1_security.mjs` | 6 | 6 | 0 | 0 |
| `node --experimental-strip-types --test --test-reporter=spec tests/test_phase2_workflow.mjs tests/test_coordination_api_routes.mjs` | 11 | 11 | 0 | 0 |
| `node --experimental-strip-types --test --test-reporter=spec tests/test_donor_coordination_workflow.mjs` | 16 | 16 | 0 | 0 |
| `node --experimental-strip-types --test --test-reporter=spec tests/test_inbound_webhooks.mjs` | 20 | 20 | 0 | 0 |
| `node --experimental-strip-types --test --test-reporter=spec tests/test_coordination_dashboard_ui.mjs tests/test_coordination_store_isolation.mjs` | 13 | 13 | 0 | 0 |
| `node --experimental-strip-types --test --test-reporter=tap tests/*.mjs` | 95 | 95 | 0 | 0 |

Full suite output: `1..95`, `# pass 95`, `# fail 0`, `# skipped 0`, exit code 0. Nonfatal `MODULE_TYPELESS_PACKAGE_JSON` warnings occurred. The Phase 2 scenario logged that `raksha-model-api.onrender.com` could not resolve and exercised its local fallback; that scenario passed. No outbound notifications were sent.

## Limitations and required setup

Durability is **NOT VERIFIED**. A fake database provider proving that a new store instance can read a previously acknowledged fake write does not establish persistence in MongoDB. JSON persistence and in-memory tests also do not establish MongoDB restart durability.

Minimum prerequisites for a real verification:

1. Make a local MongoDB server available, either by installing/running `mongod` or by making an already-installed Docker daemon usable and starting a local test-only Mongo container. No paid service is required.
2. Configure a test-only `MONGODB_URI` targeting an unmistakably named dedicated database, e.g. `rakshai_durability_test_only`; do not use production credentials or a production database. The application currently hardcodes database name `raksha`, so a separate test URI/database name support or an isolated local Mongo instance may be needed to guarantee isolation.
3. Confirm the actual target database before writing. Disable external providers/notifications and use only synthetic records.
4. Run the patient/request/audit write/read/update, stop the whole process, restart, and verify direct Mongo contents and API recovery. Keep the test database and records; do not reset or drop data as part of this task.

## Changed files

- Created `RAKSHAI_MONGODB_DURABILITY_VERIFICATION.md`.
- Updated `CURRENT_STATE.md`, `RAKSHAI_PERSISTENCE_RELIABILITY_HANDOFF.md`, `RAKSHAI_MASTER_AUDIT_HANDOFF.md`, and `RAKSHAI_NEXT_PHASE_RECOMMENDATIONS.md` with the NOT VERIFIED status, infrastructure evidence, test results, and next prerequisite.
- **No application code or test code changed.** No database data was changed.

## Recommended next task

Make a safe local MongoDB test instance available (or provide a verified nonproduction connection), confirm its isolated test database target without exposing credentials, then run the synthetic persistence and restart acceptance check. Keep production credentials/data and real notifications out of scope.

## Follow-up — local target pinged; application integration blocked (2026-11-26)

The local `mongosh` read-only ping now verifies that `rakshai_durability_test` is reachable. This does not change the durability status: **NOT VERIFIED**. `lib/mongodb.ts` reads the URI but passes the hardcoded database name `raksha` to `client.db()`. The application therefore cannot guarantee it writes to the requested isolated database. Per the instruction to stop before any write when isolation cannot be guaranteed, no synthetic records were written, no application process was restarted, and no `raksha` connection was made.

The Node MongoDB driver package is declared but not resolvable in this checkout (`ERR_MODULE_NOT_FOUND` on an inline import). No app-level database test was possible. Regressions passed: full Node 95/95, plus persistence 6/6, patient auth 3/3, Phase 1 6/6, Phase 2/API 11/11, donor 16/16, webhook 20/20, dashboard/isolation 13/13. These are tests using mock/fake/in-memory adapters.

See `RAKSHAI_MONGODB_DURABILITY_TEST_HANDOFF.md` for exact commands, database selection evidence, and what remains untested. No code or DB records changed.

**Recommended next task:** configure DB-name selection in the app with `raksha` retained as default, test that selection, and make the declared Mongo driver available before repeating the isolated durability run.
