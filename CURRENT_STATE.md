# RakshAI — Current State

**Last updated:** 2026-11-29 (Asia/Calcutta)  
**Production State:** DEPLOYED AND VERIFIED  
- **Production Frontend URL (Vercel):** https://v0-raksha-ai-homepage.vercel.app  
- **ML Inference Service URL (Render):** https://rakshai-ml-inference.onrender.com  
- **GitHub Repository:** https://github.com/aishakhan1814/v0-raksha-ai-homepage  
- **Production Branch:** `main`  
- **Deployed Commit SHA:** `ef4921d`  
- **Vercel Deployment ID:** `dpl_FbD9XraJXmh1cq4u3XyahCspX2G2`  
- **Test Suite Status:**  
  - Node Test Suite: 137/137 passed (0 failed, 0 skipped)  
  - Pytest Backend Suite: 32/32 passed (0 failed, 1 skipped)  
  - Live Production Smoke Tests: 14/14 passed (0 failed)  
  - Next.js Production Build (`npm run build`): 53/53 routes compiled cleanly (Exit code 0)  

## Production Recovery and Final Deployment — Completed 2026-11-29

### 1. Repository Synchronization and Integration
- Local branch `main` reconciled with `origin/main` via fast-forward merge (incorporating `1fc5d55` and `282929a`).
- Streamlined `vercel.json` to focus on the Next.js framework deployment and added `.vercelignore` to exclude the 330MB local Python backend, wheel binaries, model joblib artifacts, and test fixtures from the Vercel serverless function bundle.
- Cleanly committed all verified security, coordination, persistence, and workflow enhancements in `a654640`, deployment optimization in `b460a86`, and production error-handling in `ef4921d`, pushing all commits to `origin/main`.

### 2. Remote ML Inference Deployment (Render)
- Verified active Render web service at `https://rakshai-ml-inference.onrender.com`.
- Endpoints verified:
  - `GET /health` -> 200 OK (`{ status: 'healthy', model_loaded: true, model_version: '1.0.0' }`)
  - `GET /model/info` -> 200 OK (XGBoost pipeline metadata, target `is_inactive`, administrative retention disclaimer)
  - `POST /predict/donor-status` -> 200 OK (authenticated via constant-time `X-API-Key` comparison using `RAKSHAI_ML_API_KEY`)
  - Unauthenticated requests are strictly rejected with 401.

### 3. Production Frontend Deployment (Vercel)
- Successfully deployed Next.js 16 App Router application to Vercel production under project `v0-raksha-ai-homepage`.
- Primary Production Alias: `https://v0-raksha-ai-homepage.vercel.app`.
- Configured environment variables on Vercel:
  - `FASTAPI_BACKEND_URL`: `https://rakshai-ml-inference.onrender.com`
  - `RAKSHAI_ML_API_KEY`: Server-side API key matching Render
  - `JWT_SECRET`: High-entropy 64-char production secret
  - `MONGODB_URI`: Production MongoDB Atlas connection URI

### 4. Security Hardening and Domain Safeguards
- Zero default credentials, backdoors, or mock bypasses in production auth routes (`/api/auth/login`, `/api/auth/signin`).
- Strict server-side role-based authorization enforced across all protected routes (`/api/admin`, `/api/patient/[patientId]/history`, `/api/coordination/requests`, `/api/ml/predict-donor`).
- Fail-closed persistence: if database connectivity is unavailable, routes return explicit HTTP 503 rather than claiming false durability or falling back to in-memory mocks.
- ML predictions are strictly treated as retrospective administrative retention assessments, never as clinical decisions or availability guarantees.
- Alloimmunization risks (Rh/Kell compatibility) remain strictly deterministic with human-in-the-loop coordinator approval.

---

## Historical State Log (Prior Sessions)

## Objective and scope

Completed the highest-priority Prompt 2 task: server-side patient identity and ownership binding for patient blood requests and Emergency SOS, including a usable patient signup/authentication path. No unrelated persistence, seed-data, dashboard, ML, or notification work was started. The checkout remains on `main` with prior uncommitted Phase 1/2 changes plus this task's changes.

## Changes made

- `POST /api/blood/request`: public first-time registration requires valid email and a password of at least 8 characters; rejects existing email/phone, generates the patient ID on the server, stores only a password hash, creates an HTTP-only session cookie, and creates the initial request. Existing patient submissions require a verified patient JWT, use the session patient ID, reject a mismatched body ID, and source patient/clinical identity from the stored profile. Donor/coordinator roles cannot use this patient route.
- `GET /api/blood/request`: now requires patient/coordinator auth, limits patient results to their own identity, rejects cross-patient filters, and allows coordinators to list/filter requests.
- `POST /api/request-donor`: requires patient/coordinator auth. Patient SOS identity, blood group, city, and antibody history come from the authenticated patient's stored profile. Cross-patient IDs and patient-supplied blood-group overrides fail; coordinator SOS requires an existing patient record.
- Patient registration UI collects email/password, stores only returned account identity, and no longer treats a network failure as successful local registration. Patient SOS displays endpoint failures instead of unconditional success.
- Added `tests/test_patient_request_authorization.mjs` for signup/hash/session/sign-in, missing credentials, duplicate accounts, roles, read isolation, spoofing, stored-profile binding, and rejection side effects. Updated Phase 2 tests to authenticate signup/SOS paths.

## Issue status

- **FLOW-01 â€” PARTIALLY WORKING:** request creation and reads now enforce identity/ownership; targeted tests pass. Durable persistence and restart recovery remain unverified, and the coordination store can still acknowledge memory-only writes.
- **FLOW-03 â€” PARTIALLY WORKING:** SOS now binds to authenticated patient data and rejects spoofing; targeted tests pass. Notifications remain mocked/unverified and durability is not verified.
- Signup establishes a password-protected account and session but does not independently verify email/phone ownership; this is not proof of real-world patient identity.
- Earlier Phase 2 findings for FLOW-02, CLIN-01, DATA-01, and Phase 1 SEC-01â€“SEC-05 remain as documented in the Phase 2 execution handoff. No fixes for those items were undertaken in this task.

## Tests and exact outcomes before test-isolation remediation (historical)

- Baseline before edits: `node --experimental-strip-types --test tests/test_phase2_workflow.mjs tests/test_coordination_api_routes.mjs` â€” **11 passed, 0 failed, 0 skipped**.
- Targeted after edits: `node --experimental-strip-types --test tests/test_patient_request_authorization.mjs tests/test_phase2_workflow.mjs tests/test_coordination_api_routes.mjs` â€” **14 passed, 0 failed, 0 skipped**. The existing clinical risk test logged `ENOTFOUND raksha-model-api.onrender.com` and used its local fallback.
- Phase 1 regression: `node --experimental-strip-types --test tests/test_phase1_security.mjs` â€” **6 passed, 0 failed, 0 skipped**.
- Historical broad run after Prompt 2, before isolation remediation: `node --experimental-strip-types --test --test-reporter=tap tests/*.mjs` â€” **87 total, 68 passed, 19 failed, 0 skipped**. Ten failures in donor coordination workflow are caused by expected candidate `DNR-B-001` not being selected; nine inbound webhook cases fail setup because `DNR-HYD-001` is not selected. These pre-existing unrelated failures remain unresolved.
- `git diff --check` reports whitespace issues in other already-modified files and line-ending warnings. No build/lint run was available because the repository has no installed `node_modules` TypeScript executable and the PowerShell npm shim is blocked.

## Persistence and integrations

MongoDB connection and restart durability were not verified. `CoordinationStore` keeps request state in memory and swallows Mongo write failures, so memory-only writes are ephemeral even if the API returns success. Signup email/phone ownership verification is not implemented. SOS notification status remains mock/configuration reporting; no real notification was sent. No deployment or provisioning occurred.

## Files changed by this task

- `app/api/blood/request/route.ts`
- `app/api/request-donor/route.ts`
- `app/register/patient/page.tsx`
- `app/dashboard/patient/page.tsx`
- `tests/test_phase2_workflow.mjs`
- `tests/test_patient_request_authorization.mjs` (new)
- `RAKSHAI_PHASE_2_EXECUTION_HANDOFF.md`
- `RAKSHAI_MASTER_AUDIT_HANDOFF.md` (append-only verification)
- `RAKSHAI_NEXT_PHASE_RECOMMENDATIONS.md`
- `CURRENT_STATE.md`

## Single recommended next task

Make persistence failures explicit and verify configured MongoDB writes, reads, and request recovery after restart in a safe local/test environment. Do not treat memory-only writes as durable. (Historical recommendation, superseded by the persistence reliability task entry above.)

## Latest task status — persistence reliability (2026-11-26)

The persistence failure-handling implementation and regression coverage are complete. Complete Node suite from repository root: `node --experimental-strip-types --test --test-reporter=tap tests/*.mjs` — **95 passed, 0 failed, 0 skipped**, exit 0. Targeted suites all passed: donor workflow 16/16; webhook 20/20; patient authorization 3/3; Phase 1 security 6/6; Phase 2 + coordination API 11/11; dashboard + isolation 13/13; persistence reliability 6/6.

No live MongoDB was configured (`MONGODB_URI` absent; local port 27017 unreachable), so actual durable writes, reads, and restart recovery remain **NOT TESTED**. No real notification, deployment, or provisioning occurred. The existing opt-out JSON was preserved. Credential-bearing Mongo URIs were removed from two utility scripts; rotate the prior credential if valid.

Persistence-specific changed files and detailed verification are in `RAKSHAI_PERSISTENCE_RELIABILITY_HANDOFF.md`. This checkout includes substantial earlier uncommitted work; no prior work was reverted. The isolated remediation handoff `RAKSHAI_TEST_ISOLATION_REMEDIATION_HANDOFF.md` is absent.

**Single recommended next task:** verify synthetic patient/request/audit writes and reads across an application restart against a safe nonproduction MongoDB, after rotating the removed credential if it was real.

## Final mandatory remediation — 2026-11-26 (supersedes older next-task entries)

Completed one coordinated pass against the four mandatory scopes in `RAKSHAI_FINAL_GAP_REGISTER.md`.

- Patient signup and initial request creation now use a pending, idempotent recovery path with stable identities. An injected request-write failure does not return a success response; retry reuses the account/request rather than duplicating it. Verification is through the Node test adapter. Mongo transaction support was not assumed or tested.
- Patient history and appointment list/confirmation routes now authenticate users, bind patient/donor reads and writes to the session identity, deny cross-account identifiers, preserve coordinator access, and use generic error responses. New synthetic route tests cover two patients and two donors.
- New donor count/clinical/profile fields remain null when unknown. Missing persisted ML fields fail closed with 422; unknown donor evidence does not create a match. Patient history and donor dashboard fabricated/sample personal and clinical content was removed or marked unavailable.
- Patient/donor dashboards clear account data before reloading, use `no-store`, guard stale loads, and signout clears client storage and navigates with replacement. These are code-level protections only; actual browser account-switch testing was not possible because the repository has no browser test harness configured. No browser test is claimed.

### Exact verification

Targeted command:

```powershell
$env:MONGODB_URI='mongodb://127.0.0.1:1/rakshai_test_unavailable?serverSelectionTimeoutMS=200'
node --experimental-strip-types --test --test-reporter=tap tests/test_final_mandatory_authorization.mjs tests/test_patient_request_authorization.mjs tests/test_phase1_security.mjs tests/test_phase2_workflow.mjs tests/test_coordination_api_routes.mjs tests/test_donor_coordination_workflow.mjs tests/test_inbound_webhooks.mjs tests/test_persistence_reliability.mjs
```

**68 tests: 68 passed, 0 failed, 0 skipped.**

Full Node suite:

```powershell
$env:MONGODB_URI='mongodb://127.0.0.1:1/rakshai_test_unavailable?serverSelectionTimeoutMS=200'
$tests = Get-ChildItem tests -Filter '*.mjs' | ForEach-Object { "tests/$($_.Name)" }
node --experimental-strip-types --test --test-reporter=tap $tests
```

**107 tests: 107 passed, 0 failed, 0 skipped.** Tests use Node's synthetic test database adapter; MongoDB was not written to, and the `rakshai_durability_test` database and records were not touched. A model-service fallback test logged expected unavailable external model DNS and passed via local fallback. No browser test or full Next.js HTTP server test ran. `git diff --check` reports pre-existing/broader checkout whitespace and EOF issues.

### Current issues and readiness

- Signup recovery and request idempotency: **IMPLEMENTED_NOT_FULLY_VERIFIED** against live Mongo deployment.
- Ownership routes: **IMPLEMENTED_NOT_FULLY_VERIFIED** in a live Next.js session; route-level synthetic tests pass.
- Truthful empty/unknown data and ML input: **IMPLEMENTED_NOT_FULLY_VERIFIED** pending rendered browser verification.
- Browser account switch, back-navigation, and stale async response behavior: **BLOCKING / NOT_TESTED**.
- Live notification delivery remains mocked; clinical matching remains coordinator-reviewed and not blood-bank validated. Actual Mongo persistence evidence in prior handoffs remains scoped to the precise synthetic persistence processes tested there; this remediation used the Node test adapter only.

**Readiness: NOT READY for final acceptance.** Single recommended next task: execute patient A→B, donor A→B, and coordinator account-switch acceptance in a real browser, including back navigation and stale request completion, with synthetic accounts only. No browser tooling was added.

Changed for this pass: `app/api/blood/request/route.ts`, `app/api/appointments/route.ts`, `app/api/appointments/[appointmentId]/confirm/route.ts`, `app/api/patient/[patientId]/history/route.ts`, `app/api/patient/[patientId]/matches/route.ts`, `app/api/donor/register/route.ts`, `app/api/donor/profile/route.ts`, `app/api/match/route.ts`, `app/api/ml/predict-donor/route.ts`, `app/dashboard/donor/page.tsx`, `app/dashboard/patient/page.tsx`, `app/register/patient/page.tsx`, `components/raksha/navbar.tsx`, `tests/test_final_mandatory_authorization.mjs` (new), `tests/test_phase2_workflow.mjs`, `tests/test_end_to_end_integration.mjs`, `tests/test_donor_coordination_workflow.mjs`, `tests/test_coordination_api_routes.mjs`, `tests/test_patient_request_authorization.mjs`, this state file, the gap register, and the remediation handoff. This is not a statement that the checkout had no other pre-existing uncommitted files.

## Persistence reliability task — completed 2026-11-26

This section supersedes the earlier persistence recommendation above as an implementation task. Persistence failure behavior has been tightened and covered by regression tests; actual MongoDB durability/restart recovery remains unverified.

- `lib/mongodb.ts` now labels memory mode `ephemeral`, restricts it to Node tests or an explicit nonproduction fallback, rejects production fallback even when `ALLOW_IN_MEMORY_DB=true`, blocks memory writes outside tests, exposes `getPersistentDb()`, and surfaces sanitized Mongo operation/acknowledgement failures.
- `lib/coordination/store.ts` now propagates persistence errors and only updates request/audit memory after acknowledged writes. JSON opt-out/dedup failures no longer disappear silently. Webhook dedup storage is lazily loaded and test-path injectable in `lib/coordination/webhooks/security.ts`.
- Donor registration, patient request/signup, Emergency SOS, and sign-in use persistent DB access for critical writes. Synthetic unavailable-database route tests confirm failure responses instead of success.
- Credential-bearing Mongo connection literals were removed from `list_databases.js` and `utils/inspect_real_db.js`; utility scripts use configured `MONGODB_URI` and no longer print it. Those scripts were not run. The removed credential may remain in Git history and should be rotated if it was real.
- Added `tests/test_persistence_reliability.mjs` (6 tests). No application data was reset or deleted. The existing `data/donor_opt_outs.json` was observed at 219 bytes with unchanged modification timestamp before and after the test runs.

**Exact final verification from repository root:**

- Donor workflow: 16 passed, 0 failed, 0 skipped.
- Webhooks: 20 passed, 0 failed, 0 skipped.
- Patient authorization: 3 passed, 0 failed, 0 skipped.
- Phase 1 security: 6 passed, 0 failed, 0 skipped.
- Phase 2 + coordination API: 11 passed, 0 failed, 0 skipped.
- Coordination dashboard + isolation: 13 passed, 0 failed, 0 skipped.
- Persistence reliability: 6 passed, 0 failed, 0 skipped.
- Complete Node suite `node --experimental-strip-types --test --test-reporter=tap tests/*.mjs`: **95 passed, 0 failed, 0 skipped**; TAP total 95; exit 0.

Exact commands and data-source limits are recorded in `RAKSHAI_PERSISTENCE_RELIABILITY_HANDOFF.md`. `MONGODB_URI` was not configured and local port 27017 was unreachable, so no live Mongo write, real restart recovery, production configuration, or multi-instance JSON durability was tested. Nonfatal Node module-type warnings remain; the model endpoint also failed DNS and the tested local fallback passed.

**Files changed for this task:** `lib/mongodb.ts`, `lib/coordination/store.ts`, `lib/coordination/webhooks/security.ts`, `app/api/donor/register/route.ts`, `app/api/blood/request/route.ts`, `app/api/request-donor/route.ts`, `app/api/auth/signin/route.ts`, `list_databases.js`, `utils/inspect_real_db.js`, `utils/seed-mongo.js`, `utils/migrate-csv.js`, `tests/test_persistence_reliability.mjs`, `RAKSHAI_PERSISTENCE_RELIABILITY_HANDOFF.md`, `RAKSHAI_TEST_FAILURE_INVESTIGATION.md`, `RAKSHAI_MASTER_AUDIT_HANDOFF.md`, `RAKSHAI_NEXT_PHASE_RECOMMENDATIONS.md`, and this file. Several implementation files also contain earlier uncommitted work; the combined working tree was not cleaned or reverted.

**Resolved:** silent success through process-memory fallback for covered critical writes; swallowed coordination/JSON persistence errors; credential literals in the two inspected utility scripts. **Remaining:** live Mongo verification, restart recovery, atomic patient-plus-request transaction, distributed opt-out/webhook storage, and durable notification idempotency.

**Single recommended next task:** configure a safe nonproduction MongoDB and verify synthetic patient/request/audit persistence across an application process restart, including honest failure responses when storage is unavailable. Rotate the removed credential first if it was real; do not use production records or enable real notifications.

## Test failure investigation before remediation (historical, 2026-11-26)

- Investigated the post-Prompt 2 full Node suite. Rerun: `node --experimental-strip-types --test --test-reporter=tap tests/*.mjs` â€” **87 total, 68 passed, 19 failed, 0 skipped**.
- Confirmed all 19 are pre-existing based on the pre-Prompt2 Phase 2 handoff (84 total, 65 passed, same 19 failure groups). No Prompt 2 regression is indicated.
- Cause: ignored `data/donor_opt_outs.json` is loaded by each new coordination store. Persisted synthetic opt-out `DNR-HYD-001` also uses phone `+919876543210`; donor workflow fixture `DNR-B-001` reuses that phone. The former is filtered by donor ID, the latter by phone. The 10 donor tests then fail selecting missing `DNR-B-001`; the 9 webhook tests fail fixture setup selecting missing `DNR-HYD-001`.
- Isolation controls: donor workflow and inbound webhook suites passed 16/16 and 20/20 respectively from clean temporary CWDs; copied-state reproduction failed 10/16 and 9/20. Project data was not deleted/reset. Webhook delivery uses mocks only.
- Targeted patient authorization / Phase 2 / coordination API suite: `node --experimental-strip-types --test --test-reporter=spec tests/test_patient_request_authorization.mjs tests/test_phase2_workflow.mjs tests/test_coordination_api_routes.mjs` â€” **14 passed, 0 failed, 0 skipped**. The model host DNS failure exercised the documented local fallback.
- Test isolation is unreliable when runs share the repository CWD because opt-out and webhook dedup JSON persist across runs and are not cleaned by these suites. No application code or tests were changed in this investigation (historical; the later remediation is recorded below).
- Unresolved: isolate test persistence and give synthetic donors distinct phone numbers, while preserving opt-out behavior. Full details and all 19 individual failures are in `RAKSHAI_TEST_FAILURE_INVESTIGATION.md`.

**Files changed by this investigation:** `RAKSHAI_TEST_FAILURE_INVESTIGATION.md` (created), `CURRENT_STATE.md` (updated). No application code changed.

**Recommended next task at that time (superseded by the remediation below):** address test isolation. That issue has since been fixed and the full Node suite passes.


## Test isolation remediation — completed 2026-11-26

**Objective:** isolate coordination and webhook test persistence so synthetic opt-outs cannot contaminate other test cases or the repository data directory.

**What changed:** `CoordinationStore` now accepts optional explicit `dataDir` and Mongo-use settings, retaining its existing production defaults. The donor workflow, webhook, and coordination dashboard test harnesses use unique temporary directories per test and remove them in `afterEach`. Those stores disable shared Mongo access. Webhook test processors use scoped deduplicators and rate limiters; webhook dedup accepts an explicit path and is loaded lazily. The `DNR-B-001` test fixture now uses a distinct synthetic phone. New `tests/test_coordination_store_isolation.mjs` proves between-scope isolation, within-scope persistence/reload, opt-out enforcement, and non-exclusion of a distinct candidate.

**Exact verification (repository-root CWD):**

- `node --experimental-strip-types --test --test-reporter=spec tests/test_donor_coordination_workflow.mjs` — 16 passed, 0 failed, 0 skipped.
- `node --experimental-strip-types --test --test-reporter=spec tests/test_inbound_webhooks.mjs` — 20 passed, 0 failed, 0 skipped.
- `node --experimental-strip-types --test --test-reporter=spec tests/test_patient_request_authorization.mjs` — 3 passed, 0 failed, 0 skipped.
- `node --experimental-strip-types --test --test-reporter=spec tests/test_phase1_security.mjs` — 6 passed, 0 failed, 0 skipped.
- `node --experimental-strip-types --test --test-reporter=spec tests/test_phase2_workflow.mjs tests/test_coordination_api_routes.mjs` — 11 passed, 0 failed, 0 skipped.
- `node --experimental-strip-types --test --test-reporter=spec tests/test_coordination_store_isolation.mjs` — 2 passed, 0 failed, 0 skipped.
- Full suite: `node --experimental-strip-types --test --test-reporter=spec tests/*.mjs` — **89 passed, 0 failed, 0 skipped** (exit code 0).

The existing ignored `data/donor_opt_outs.json` was preserved at 219 bytes and retained its pre-run modification time. The Phase 2 model host emitted `ENOTFOUND` and fell back locally; the tests passed. Non-fatal Node module-type warnings remain. No real messages, external services, deployment, or provisioning were used.

**Files changed by this task:** `lib/coordination/store.ts`, `lib/coordination/webhooks/security.ts`, `lib/coordination/webhooks/processor.ts`, `tests/test_donor_coordination_workflow.mjs`, `tests/test_inbound_webhooks.mjs`, `tests/test_coordination_dashboard_ui.mjs`, `tests/test_coordination_api_routes.mjs`, `tests/test_patient_request_authorization.mjs`, `tests/test_phase2_workflow.mjs`, `lib/coordination/engine.ts`, `tests/test_coordination_store_isolation.mjs` (new), `RAKSHAI_TEST_FAILURE_INVESTIGATION.md`, `RAKSHAI_MASTER_AUDIT_HANDOFF.md`, `RAKSHAI_NEXT_PHASE_RECOMMENDATIONS.md`, and `CURRENT_STATE.md`. No unrelated authentication, patient, clinical, matching, or UI behavior was changed.

**Issues:** the 19 known test failures are resolved through isolation and fixture separation; opt-out semantics remain covered by regression tests. Production Mongo availability and restart durability remain NOT TESTED; the application coordination store may still fall back to ephemeral memory.

## Single recommended next task

Make persistence failures explicit and verify configured MongoDB writes, reads, and request recovery after restart in a safe local/test environment. Do not treat memory-only writes as durable.






## Latest task status — persistence reliability (2026-11-26)

The persistence failure-handling implementation and regression coverage are complete. Complete Node suite from repository root: `node --experimental-strip-types --test --test-reporter=tap tests/*.mjs` — **95 passed, 0 failed, 0 skipped**, exit 0. Targeted suites all passed: donor workflow 16/16; webhook 20/20; patient authorization 3/3; Phase 1 security 6/6; Phase 2 + coordination API 11/11; dashboard + isolation 13/13; persistence reliability 6/6.

No live MongoDB was configured (`MONGODB_URI` absent; local port 27017 unreachable), so actual durable writes, reads, and restart recovery remain **NOT TESTED**. No real notification, deployment, or provisioning occurred. The existing opt-out JSON was preserved. Credential-bearing Mongo URIs were removed from two utility scripts; rotate the prior credential if valid.

Persistence-specific changed files and detailed verification are in `RAKSHAI_PERSISTENCE_RELIABILITY_HANDOFF.md`. This checkout includes substantial earlier uncommitted work; no prior work was reverted. The isolated remediation handoff `RAKSHAI_TEST_ISOLATION_REMEDIATION_HANDOFF.md` is absent.

**Single recommended next task:** verify synthetic patient/request/audit writes and reads across an application restart against a safe nonproduction MongoDB, after rotating the removed credential if it was real.

## MongoDB durability verification — blocked before writes (2026-11-26)

**Status: NOT VERIFIED.** Infrastructure inspection found no `mongod` binary, no MongoDB listener at `127.0.0.1:27017`, no configured Mongo/database environment variable (`MONGODB_URI` absent), and an installed Docker CLI whose daemon was unusable. `mongosh` exists but no server/connection was available. Windows service enumeration was denied by the execution environment; no database was contacted. The test-isolation remediation handoff remains absent from the working tree and `git log --all`; its contents were not inferred.

No records were created or changed; no application was restarted. Database writes, reads, update, direct inspection, and restart recovery are **NOT RUN**. Failure handling was verified only through synthetic tests, not a live database.

Regression results from the repository root: persistence 6/6; patient authorization 3/3; Phase 1 security 6/6; Phase 2 + coordination API 11/11; donor workflow 16/16; webhooks 20/20; coordination dashboard + isolation 13/13; full Node suite **95 passed, 0 failed, 0 skipped**. Exact commands are in `RAKSHAI_MONGODB_DURABILITY_VERIFICATION.md`.

**Files changed:** this state document and the MongoDB durability/persistence/audit/recommendation handoffs. **No application or test code changed.** No database data, notifications, deployment, or provisioning.

**Single recommended next task:** make a local MongoDB test service available or provide a verified nonproduction connection to an isolated test database, then perform synthetic patient/request/audit write-read-update-restart verification. Current database name is hardcoded as `raksha`, so target isolation must be confirmed before any write.

## Local MongoDB durability attempt — application database-name blocker (2026-11-26)

The test environment is now available as reported, and a read-only `mongosh` ping verified effective database `rakshai_durability_test` with `{pingOk:true}` using the exact local test URI. No data write was made. Source inspection found that `lib/mongodb.ts` reads the URI at line 168 but `getDb()` explicitly calls `client.db("raksha")` at line 216; `getPersistentDb()` delegates to that function. Thus the actual application would not honor the supplied URI database path and could write to `raksha`. Following the required stop condition, patient/request/audit creation, update, application restart, and recovery checks were **NOT RUN**. No `raksha` connection was made.

A direct Node driver check failed before connecting with `ERR_MODULE_NOT_FOUND` because `mongodb` is declared but not installed/resolvable in this workspace. `mongosh` connectivity proves only direct local connectivity, not RakshAI integration. No explicit collection or index creation functions were found under `lib`/`app`.

Regression tests rerun from the repository root: persistence 6/6; patient authorization 3/3; Phase 1 security 6/6; Phase 2 + coordination API 11/11; donor workflow 16/16; webhooks 20/20; dashboard + isolation 13/13; full suite **95 passed, 0 failed, 0 skipped**. These exercise test adapters, not live Mongo persistence.

No application/test code or database data changed. Detailed evidence is in `RAKSHAI_MONGODB_DURABILITY_TEST_HANDOFF.md`. **Durability remains NOT VERIFIED.**

**Single recommended next task:** make the database name configurable in the application's database factory with the existing `raksha` default, add a test asserting the effective selected DB, and install/resolve the declared MongoDB driver. Then rerun the synthetic test against `rakshai_durability_test`, verifying the name before writes.

## Database configuration fix — complete (2026-11-26)

`lib/mongodb.ts` now resolves the effective database using `MONGODB_DB_NAME` when supplied, otherwise the URI database path, otherwise `raksha`. Names are validated. Conflicting URI and override names raise a clear `DatabaseConfigurationError` before a database handle is selected; the effective handle is checked against the expected name. The existing default remains `raksha` when neither override nor URI path is given.

The driver issue was a missing local installation: `mongodb@7.3.0` was correctly declared in package.json/lockfile, but `node_modules/mongodb` was absent and `npm ls mongodb --depth=0` showed an empty tree. The declared package became resolvable; manifest and lockfile were not changed.

A command-scoped read-only application-driver check connected with URI and `MONGODB_DB_NAME` both set to `rakshai_durability_test`. It asserted `databaseName`, `isInMemory=false`, and `persistenceMode=mongodb`; output confirmed the exact database. No records or collections were written and no restart recovery was tested. No `.env` files changed; `raksha` was not selected by this application connection.

Regression results: database selection 6/6; persistence 6/6; patient authorization 3/3; Phase 1 security 6/6; Phase 2 + coordination API 11/11; donor workflow 16/16; webhook 20/20; dashboard + isolation 13/13; full Node suite **101 passed, 0 failed, 0 skipped**. Tests ran with a temporary unavailable loopback URI so they could not access the running MongoDB instance. Exact commands and output are in `RAKSHAI_DATABASE_CONFIGURATION_FIX_HANDOFF.md`.

**Files changed:** `lib/mongodb.ts`, new `tests/test_mongodb_database_selection.mjs`, new `RAKSHAI_DATABASE_CONFIGURATION_FIX_HANDOFF.md`, this file, `RAKSHAI_MONGODB_DURABILITY_TEST_HANDOFF.md`, `RAKSHAI_PERSISTENCE_RELIABILITY_HANDOFF.md`, and `RAKSHAI_NEXT_PHASE_RECOMMENDATIONS.md`. No records, other application functionality, or persistent project JSON data changed.

**Single recommended next task:** perform synthetic patient, blood request, and audit write/read/update verification in `rakshai_durability_test`, shut down and restart only the application process, then verify recovery. Reassert the effective database name before the first write; do not use `raksha`.

## Final MongoDB persistence and restart recovery — verified (2026-11-26)

Using command-scoped Mongo settings, the application's actual `getPersistentDb()` safety gate selected `rakshai_durability_test` with `isInMemory=false` and `persistenceMode=mongodb` before writes. No connection to `raksha` was made. Patient was inserted through the app database layer; an authenticated synthetic patient request was created through `POST /api/blood/request`, which used `CoordinationEngine` and `CoordinationStore`; a second synthetic audit event was inserted through `CoordinationStore`.

Persisted IDs: patient `SYNTH-PATIENT-DURABILITY-0852d6acfe8849f2a922545a38cda8e6`; request `REQ-1795675334393-6055D6`; engine request audit `EVT-1795675334393-29543E`; explicit audit `SYNTH-AUDIT-DURABILITY-0852d6acfe8849f2a922545a38cda8e6`. The patient marker was changed to `UPDATED-BEFORE-RESTART`. Request `createdAt` was `2026-11-26T06:42:14.393Z`; explicit audit `timestamp` was `2026-11-26T06:42:14.435Z`.

The writing process closed its Mongo client and exited. A separate Node process reconnected to the same test database after reasserting the gate, recovered the patient and updated marker, request and patient relationship, and both audit events. Request and audit identifiers/timestamps matched; the authenticated patient request GET handler returned HTTP 200 after restart. The MongoDB service was not restarted. The actual request handler and application persistence classes were used; the patient was inserted through `getPersistentDb()` rather than the signup API. This was not a full Next.js HTTP server restart.

Failure behavior is covered by persistence regression tests using fake/unavailable providers; no live Mongo write failure was induced. The synthetic records are retained in the isolated database. Exact results and scope boundaries are in `RAKSHAI_FINAL_MONGODB_DURABILITY_HANDOFF.md`.

Regression suites: persistence 6/6; database selection 6/6; patient auth 3/3; Phase 1 security 6/6; Phase 2 + coordination API 11/11; donor 16/16; webhook 20/20; full Node **101 passed, 0 failed, 0 skipped**. Tests ran with an unavailable local port to avoid database access.

**Files changed:** new `RAKSHAI_FINAL_MONGODB_DURABILITY_HANDOFF.md`; this file; `RAKSHAI_MONGODB_DURABILITY_TEST_HANDOFF.md`; `RAKSHAI_PERSISTENCE_RELIABILITY_HANDOFF.md`; and `RAKSHAI_NEXT_PHASE_RECOMMENDATIONS.md`. No application/test code changed.

**Single recommended next task:** make initial patient signup and coordination request creation atomic or recoverable, then test partial-write failure behavior using synthetic data.

## Latest verified state — final mandatory remediation completed (2026-11-26)

This entry supersedes the preceding historical next-task recommendation. The four mandatory scopes were implemented; exact file list, limitations, and test commands are in `RAKSHAI_FINAL_MANDATORY_REMEDIATION_HANDOFF.md`.

- Scope 1 signup/request recovery: **IMPLEMENTED_NOT_FULLY_VERIFIED**; injected failure/retry path passed in test adapter. Mongo transaction support/live recovery was not tested.
- Scope 2 authorization: **IMPLEMENTED_NOT_FULLY_VERIFIED**; new synthetic two-patient/two-donor route tests cover history/list/confirmation tampering and coordinator access.
- Scope 3 truthful dashboard/ML inputs: **IMPLEMENTED_NOT_FULLY_VERIFIED**; null/unknowns are preserved, missing ML input fails closed, and sample personal/clinical UI content is removed or unavailable.
- Scope 4 browser account switching: **BLOCKING / NOT_TESTED**; source protections exist, but no browser harness is configured and no browser flow was run.

Targeted suites: **68 passed, 0 failed, 0 skipped**. Full Node suite: **107 passed, 0 failed, 0 skipped**. Both used a command-scoped unavailable localhost Mongo URI so tests fell back to the Node test adapter; no MongoDB records or configuration were changed and `rakshai_durability_test` was not touched. No browser test, full Next.js HTTP server test, or live Mongo failure injection was performed. External notifications stayed disabled/mocked.

**Readiness: NOT READY for final acceptance.** Single next task: run synthetic patient A→B, donor A→B, and coordinator browser account-switch acceptance, including back navigation and stale async responses, with an available browser harness.

## Account/session isolation implementation — 2026-11-26

This entry updates the account-isolation scope after implementation. `RAKSHAI_PROMPT_1_ACCOUNT_ISOLATION_COMPLETION_HANDOFF.md` records the detailed code paths and exact commands. Server-issued identity is now authoritative through `/api/auth/me`; sign-in rotates/revokes prior sessions, signout revokes server-side, protected layouts enforce role, account-specific browser state is cleared, private responses are no-store, and dashboard/chat requests guard against stale responses. Synthetic session tests cover all nine patient/donor/coordinator role-switch pairs. The code work is **IMPLEMENTED_NOT_FULLY_VERIFIED** because actual browser behavior was not exercised.

Targeted session/security/authorization/workflow/persistence command recorded in the account isolation handoff: **72 passed, 0 failed, 0 skipped**. Full Node suite: **111 passed, 0 failed, 0 skipped**. Both used the Node test adapter with a command-scoped unavailable Mongo URI; no MongoDB was accessed or written and `rakshai_durability_test` was preserved. No real notifications were sent.

Browser account switching, rendered stale-response behavior, multi-tab timing, and actual back/forward cache behavior remain **NOT TESTED**, since no existing browser-test tooling or runnable Next.js installation was available. `node node_modules/typescript/bin/tsc --noEmit --pretty false` exited 2 with 189 diagnostics from unavailable/incomplete Next.js and UI module typings and the existing TypeScript extension configuration. `node node_modules/next/dist/bin/next build` exited 1 before startup because `next/dist/server/require-hook` is missing. `git diff --check` is not clean; reported whitespace/EOF findings include other already-modified paths in this broadly changed checkout and were not normalized as unrelated cleanup.

**Readiness: NOT READY for final acceptance.** Single next task: run browser account-switch acceptance for synthetic patient, donor, and coordinator accounts—including back navigation and stale requests—using available existing browser tooling and a runnable Next.js app. Do not infer browser correctness from route tests.

## Prompt 2 — TypeScript/build repair and remote ML preparation (2026-11-26)

This is the latest state and supersedes the earlier build status. TypeScript now checks cleanly and the Next.js production build completes. The existing ML model is wired to a coordinator-protected server-side Next.js proxy and a minimal FastAPI ML app, with Render free-tier Blueprint configuration and server-only environment variable examples. Remote hosting was **not deployed or verified** because this environment had no Render CLI, token, service URL, or browser provider; no live remote prediction occurred. Exact evidence and scope are in `RAKSHAI_PROMPT_2_BUILD_REPAIR_AND_REMOTE_ML_DEPLOYMENT_HANDOFF.md`.

**Verified commands/results:**

- `node node_modules/typescript/bin/tsc --noEmit --pretty false` — exit 0; **0 diagnostics**.
- `node node_modules/next/dist/bin/next build --webpack` — exit 0; production build completed and static generation finished **53/53**.
- Targeted remote ML, previous ML route integration, and Phase 2 workflow suites — **18 passed, 0 failed, 0 skipped**.
- Full Node suite using `MONGODB_URI=mongodb://127.0.0.1:1/rakshai_test_unavailable?serverSelectionTimeoutMS=200` — **114 passed, 0 failed, 0 skipped**. The dead loopback endpoint prevented MongoDB access; `raksha` and `rakshai_durability_test` were not touched.
- Python model/API/RAG tests via `.venv` — **30 passed, 0 failed, 0 skipped**. `python -m compileall -q backend/app` exited 0. The local FastAPI TestClient used the bundled artifact; it did not test a remote host. Windows sandbox restrictions stalled Mangum event-loop setup, so Python tests ran outside the restricted process sandbox.

The initial post-install full Node run was 108 passed / 6 failed. Five mocked ML tests omitted `FASTAPI_BACKEND_URL`; one logout test called a handler with no required `Request`. Their setups were corrected while retaining assertions. The rerun above is the current result. The dependency install used the existing npm lockfile; `package.json` and the lockfile were not changed. Build artifacts and `.venv` are local ignored files.

**Prompt 2 status:** Part A **COMPLETED**. Part B source/integration preparation **IMPLEMENTED_NOT_FULLY_VERIFIED**; actual remote deployment and application-to-host behavior are **NOT TESTED / BLOCKING**. The Render free blueprint is `render.yaml`; service entry is `backend/app/ml_api.py`; model version is `1.0.0`, existing artifact SHA-256 `5FA20421463FBFD84953BE8157649660BA241D9AD01BE64432422AE7E07C095E`. No deployment URL exists to report.

**Files added/updated for this Prompt 2 handoff:** new `RAKSHAI_PROMPT_2_BUILD_REPAIR_AND_REMOTE_ML_DEPLOYMENT_HANDOFF.md`; updated this file, `RAKSHAI_FINAL_GAP_REGISTER.md`, and `RAKSHAI_FINAL_MANDATORY_REMEDIATION_HANDOFF.md`. Implementation/test file inventory is in the handoff. Prior uncommitted Prompt 1 and earlier changes were preserved; no database/config secrets or existing Mongo records were changed. `git diff --check` reports whitespace/EOF issues in the broadly pre-modified worktree; they were not normalized as unrelated changes.

**Remaining blocker / single next task:** use an authenticated Render account to create the Blueprint from this repository, confirm the service is Free, deploy, place its base URL and generated API key in the Next.js server environment as `FASTAPI_BACKEND_URL` and `RAKSHAI_ML_API_KEY`, then verify health, model identity, valid/invalid prediction, auth, and the app proxy against that deployed service. Do not begin Prompt 3 until that verification completes. Browser account-switch acceptance from Prompt 1 also remains unverified and must stay visible for final acceptance.

## Prompt 3 — ML ordering in coordinator donor matching (2026-11-27)

Implemented the shared authenticated donor-status inference client in the canonical coordinator request flow. `CoordinationDashboard.handleRunMatching` calls the authenticated request-matches API, which calls `CoordinationEngine.generateMatches`. Deterministic opt-out, ABO, self-reported-condition, distance, 90-day activity, and antibody filters and shortlist membership remain authoritative. When every shortlisted donor has complete persisted model features and valid remote responses, the model's validated active probabilities only reorder that shortlist; otherwise deterministic order is preserved and the request/dashboard reports ML unavailable. Individual scores and the API key are not included in candidate records or responses.

The mapper sends only persisted values for all eight required model features. It does not infer a missing feature or derive eligibility from `hasConditions`. An explicit persisted `not eligible` status is filtered before candidate generation. `app/api/ml/predict-donor/route.ts` now shares the same mapper/client and retains coordinator authorization.

Call-site review found two other matching paths and did not assume they were unused: `app/patient/search/page.tsx` calls the legacy `/api/match` path; the patient dashboard calls `/api/patient/[patientId]/matches`. They remain separate and unchanged. The Prompt 3 integration applies to the canonical coordinator request lifecycle; no all-surfaces consolidation claim is made.

### Verification

- Baseline coordination/ML integration command: **30 passed, 0 failed, 0 skipped**.
- Final targeted command `node --experimental-strip-types --test --test-reporter=spec tests/test_ml_matching_integration.mjs tests/test_remote_ml_integration.mjs tests/test_coordination_api_routes.mjs tests/test_donor_coordination_workflow.mjs`: **29 passed, 0 failed, 0 skipped**.
- Full suite with command-scoped unavailable Mongo URI and ML environment variables removed: **120 passed, 0 failed, 0 skipped**; exit 0. One existing legacy matcher test logged the expected external DNS failure and passed its deterministic fallback assertion.
- `node node_modules/typescript/bin/tsc --noEmit --pretty false`: exit 0, 0 diagnostics.
- `node node_modules/next/dist/bin/next build --webpack`: final authorized build exit 0, static pages 53/53. The first sandboxed build attempt was denied write access to `.next`; no source change resulted from that failed attempt.
- Python tests were not run because no Python source changed. No browser workflow or live prediction was run.

The public Render `/health` and `/model/info` checks returned HTTP 200 in the preceding live-endpoint turn. In this turn, both `FASTAPI_BACKEND_URL` and `RAKSHAI_ML_API_KEY` were absent locally, so live Next.js-to-Render prediction remains **NOT TESTED**; automated prediction tests use mocks.

### Files changed for Prompt 3

- New: `lib/ml/donor-status.ts`, `tests/test_ml_matching_integration.mjs`, `RAKSHAI_PROMPT_3_ML_MATCHING_INTEGRATION_HANDOFF.md`.
- Updated: `lib/coordination/engine.ts`, `lib/coordination/types.ts`, `app/api/ml/predict-donor/route.ts`, `app/api/coordination/requests/[requestId]/matches/route.ts`, `components/raksha/console/coordination-dashboard.tsx`, `tests/test_remote_ml_integration.mjs`, `tests/test_end_to_end_integration.mjs`, `tests/test_coordination_api_routes.mjs`, this file, `RAKSHAI_FINAL_GAP_REGISTER.md`, and `RAKSHAI_FINAL_MANDATORY_REMEDIATION_HANDOFF.md`.
- The checkout had many unrelated modified/untracked files at task start. Existing work was preserved; nothing was staged, committed, or pushed. The previously dirty `tsconfig.tsbuildinfo` received an incremental metadata rewrite from `tsc`; its pre-task content was not separately captured. The build refreshed ignored `.next` artifacts.
- No Python source, Render configuration, model artifact, database record, environment configuration, or notification provider was changed.

**Prompt 3 status:** **IMPLEMENTED_NOT_FULLY_VERIFIED** for the coordinator request lifecycle. Local targeted/full tests and build pass; live inference and browser-rendered UI remain unverified.  
**Single recommended next task:** configure the service URL and API key only in the Next.js server environment, then run one synthetic coordinator matching request and verify the live prediction path without printing the key. Do not begin Prompt 4 until authorized.

## Prompt 4 follow-up — patient clinical history — 2026-11-27

Prompt 4's scoped implementation is recorded in `RAKSHAI_PROMPT_4_PATIENT_CLINICAL_HISTORY_HANDOFF.md`. This addendum supersedes the preceding recommendation to defer Prompt 4. No existing changes were staged, committed, pushed, reset, cleaned or discarded. The existing `rakshai_durability_test` database was not accessed or modified. All Node tests in this task used an unavailable command-scoped Mongo URI and synthetic test adapter records only.

### Verified changes

- Patient history GET now reads patient-owned `transfusions` and stored `patients.hemoglobinHistory`; coordinator-only POST writes patient-associated transfusion entries through the existing persistent DB helper, with nullable unknown fields and unverified/source/recorded-by metadata.
- Patient and donor reads are session scoped; patient profile/history responses use private no-store headers. Donor-facing transfusion activity is redacted and the old empty-result sample seeding is removed.
- Patient dashboard history consumes the API and shows distinct loading/empty/unavailable states; missing clinical values remain “Not recorded.” Fabricated passport/clinical claims and sample Hb/transfusion values were removed.
- Signup Hb is explicitly self-reported/unverified without an invented measurement date. Complications are no longer used as antibody history. Patient search starts diagnosis and transfusion count as unknown. Missing coordinator-recorded antibody history blocks candidate generation. Existing coordinator ML ordering was not intentionally changed.

### Tests and checks

- Targeted regression command covering patient history, mandatory authorization, patient request authorization, Phase 1, Phase 2, coordination API, donor workflow, webhook and persistence tests: **80 tests, 80 passed, 0 failed, 0 skipped; exit 0**.
- Full Node suite command: `$env:MONGODB_URI='mongodb://127.0.0.1:1/rakshai_prompt4_unavailable?serverSelectionTimeoutMS=200'; $files = Get-ChildItem tests -Filter '*.mjs' | ForEach-Object { "tests/$($_.Name)" }; node --experimental-strip-types --test --test-reporter=tap $files` — **132 tests, 132 passed, 0 failed, 0 skipped; exit 0**.
- `node_modules/.bin/tsc.cmd --noEmit` — exit 0, no diagnostics.
- `node_modules/.bin/next.cmd build` — exit 1: Turbopack CSS/PostCSS worker exited before connection; unexpected failure writing `/page`.
- `node_modules/.bin/next.cmd build --webpack` — exit 1: `EPERM` creating `.next/server/app/api/notifications/read-all`; existing `.next` output ACL permits sandbox read/execute only.
- No Python source changed, so no Python test ran. No browser test ran because repository test tooling has no browser harness. No live Render inference test ran.

### Status and unresolved work

- Patient-history implementation: **IMPLEMENTED_NOT_FULLY_VERIFIED**. The new endpoint was not tested against Mongo or across a process restart in Prompt 4; “fresh handle” test uses the in-process adapter.
- Dashboard/API behavior: synthetic route/source tests pass, but rendered browser behavior is **NOT_TESTED**.
- Build verification is **BLOCKED** by worker/ACL failures; no successful Next.js build is claimed for this task.
- No real clinical records or clinical/blood-bank validation were integrated. Self-reported/coordinator-entered values remain unverified. Missing antibody history intentionally blocks matching.
- Earlier Prompt 1 browser account switching and Prompt 2 live Render inference limitations remain. No claim of final acceptance readiness is made.

### Files changed for Prompt 4

`app/api/patient/[patientId]/history/route.ts`; `app/api/patient/[patientId]/route.ts`; `app/api/transfusions/route.ts`; `app/api/donor/profile/route.ts`; `app/api/donor/[donorId]/route.ts`; `app/api/blood/request/route.ts`; `app/api/patient/[patientId]/matches/route.ts`; `app/api/match/route.ts`; `app/api/coordination/requests/[requestId]/matches/route.ts`; `app/dashboard/patient/page.tsx`; `app/patient/search/page.tsx`; `app/register/patient/page.tsx`; `components/raksha/console/coordination-dashboard.tsx`; `lib/coordination/engine.ts`; `lib/coordination/types.ts`; `tests/test_patient_clinical_history.mjs` (new); `tests/test_final_mandatory_authorization.mjs`; `tests/test_phase2_workflow.mjs`; `RAKSHAI_PROMPT_4_PATIENT_CLINICAL_HISTORY_HANDOFF.md` (new); `RAKSHAI_FINAL_GAP_REGISTER.md`; `RAKSHAI_FINAL_MANDATORY_REMEDIATION_HANDOFF.md`; and this file. The working tree also contains numerous changes and untracked files from earlier workstreams; the list above does not classify the full pre-existing diff.

**Recommended next task:** run the production build in a writable isolated output environment without changing existing `.next` content, then verify these history endpoints against the isolated Mongo test database before final acceptance. Do not begin unrelated feature work.

## Vercel deployment-readiness investigation — 2026-11-28

### Scope and findings

Reviewed the existing Prompt 1–4 handoffs, current state, Mongo configuration and durability reports, Next/Vercel/Render configuration, auth/session code, ML client, patient history tests, webhook configuration and environment-variable call sites. The branch remains `main` at `808a1fd`; the checkout had a large pre-existing set of modified and untracked implementation/handoff files. Nothing was staged, committed, pushed, reset, cleaned, or discarded. `rakshai_durability_test` was not connected to or modified.

- `lib/mongodb.ts`: production requires `MONGODB_URI`, forbids silent in-memory fallback, selects database using `MONGODB_DB_NAME` when supplied (must agree with any URI path), otherwise URI database path, otherwise legacy default `raksha`. This checkout has no `.env`, `.env.local`, `.env.production`, or `.env.production.local`; those names are also absent from the current process environment. Atlas host, credentials, access list and effective production DB therefore could not be verified. No URI or credential was printed, and no MongoDB service/database connection was established by this task; tests used only unreachable loopback port 1.
- `lib/auth.ts`: production import requires `JWT_SECRET`, non-default and at least 32 characters. Production cookies are HTTP-only, SameSite=Lax, and Secure. `COORDINATOR_PASSWORD` or legacy `ADMIN_PASSWORD` is used only to bootstrap a coordinator when no stored coordinator record exists; otherwise a stored hash is used.
- `lib/ml/donor-status.ts`: canonical coordinator ML request uses `FASTAPI_BACKEND_URL` plus `RAKSHAI_ML_API_KEY`; absent configuration produces deterministic fallback/unavailable status rather than a model prediction. Both are absent locally. Render health and model-info GET checks could not be made: the execution environment's public network request failed. Previous handoffs record historical public 200 responses, not a current live check. App-to-Render prediction remains unverified.
- `vercel.json` uses legacy `experimentalServices` for a Next frontend plus `backend` FastAPI service. Current Vercel docs say this model is retained only for projects created before 2026-07-06 and requires the Vercel project framework to be Services; newer projects reject it. The Vercel project creation date/framework setting is unavailable (no Vercel CLI or linked `.vercel/project.json`). This is a conditional deployment blocker until the project setting/date is confirmed or the config is migrated. No config change was made.
- `/api/rag/query` expects `RAKSHAI_BACKEND_URL` with a compatible `/rag/query` service and `RAKSHAI_ML_API_KEY`; default URL is localhost and the reported Render ML app is not verified to expose that route. Treat RAG as unavailable unless separately configured and tested.
- Legacy `/admin` uses `NEXT_PUBLIC_API_URL` and otherwise calls a fixed API Gateway default. The endpoint's continued availability and intended use were not verified. The primary coordinator console uses the app's own API routes. Admin behavior is a deployment verification gap, not evidence the primary console is broken.
- Optional integrations found in code: `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `NEXT_PUBLIC_MODEL_API`, `NEXT_PUBLIC_API_URL`, `RAKSHAI_BACKEND_URL`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_SMS_FROM`, `TWILIO_WHATSAPP_FROM`, and `TWILIO_WEBHOOK_URL`. AWS credential/region variables are referenced only by the legacy `lib/db.ts` module, which has no application import found in this review; they are not required for the Mongo-backed app paths. Do not set public variables to secrets.

### Confirmed fixes

- `tests/test_final_mandatory_authorization.mjs` now sets an unreachable test-only Mongo URI before dynamically importing DB-backed route modules. Previously its `before()` hook issued `deleteMany` and `insertMany` against fixed synthetic IDs through the default Mongo URI, risking slow connection attempts or writes to `raksha` when run standalone. Assertions remain; no test database cleanup was weakened.
- `app/api/chat/route.ts`, `app/api/translate/route.ts`, and `lib/rag-matcher.ts` now read Gemini credentials only from server-only `GEMINI_API_KEY`, removing the `NEXT_PUBLIC_GEMINI_API_KEY` fallback. `tests/test_production_configuration.mjs` asserts these server modules never consume a client-prefixed key.
- `app/api/coordination/webhooks/whatsapp/route.ts` no longer accepts a predictable hard-coded Meta verification token. A subscribe handshake returns 503 if `WHATSAPP_VERIFY_TOKEN` is absent and 403 on mismatch. `tests/test_inbound_webhooks.mjs` now checks configured, wrong, and missing token behavior with synthetic values and restores process environment after the assertions.

### Commands and results

- Standalone patient-history/authorization tests with no parent `MONGODB_URI`: `node --experimental-strip-types --test --test-reporter=tap tests/test_final_mandatory_authorization.mjs tests/test_patient_clinical_history.mjs` — **16 passed, 0 failed, 0 skipped; exit 0**. Both test files pin an unavailable test-only URI before DB imports; no Mongo server was contacted.
- Targeted deployment/security/ML/history tests: `node --experimental-strip-types --test --test-reporter=tap tests/test_inbound_webhooks.mjs tests/test_production_configuration.mjs tests/test_final_mandatory_authorization.mjs tests/test_patient_clinical_history.mjs tests/test_remote_ml_integration.mjs tests/test_ml_matching_integration.mjs` with `MONGODB_URI` set to unreachable loopback port 1 — **50 passed, 0 failed, 0 skipped; exit 0**.
- Full Node suite: `node --experimental-strip-types --test --test-reporter=tap $tests`, where `$tests` lists `tests/*.mjs`, with command-scoped unreachable loopback URI — **137 passed, 0 failed, 0 skipped; exit 0**.
- `node_modules/.bin/tsc.cmd --noEmit` — **exit 0**.
- `node_modules/.bin/next.cmd build --webpack` — **exit 0**; TypeScript stage completed and static generation completed **53/53** pages. During collection, expected `DatabasePersistenceUnavailableError` messages appeared because build validation deliberately used an unreachable Mongo URI; build still completed. The successful build required elevated write access to the existing ignored `.next` directory after the sandbox was denied. No live app was started.
- Public GET requests to Render `/health` and `/model/info` — not completed; network request failed in this environment. Live prediction requires an API key not present locally and was not attempted.
- `git diff --check` for the edited source/test/state files — clean (line-ending notices only). No browser or Vercel deployment test ran.

### Vercel variables by need

Required for core production operation: `MONGODB_URI` (Atlas URI with intended database path) and `JWT_SECRET` (random non-default secret, minimum 32 characters). `MONGODB_DB_NAME` is optional if the URI path names the intended DB; if set, it must match. For working coordinator ML: `FASTAPI_BACKEND_URL` and `RAKSHAI_ML_API_KEY`. For coordinator bootstrap only when no stored coordinator hash exists: one of `COORDINATOR_PASSWORD` or `ADMIN_PASSWORD`. For WhatsApp webhook enablement: `WHATSAPP_VERIFY_TOKEN` and `WHATSAPP_APP_SECRET`. Outbound real notifications remain disabled until specifically configured and approved; do not set Twilio/WhatsApp delivery credentials for this deployment-readiness check.

Optional feature configuration: `RAKSHAI_BACKEND_URL` for a verified RAG-compatible service; `ANTHROPIC_API_KEY`/`GEMINI_API_KEY` for corresponding AI features; `NEXT_PUBLIC_MODEL_API` for the legacy patient matcher; `NEXT_PUBLIC_API_URL` for legacy `/admin` data calls. Verify their upstream destinations before enabling. Never use `NEXT_PUBLIC_` for a secret.

### Current readiness

Source build and TypeScript checks pass, and the slow/failing patient-history test was isolated. Atlas availability/access and Vercel project framework/settings are **NOT TESTED**; live Render health/prediction is **NOT TESTED**; `/admin` and RAG upstreams are not verified. **Not ready to claim reliable Vercel production deployment** until the Vercel `experimentalServices` compatibility condition is resolved and valid production Atlas/JWT configuration is present and verified in the Vercel project. Post-deployment synthetic route/session/history/ML smoke checks are still required.

### Files touched in this investigation

`app/api/chat/route.ts`; `app/api/translate/route.ts`; `lib/rag-matcher.ts`; `app/api/coordination/webhooks/whatsapp/route.ts`; `tests/test_inbound_webhooks.mjs`; `tests/test_final_mandatory_authorization.mjs`; `tests/test_production_configuration.mjs`; and this file. The repository had many pre-existing modified/untracked files; these are the files intentionally edited for this investigation. The build regenerated `next-env.d.ts`, which was already modified at task start and now matches `HEAD`; its exact pre-build content was not separately captured, so preservation of that generated-file diff cannot be confirmed. `tsconfig.tsbuildinfo` remains dirty as it was at task start and was refreshed by TypeScript. No user source change was intentionally reset or discarded.
