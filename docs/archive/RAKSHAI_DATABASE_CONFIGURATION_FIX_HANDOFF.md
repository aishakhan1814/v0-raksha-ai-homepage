# RakshAI Database Configuration Fix Handoff

**Date:** 2026-11-26 (Asia/Calcutta)  
**Objective:** make the application's effective MongoDB database safely configurable, preserve `raksha` as the default, and verify the driver selects the explicitly isolated local test database without writing records.  
**Result:** configuration fix **IMPLEMENTED AND VERIFIED**; actual app driver connection to `rakshai_durability_test` **VERIFIED**; record durability/restart **NOT TESTED** by scope.  
**No MongoDB records were written.**

## Inspection findings

- `MONGODB_URI` is read in `lib/mongodb.ts`; previously `getDb()` always called `client.db("raksha")`, overriding any URI database path.
- No `MONGODB_DB_NAME` setting existed.
- `mongodb@7.3.0` was correctly present in both `package.json` and `package-lock.json`; local `node_modules` existed but `node_modules/mongodb` did not. `npm ls mongodb --depth=0` reported an empty tree. This was an incomplete local dependency installation, not an incorrect manifest or lockfile declaration.
- The persistence tests use Node's test runtime, fake providers, or the explicit in-memory adapter. They do not establish real MongoDB durability.
- Application code does not explicitly call `createCollection`, `createIndex`, `createIndexes`, or `ensureIndex` under `lib`/`app`; no custom index creation was found.

## Implementation

`lib/mongodb.ts` now exports `resolveMongoDatabaseName()` and `selectMongoDatabase()` and uses the selector in `getDb()`.

Selection rules:

1. If `MONGODB_DB_NAME` is supplied, it is validated and selected. When an explicit database path is also present in `MONGODB_URI`, the names must agree; a mismatch throws `DatabaseConfigurationError` before `client.db()` is called.
2. Otherwise a database path in `MONGODB_URI` is decoded, validated, and selected.
3. If neither is present, the default remains `raksha`.
4. Empty, whitespace-padded, over-64-byte, or MongoDB-invalid names are rejected with a clear configuration error. A driver-returned `databaseName` mismatch also fails explicitly instead of selecting a fallback.

The URI remains the connection endpoint configuration. The explicit name is used consistently by the application selector. No `.env` or `.env.local` file was modified, and connection strings are not logged.

## Driver resolution

The MongoDB dependency was declared correctly at version `^7.3.0`, with `7.3.0` pinned in the lockfile. The actual cause of the earlier `ERR_MODULE_NOT_FOUND` was that the package directory was absent from the existing local `node_modules` installation. Installing the already-declared `mongodb@7.3.0` package made `node_modules/mongodb` resolvable; `npm ls mongodb --depth=0` then reported `mongodb@7.3.0`.

Install verification used the existing package declaration/version. No package manifest or lockfile changes were made. A task-scoped temporary install directory was removed after use. The final application driver check imported `mongodb` through normal application module resolution.

## Safe application connection check

The application was run with command-scoped environment values only:

- `MONGODB_URI=mongodb://127.0.0.1:27017/rakshai_durability_test`
- `MONGODB_DB_NAME=rakshai_durability_test`

Executed a read-only Node process importing `getDb()` and the connection promise from `lib/mongodb.ts`. Before closing the client, it asserted:

- `db.databaseName === "rakshai_durability_test"`
- `db.isInMemory === false`
- `db.persistenceMode === "mongodb"`
- `db.databaseName !== "raksha"`

Observed output:

```json
{"databaseName":"rakshai_durability_test","isInMemory":false,"persistenceMode":"mongodb"}
```

The process exited 0. This verifies actual application driver selection and connection, not merely `mongosh` access. No collection, API write, or document write was performed. No patient, blood request, audit record, update, or restart recovery was attempted. Durability remains **NOT TESTED**.

## Regression tests

New `tests/test_mongodb_database_selection.mjs` has six tests covering:

- `raksha` remains selected when no database override or URI database path is provided.
- URI path and explicit override select `rakshai_durability_test`.
- Empty/invalid names fail validation.
- Conflicting URI/override names fail before database selection.
- A driver handle reporting a different database name fails explicitly.

All commands ran from the repository root. To prevent test execution from contacting the running local Mongo service or `raksha`, the parent test command used a temporary unavailable localhost URI at port 1. No database access occurred during these regression runs.

| Command | Total | Passed | Failed | Skipped |
|---|---:|---:|---:|---:|
| `node --experimental-strip-types --test --test-reporter=tap tests/test_mongodb_database_selection.mjs` | 6 | 6 | 0 | 0 |
| `node --experimental-strip-types --test --test-reporter=tap tests/test_persistence_reliability.mjs` | 6 | 6 | 0 | 0 |
| `node --experimental-strip-types --test --test-reporter=tap tests/test_patient_request_authorization.mjs` | 3 | 3 | 0 | 0 |
| `node --experimental-strip-types --test --test-reporter=tap tests/test_phase1_security.mjs` | 6 | 6 | 0 | 0 |
| `node --experimental-strip-types --test --test-reporter=tap tests/test_phase2_workflow.mjs tests/test_coordination_api_routes.mjs` | 11 | 11 | 0 | 0 |
| `node --experimental-strip-types --test --test-reporter=tap tests/test_donor_coordination_workflow.mjs` | 16 | 16 | 0 | 0 |
| `node --experimental-strip-types --test --test-reporter=tap tests/test_inbound_webhooks.mjs` | 20 | 20 | 0 | 0 |
| `node --experimental-strip-types --test --test-reporter=tap tests/test_coordination_dashboard_ui.mjs tests/test_coordination_store_isolation.mjs` | 13 | 13 | 0 | 0 |
| `node --experimental-strip-types --test --test-reporter=tap tests/*.mjs` | 101 | 101 | 0 | 0 |

The complete suite exited 0 and printed `1..101`, `# pass 101`, `# fail 0`, `# skipped 0`. The test host used the local model fallback after the remote model DNS lookup failed; tests passed. Nonfatal Node module-type warnings remain.

## Files changed

- `lib/mongodb.ts`
- `tests/test_mongodb_database_selection.mjs` (new)
- `RAKSHAI_DATABASE_CONFIGURATION_FIX_HANDOFF.md` (new)
- `CURRENT_STATE.md`
- `RAKSHAI_MONGODB_DURABILITY_TEST_HANDOFF.md`
- `RAKSHAI_PERSISTENCE_RELIABILITY_HANDOFF.md`
- `RAKSHAI_NEXT_PHASE_RECOMMENDATIONS.md`

No database records, JSON project data, notifications, authentication behavior, or unrelated application code were changed. The default database remains `raksha` when no URI database path or explicit override is given.

## Remaining limitation and next task

The app can now be pointed safely at `rakshai_durability_test`, and the actual driver connection/name were verified. No patient/request/audit writes or process restart were conducted in this task. The next recommended task is the explicitly scoped synthetic write/read/update/restart verification using this database, with the effective database assertion repeated before the first write.
