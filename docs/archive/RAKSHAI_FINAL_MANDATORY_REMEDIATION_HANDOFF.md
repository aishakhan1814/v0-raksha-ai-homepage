# RakshAI — Final Mandatory Remediation Handoff

**Date:** 2026-11-26 (Asia/Calcutta)

## Objective and scope

Implemented the four mandatory scopes in `RAKSHAI_FINAL_GAP_REGISTER.md`: reliable patient signup plus initial request creation, server-side ownership enforcement, truthful donor/patient/ML data, and browser account-switch isolation hardening. Scope 4 source protections were implemented, but browser verification could not be run. No unrelated feature work was started.

## What changed

### Scope 1 — Patient signup and initial request reliability

`app/api/blood/request/route.ts` reserves the synthetic/account patient identity with an explicit pending state and deterministic request identity, then completes signup only after the coordination request is acknowledged. Request creation retries use the same patient/request identifiers. A failure between reservation and request persistence returns an error and leaves a recoverable pending record; it does not return request-created success. The current strategy is idempotent recovery/compensation rather than a MongoDB multi-document transaction. This remediation did not verify transaction support on the local MongoDB deployment.

`tests/test_patient_request_authorization.mjs` injects failure at the patient/request boundary, verifies the failed HTTP response and absent request, then retries and verifies reuse rather than duplicate patient/request records. This ran under the Node test database adapter, not against MongoDB.

### Scope 2 — Ownership and authorization

`app/api/patient/[patientId]/history/route.ts`, `app/api/appointments/route.ts`, and `app/api/appointments/[appointmentId]/confirm/route.ts` authenticate requests, bind patient/donor access to the signed-in identity, reject cross-account identifiers, and preserve coordinator access. The route handlers use standard `Request`/`Response` interfaces so direct route tests can run without a Next.js server. Appointment errors and history errors return generic messages rather than database details.

`tests/test_final_mandatory_authorization.mjs` uses two synthetic patient IDs and two synthetic donor IDs. It tests missing authentication, patient history tampering, donor and patient appointment-list tampering, own-account results, donor cross-account confirmation, owner confirmation, coordinator confirmation, and coordinator listing.

Other ID-taking routes inspected as part of this change include the patient-by-email, patient-match, donor-record, request, and notification routes. Their source authorization remains covered only to the extent of the existing route/security tests; this handoff does not claim exhaustive endpoint coverage.

### Scope 3 — Truthful profile and clinical data

`app/api/donor/register/route.ts` and `app/api/donor/profile/route.ts` preserve unknown donation counts, streaks, clinical data, activity, feedback, and model confidence as null/unavailable. New donor profiles no longer imply zero recorded donations when the count is unknown. `app/api/ml/predict-donor/route.ts` requires persisted features and rejects missing measurements with 422 instead of substituting defaults; it no longer derives donor type from an assumed donation count or sends a fabricated `total_calls` value.

`app/api/match/route.ts` skips donor entries without actual required matching evidence, including null donation count/feedback rather than coercing null to zero. Patient match output does not default missing alloimmunization risk to Low and does not label a candidate as clinically confirmed. Existing high-risk preservation regression remains green.

`app/dashboard/patient/page.tsx` uses persisted transfusion history and distinguishes loading, empty, and unavailable states; it clears account-specific view state before loading. `app/dashboard/donor/page.tsx` removes fabricated hemoglobin-derived school days, simulated impact-letter delivery, fake patient assignment/compatibility, registration-derived badges, fabricated community counts, and local-only event registration. Unknown impact and activity values display as unavailable.

### Scope 4 — Browser account switching

`app/dashboard/patient/page.tsx` and `app/dashboard/donor/page.tsx` request session/profile information with `cache: "no-store"`, clear account-specific state before loading, and refresh/reload on persisted `pageshow`; the donor dashboard also invalidates stale loads with a generation counter. `components/raksha/navbar.tsx` calls the signout endpoint, clears account storage, and uses replacement navigation. These are source-level protections, not browser-verified behavior.

The repository contains no Playwright, Cypress, Puppeteer, or other browser test setup in `package.json`/`tests`. No browser sign-in/account-switch flow was run. No browser package was installed and no browser result is claimed.

## Verification

Commands run from repository root. `MONGODB_URI` was scoped to an unreachable synthetic test URI so Node tests used the test adapter; no MongoDB writes were made and `rakshai_durability_test` was not touched.

Targeted mandatory/security/workflow suites:

```powershell
$env:MONGODB_URI='mongodb://127.0.0.1:1/rakshai_test_unavailable?serverSelectionTimeoutMS=200'
node --experimental-strip-types --test --test-reporter=tap tests/test_final_mandatory_authorization.mjs tests/test_patient_request_authorization.mjs tests/test_phase1_security.mjs tests/test_phase2_workflow.mjs tests/test_coordination_api_routes.mjs tests/test_donor_coordination_workflow.mjs tests/test_inbound_webhooks.mjs tests/test_persistence_reliability.mjs
```

Result: **68 tests, 68 passed, 0 failed, 0 skipped; exit 0.**

Complete Node suite:

```powershell
$env:MONGODB_URI='mongodb://127.0.0.1:1/rakshai_test_unavailable?serverSelectionTimeoutMS=200'
$tests = Get-ChildItem tests -Filter '*.mjs' | ForEach-Object { "tests/$($_.Name)" }
node --experimental-strip-types --test --test-reporter=tap $tests
```

Result: **107 tests, 107 passed, 0 failed, 0 skipped; exit 0.** The test output includes an expected unavailable external model endpoint message from a fallback-path test. This does not establish live model service availability.

The three new API ownership tests and one new missing-ML-features test are in `tests/test_final_mandatory_authorization.mjs`; donor registration/profile unknown-value assertions are in `tests/test_phase2_workflow.mjs`. Patient signup failure/retry coverage remains in `tests/test_patient_request_authorization.mjs`.

`git diff --check` reports whitespace/EOF findings in the already broadly modified checkout, including paths outside this pass; the check is not clean. No build or browser run is reported. Tests exercised route handlers and the Node test persistence adapter, not the Next.js HTTP server or real MongoDB.

## Issues resolved and remaining

- Patient/request partial failure: implemented idempotent pending recovery; regression-injected and passed under the test adapter. **IMPLEMENTED_NOT_FULLY_VERIFIED** against a live Mongo deployment.
- Patient/donor appointment and history ownership: route-level synthetic authorization tests pass. **IMPLEMENTED_NOT_FULLY_VERIFIED** in a live Next.js/browser session.
- Fabricated dashboard/profile/model values: removed or left unavailable; test coverage confirms empty profiles and rejects missing ML input. **IMPLEMENTED_NOT_FULLY_VERIFIED** because the rendered browser experience was not run.
- Account switch/cache isolation: source protections are present. **NOT_TESTED** in a browser and remains a mandatory acceptance blocker.

## Security, persistence, and integration implications

Authentication and ownership checks were not weakened. The regression tests used synthetic identities only. All verification was through the Node test adapter; no writes to MongoDB or external notifications occurred. Existing persistence and restart-recovery findings remain as recorded in the persistence handoffs. Actual multi-document Mongo atomicity is not assumed. Email/phone possession verification, live notification delivery, real clinical validation, and live ML/RAG service behavior remain outside this change and are not claimed as complete.

## Files changed in this pass

- `app/api/blood/request/route.ts`
- `app/api/appointments/route.ts`
- `app/api/appointments/[appointmentId]/confirm/route.ts`
- `app/api/patient/[patientId]/history/route.ts`
- `app/api/patient/[patientId]/matches/route.ts`
- `app/api/donor/register/route.ts`
- `app/api/donor/profile/route.ts`
- `app/api/match/route.ts`
- `app/api/ml/predict-donor/route.ts`
- `app/dashboard/donor/page.tsx`
- `app/dashboard/patient/page.tsx`
- `app/register/patient/page.tsx`
- `components/raksha/navbar.tsx`
- `tests/test_final_mandatory_authorization.mjs` (new)
- `tests/test_phase2_workflow.mjs`
- `tests/test_end_to_end_integration.mjs`
- `tests/test_donor_coordination_workflow.mjs`
- `tests/test_coordination_api_routes.mjs`
- `tests/test_patient_request_authorization.mjs`
- `CURRENT_STATE.md`
- `RAKSHAI_FINAL_GAP_REGISTER.md`
- `RAKSHAI_FINAL_MANDATORY_REMEDIATION_HANDOFF.md`

This list is the intended remediation scope, not a claim that these were the only pre-existing uncommitted files in the checkout.

## Readiness and next action

**NOT READY for final acceptance.** Run a browser account-switch acceptance flow for synthetic patient A→B, donor A→B, and coordinator after the test environment has a runnable browser harness and Next.js server. Include back-navigation, account-owned history/appointments/requests, stale request completion, and signout cache clearing. Do not consider this verified until observed in the browser.

## Account/session isolation follow-up — 2026-11-26

The account/session isolation implementation and its newer verification are recorded in `RAKSHAI_PROMPT_1_ACCOUNT_ISOLATION_COMPLETION_HANDOFF.md`. It supersedes the 107-test count above for the latest checkout state: targeted session/security/authorization/workflow/persistence tests reported **72 passed, 0 failed, 0 skipped**; the full Node suite reported **111 passed, 0 failed, 0 skipped**. Both used the in-memory Node test adapter with an unavailable command-scoped Mongo URI, so persistent revocation and Mongo behavior were not tested in these runs. The `rakshai_durability_test` database was not accessed or changed.

Server-side session revocation, role-gated page layouts, authoritative session identity, account-specific client-state clearing, no-store headers, and stale-request protections are implemented and covered at route/test level. Browser switching was not run because this repository has no existing browser-test harness and the installed Next.js tree cannot start. `tsc` exited 2 with 189 diagnostics; `next build` exited 1 before startup because `next/dist/server/require-hook` is missing. These are not passing checks.

The browser account-switch requirement therefore remains **BLOCKING / NOT_TESTED** for final acceptance. The implementation is **IMPLEMENTED_NOT_FULLY_VERIFIED**; no visual/browser correctness is inferred from Node tests. See the dedicated account-isolation handoff for exact commands, files, and boundaries.

## Prompt 2 follow-up — build and ML status (2026-11-26)

This update preserves the earlier Prompt 1 results above and adds the latest Prompt 2 verification:

- TypeScript: `node node_modules/typescript/bin/tsc --noEmit --pretty false` exited 0 with 0 diagnostics.
- Production build: `node node_modules/next/dist/bin/next build --webpack` exited 0; static generation completed 53/53 pages.
- Full Node suite: **114 passed, 0 failed, 0 skipped** using a command-scoped unavailable Mongo URI. Prompt 1 authentication/session tests were included. A previous 108/6 run was traced to unconfigured dummy ML URL in mocked tests (5) and a signout test omitting the now-required Request argument (1); test setup was corrected without changing assertions.
- Python model/API/RAG suites: **30 passed, 0 failed, 0 skipped**; `compileall` exited 0. Local TestClient exercised the existing bundled model; it does not prove deployment.
- Remote deployment remains **BLOCKING / NOT TESTED**. `render.yaml`, `backend/app/ml_api.py`, and server-only variables are ready, but no Render token/CLI/service URL or deployable browser provider was available. No cloud deployment or remote API request occurred.
- No Mongo database was accessed. `rakshai_durability_test` remains untouched. No real notification or paid resource was used.

See `RAKSHAI_PROMPT_2_BUILD_REPAIR_AND_REMOTE_ML_DEPLOYMENT_HANDOFF.md` for exact file scope, configuration, commands, results, and the required external deployment step. Prompt 3 should wait until the remote service and Next.js-to-service path have been verified.

## Prompt 3 follow-up — coordinator ML ordering — 2026-11-27

The Prompt 3 implementation is recorded in `RAKSHAI_PROMPT_3_ML_MATCHING_INTEGRATION_HANDOFF.md`. It connects the existing server-side donor-status inference client to the canonical coordinator matching lifecycle. ML is applied after deterministic safety gates and only orders the existing shortlist; invalid/missing features or remote failures preserve deterministic ordering and are explicitly reported unavailable. No clinical decision or candidate expansion is delegated to ML.

Verification: targeted tests **29 passed, 0 failed, 0 skipped**; full Node suite **120 passed, 0 failed, 0 skipped**; TypeScript validation **0 diagnostics**; Next.js webpack build exited **0**, generating **53/53** static pages. Exact commands are in the Prompt 3 handoff. Public Render `/health` and `/model/info` had prior HTTP 200 observations, but live app-to-Render prediction was not run because local service URL/key variables were absent. Browser rendering remains untested. Patient-search `/api/match` and patient-dashboard `/api/patient/[patientId]/matches` remain separate paths.

Prompt 3 status: **IMPLEMENTED_NOT_FULLY_VERIFIED** for coordinator matching. This follow-up does not change the earlier account-switch browser acceptance blocker or claim that Prompt 4 is complete.

## Prompt 4 follow-up — 2026-11-27

The separate Prompt 4 patient clinical history implementation is recorded in `RAKSHAI_PROMPT_4_PATIENT_CLINICAL_HISTORY_HANDOFF.md`. It supersedes the earlier stale claims that patient history had no ownership guard or that the dashboard still displayed sample Hb/transfusion/passport data. The latest source and synthetic tests now cover a patient/coordinator-protected database-layer history GET, coordinator-only history POST, patient profile ownership, donor-safe transfusion projection, honest empty/missing/unavailable states, and no fabricated clinical defaults in patient search. Unknown antibody history blocks matching.

Verification for Prompt 4: targeted security/clinical/coordination/persistence group **80/80 passed**; full Node suite **132/132 passed**; `node_modules/.bin/tsc.cmd --noEmit` exit **0**. `next build` with Turbopack failed because its CSS/PostCSS worker exited before connection. `next build --webpack` failed with `EPERM` creating a route output directory under the existing `.next` tree. No browser test ran. Tests used the Node test adapter with an unavailable Mongo URI; Prompt 4 history writes were not exercised against Mongo or across a process restart. Existing Prompt 1–3 work remains in scope and was not intentionally changed; remote Render prediction and account-switch browser behavior remain unverified. No Python source changed.

This is implementation evidence, not completion of all prior final acceptance blockers. Build, live/browser integration and clinical-validation limitations remain. No stage, commit, push, database change, or cleanup of pre-existing work occurred.
