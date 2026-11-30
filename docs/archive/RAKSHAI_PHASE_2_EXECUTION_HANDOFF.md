# RakshAI Phase 2 Execution Review Handoff

**Review date:** 2026-11-26 (Asia/Calcutta)  
**Scope:** Review Phase 2 implementation and available local evidence only. No application code was changed.  
**Evidence boundary:** Current checkout, source inspection, and commands recorded below. Historical claims in prior handoffs were not treated as execution proof.

## Objective and scope

Review FLOW-01, FLOW-02, CLIN-01, FLOW-03, DATA-01; Phase 1 security regressions; persistence; and end-to-end donor, patient, emergency, and coordinator flows. The current branch is `main`, tracking `origin/main`. At inspection time `git status --short --branch` showed `## main...origin/main`, modified application files under auth, blood request, donor, matching, coordination, MongoDB and dashboard paths, and numerous untracked handoff/test/setup files. Recent commits were `808a1fd`, `2f83d13`, `60a1517`, `4753f43`, and `bca5832`. The Phase 2 changes reviewed are uncommitted in this checkout; authorship and execution history cannot be established from Git history.

The repository includes `RAKSHAI_PHASE_2_WORKFLOW_HANDOFF.md` and Phase 1/2 test files. No Phase 2 execution log or test report artifact was identified beyond claims embedded in that workflow handoff. The requested execution-review handoff did not exist before this review.

## Findings by issue

### FLOW-01 — patient request creation and coordinator visibility

**Status: PARTIALLY WORKING.** `POST /api/blood/request` normalizes/validates the blood group and builds a `BloodRequestInput`, persists a patient document, and calls `CoordinationEngine.createRequest` (`app/api/blood/request/route.ts`, especially lines 36–45, 81–106, 165–220). The engine creates a `BloodRequestRecord`; `CoordinationStore.saveRequest` keeps it in memory and attempts an upsert into `blood_requests` (`lib/coordination/engine.ts:140–208`, `lib/coordination/store.ts:88–108`). Coordinator APIs consume the same store; `tests/test_phase2_workflow.mjs` scenario 5–8 and `tests/test_coordination_api_routes.mjs` exercise creation, matching, and review.

**Blocking gap:** the blood request route contains no `authorizeRequest`/`verifyAuth` call and derives `patientId`, name, and contact data from request JSON. The API test verifies engine flow, not a genuine authenticated patient identity/ownership binding. Its `GET` companion also filters by a supplied `patientId` (route lines 243 onward); access control needs review before considering the path secure. The shared schema is a TypeScript interface in `lib/coordination/types.ts`, with runtime validation inside the engine, rather than a shared Zod schema.

**Persistence qualification:** actual durable MongoDB writes were not runtime-verified. The store catches Mongo failures and continues with process memory.

### FLOW-02 — authenticated donor profile, identity, and empty history

**Status: PARTIALLY WORKING.** `GET /api/donor/profile` authorizes donor/coordinator roles, maps the verified session user ID to a donor query, removes `_id`, `password`, and `passwordHash`, and retrieves transfusions (`app/api/donor/profile/route.ts:4–84`). `GET/PUT /api/donor/[donorId]` enforce donor ownership at lines 18 and 90. The donor dashboard fetches `/api/donor/profile` and initializes an honest generic zero-donation fallback (`app/dashboard/donor/page.tsx:11, 906–954`); the former static donor identity fallback is no longer present there. Scenario 1–4 of `tests/test_phase2_workflow.mjs` passed, including empty transfusions and credential filtering.

**Remaining issues:** other dashboard content still contains fixed sample events and patient/impact values (for example donor dashboard lines 19, 619–656 and 686 onward). Some zero-value and empty-profile presentation is truthful, but this does not establish the full dashboard as grounded. The profile route suppresses a transfusion query error into an empty array, which can present unavailable history as genuinely empty. No browser/runtime account-switch test was run.

### CLIN-01 — preserve High alloimmunization risk

**Status: WORKING for the reviewed rule; clinical validation NOT TESTED.** In `app/api/match/route.ts:212–235, 352–401`, risk is forwarded without the former score-based `High` to `Moderate` override, with a clinical disclaimer. The local Phase 2 scenario 9 passed and asserted a Kell conflict remained `High`. The remote Render model host failed DNS (`ENOTFOUND raksha-model-api.onrender.com`) during that run, so its response path was not verified; local fallback path was exercised. This is not blood-bank validation or evidence of clinical suitability.

### FLOW-03 — Emergency SOS

**Status: PARTIALLY WORKING.** The patient UI invokes the emergency endpoint (`app/dashboard/patient/page.tsx:142–177`). `POST /api/request-donor` normalizes request input, suppresses duplicate CRITICAL requests, calls `CoordinationEngine.createRequest` at CRITICAL urgency, saves an escalation marker, attempts matching, and returns explicit mock provider status when Twilio credentials are absent (`app/api/request-donor/route.ts:15–179`). `tests/test_phase2_workflow.mjs` scenario 10–12 passed for CRITICAL status, visibility, duplicate suppression, and mock reporting.

**Blocking gap:** source review found no authenticated caller verification in this route; patient identity is accepted from its JSON body / inferred registry match. Coordinator visibility and a passing route test therefore do not establish ownership-safe emergency submission. The test uses synthetic data only. The mock provider does not send messages. No production notification behavior was attempted.

### DATA-01 — logout and account switching

**Status: PARTIALLY WORKING.** `POST /api/auth/signout` and `DELETE /api/auth/session` return an expired HTTP-only `raksha_token` cookie (`app/api/auth/signout/route.ts`, `app/api/auth/session/route.ts`). The shared navbar calls signout and clears `raksha_user`, `raksha_token`, session storage, then redirects (`components/raksha/navbar.tsx:74–84`). Phase 2 scenarios 13–15 passed response-header checks for three role labels.

**Blocking gap:** the donor dashboard has its own logout action (`app/dashboard/donor/page.tsx:146`) and the patient dashboard has another (`app/dashboard/patient/page.tsx:1022`); they were not shown to call the signout endpoint or expire the HTTP-only cookie. Patient-specific localStorage profile keys (lines 781–789) are not cleared by the shared navbar handler, and are used as dashboard fallbacks. Tests verify endpoint headers, not a browser account-switch lifecycle or all logout entry points.

## Phase 1 security regression results

**Status: PARTIALLY VERIFIED; targeted suite passes.** `tests/test_phase1_security.mjs` executed in this review: 6 tests passed, 0 failed. It covers scrypt password verification/backdoor rejection, signin password verification including coordinators, patient registry row isolation, and donor plaintext password absence. Current source still includes password hashing/verification in `lib/auth.ts:184–245`, role checks in `app/api/patients/route.ts:5–46`, and strips credential fields in donor profile responses. Broader regressions are not clean: the complete Node suite had 19 failures described below. This is a targeted regression result, not a full security audit. Historical external records containing plaintext credentials and production secrets were not inspected.

## Persistence and integration findings

- `lib/mongodb.ts:120–172` uses `MONGODB_URI` or defaults to `mongodb://localhost:27017/raksha`. On a failed connection it enables an in-process in-memory database outside production; in production it throws unless `ALLOW_IN_MEMORY_DB=true`. Runtime connection to MongoDB was not verified. No evidence establishes a durable external database in this session.
- `lib/coordination/store.ts:14–20, 88–108, 112–158` keeps request records and audit state in process memory and attempts Mongo upserts. Failures are swallowed; a memory-only save can still return success. Restart durability is therefore not guaranteed when Mongo is unavailable or when only the in-memory fallback is active.
- The coordination store reads/writes `data/donor_opt_outs.json` and `data/webhook_dedup.json` (`store.ts:22–82`); these are local filesystem stores, not a substitute for durable shared production persistence. The working tree includes `backend/guidelines/ingestion_manifest.json`, but that is not evidence of request persistence.
- `POST /api/request-donor` reports `provider: mock` / `status: mocked` when Twilio credentials are unset. No live SMS/WhatsApp/email/push was sent. AWS and production integrations were not runtime-verified.
- The remote model endpoint was unreachable in the targeted test; its local heuristic fallback ran. No real donor/patient records were used in these tests.

## End-to-end assessment

| Workflow | Result |
|---|---|
| Donor registration → login → authenticated profile → empty transfusions | **PARTIALLY WORKING**; targeted synthetic test passed; durable MongoDB and browser switch not verified; some dashboard sample content remains. |
| Patient request → engine record → coordinator listing → match/review | **PARTIALLY WORKING**; route/engine tests pass, but request route does not bind caller to authenticated patient; durable persistence unverified. |
| Clinical risk preservation | **WORKING for tested local risk mapping**; remote model unavailable and clinical validation not performed. |
| Patient SOS → CRITICAL engine request → coordinator visibility | **PARTIALLY WORKING**; targeted synthetic test passed; route authentication/ownership is not established; notifications are mocked. |
| Logout → HTTP-only cookie expiry → clean account switch | **PARTIALLY WORKING**; endpoint and navbar behavior exist; dashboard-specific logout paths and cached patient data are not consistently cleared or covered. |

## Commands and exact results

1. `node --experimental-strip-types --test tests/test_phase2_workflow.mjs tests/test_phase1_security.mjs` — **14 tests, 14 passed, 0 failed, 0 skipped**. The Phase 2 file reports 8 top-level tests containing its 18 named scenarios; Phase 1 reports 6. The remote model lookup emitted `ENOTFOUND raksha-model-api.onrender.com`, then local heuristic/rule-based fallback ran.
2. `node --experimental-strip-types --test tests/*.mjs` — **84 tests, 65 passed, 19 failed, 0 skipped**. Failures: 10 in `test_donor_coordination_workflow.mjs` (matching expected seed donor `DNR-B-001` fails; subsequent approval/outreach/lifecycle cases cannot select it) and 9 in `test_inbound_webhooks.mjs` (setup cannot select expected `DNR-HYD-001`). These are actual failures, not skipped tests.
3. `python -m pytest backend/app/test_predict_endpoint.py backend/app/test_rag_pipeline.py -q` — **interrupted after repeated waits with no output**; process stopped; no pass/fail/skip count is available. It is not reported as passed.
4. `npm --version` — not run successfully: PowerShell blocked the `npm` shim with `AuthorizationManager check failed`. This did not prevent direct Node test execution.

Package scripts provide `dev`, `build`, `start`, and `lint`; there is no `test` script in `package.json`. No build, lint, deployment, provisioning, or external message send was performed.

## Remaining blockers and limitations

1. Bind blood request creation and SOS to the authenticated patient identity and enforce ownership server-side; review their GET/query paths.
2. Make every logout entry point clear the HTTP-only cookie and client caches, including patient-specific cached identity/profile keys; verify account switching end to end.
3. Ensure request writes fail honestly when persistence is unavailable, or verify durable Mongo configuration and restart recovery. Do not treat memory writes as durable.
4. Fix or isolate seed donor candidate expectations; the broad Node suite currently has 19 failures, including downstream workflow/webhook tests.
5. Remove or clearly isolate remaining fabricated dashboard history/sample values and distinguish missing history from failed history retrieval.
6. Verify the ML endpoint in an available environment and obtain qualified blood-bank validation before clinical use. These were not done in this review.

## Files changed by this review

Only `RAKSHAI_PHASE_2_EXECUTION_HANDOFF.md`, `RAKSHAI_MASTER_AUDIT_HANDOFF.md`, `RAKSHAI_NEXT_PHASE_RECOMMENDATIONS.md`, and `CURRENT_STATE.md` are intended to change. No application code or tests were edited.

---

## FOLLOW-UP FIX — PATIENT REQUEST IDENTITY AUTHORIZATION (2026-11-26)

This section records the subsequent Prompt 2 task. It supersedes the authorization-gap findings above for the current checkout; all earlier test totals remain historical and are not rewritten.

**Objective:** close the highest-priority patient identity/ownership gap in blood request and Emergency SOS paths while retaining a real initial patient onboarding route.

**Implementation:**

- `app/api/blood/request/route.ts` now allows unauthenticated first-time signup only with a valid email and password of at least 8 characters, rejects duplicate email/phone records, hashes the password, creates a server-generated patient ID, and returns an HTTP-only authenticated session cookie. Existing patient requests require a valid patient JWT and use its user ID; a mismatched body `patientId` is rejected. Patient clinical/name/location fields for subsequent requests come from the stored record. Coordinator/donor roles cannot post through this patient route.
- `GET /api/blood/request` now requires patient/coordinator authorization; patients are limited to their own requests and get 403 on a cross-patient filter.
- `app/api/request-donor/route.ts` now requires a patient or coordinator session. Patient SOS uses the session user ID and stored patient profile; a mismatched patient ID or blood group is rejected. A coordinator must supply an existing patient ID. Missing/invalid stored blood group or city fails closed.
- The patient registration form now requires email and a password, uses the authenticated API response to set local user state, and no longer treats a network failure as successful local registration. The patient Emergency SOS UI reports server failures instead of displaying success unconditionally.
- `tests/test_patient_request_authorization.mjs` covers signup/hash/session/sign-in, missing password and duplicate-account rejection, authorization roles, cross-account reads, identity spoofing, SOS profile binding, and no side effect on rejected SOS.

**Current status:** FLOW-01 and FLOW-03 authentication/ownership gaps are **RESOLVED IN CODE AND TARGETED TESTS**. End-to-end durability remains **NOT TESTED**; `CoordinationStore` can still acknowledge memory-only writes. Signup email/phone ownership is not independently verified, and this fix does not claim proof of real-world patient identity.

**Verification:**

- Baseline before edits: `node --experimental-strip-types --test tests/test_phase2_workflow.mjs tests/test_coordination_api_routes.mjs` — 11 passed, 0 failed, 0 skipped.
- Targeted after edits: `node --experimental-strip-types --test tests/test_patient_request_authorization.mjs tests/test_phase2_workflow.mjs tests/test_coordination_api_routes.mjs` — 14 passed, 0 failed, 0 skipped. During Phase 2 risk test the configured model endpoint again returned `ENOTFOUND`; local fallback ran.
- Phase 1 regression: `node --experimental-strip-types --test tests/test_phase1_security.mjs` — 6 passed, 0 failed, 0 skipped.
- Broad after edits: `node --experimental-strip-types --test --test-reporter=tap tests/*.mjs` — 87 tests, 68 passed, 19 failed, 0 skipped. The same 10 seed-candidate coordination failures (`DNR-B-001`) and 9 webhook setup failures (`DNR-HYD-001`) remain; these tests were not changed as they are outside this task.

No real notification was sent. No deployment or provisioning was performed.
