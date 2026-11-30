# RakshAI Prompt 3 — ML Matching Integration Handoff

**Date:** 2026-11-27  
**Scope:** Integrate the deployed donor-status classifier into the canonical coordinator request matching lifecycle. No Prompt 4 work was started.

## Status

**IMPLEMENTED_NOT_FULLY_VERIFIED.** The coordinator matching engine now uses the single shared server-side Render predictor to order its existing deterministic shortlist when all required donor features and valid predictions are available. Targeted and full Node tests, TypeScript validation, and the Next.js build passed. Live synthetic inference from the Next.js application was not run because `FASTAPI_BACKEND_URL` and `RAKSHAI_ML_API_KEY` were not configured in this local environment.

## Workflow selection and inspected paths

The canonical blood-request lifecycle is:

`components/raksha/console/coordination-dashboard.tsx` (`handleRunMatching`) → `POST /api/coordination/requests/[requestId]/matches` → `CoordinationEngine.generateMatches` → persisted `blood_requests.candidates` → coordinator review and approval.

That is the matching flow where this task adds engagement ordering. The existing `app/api/ml/predict-donor/route.ts` was a separate coordinator activity endpoint; it now shares the same server-side feature mapper and Render client.

Call-site inspection also found two other paths, which were not assumed unused:

- `app/patient/search/page.tsx` calls `/api/match`, whose implementation has a legacy `/match` integration and deterministic fallback.
- `app/dashboard/patient/page.tsx` calls `/api/patient/[patientId]/matches`, which builds a separate deterministic patient-dashboard candidate view.

Those alternate candidate-generation paths were not redirected or rewritten in this task. The code change is specifically for the coordinator request lifecycle identified by the final gap register’s ML-01 finding. Therefore this handoff does not claim that all three UI paths have been consolidated.

## Implementation

- Added `lib/ml/donor-status.ts` as the shared server-side mapper and client for `POST /predict/donor-status`. It reads only `FASTAPI_BACKEND_URL` and `RAKSHAI_ML_API_KEY` from the server process, sends the key only in `X-API-Key`, applies a 65-second timeout, does not log headers, and returns sanitized failure categories.
- The mapper uses only persisted fields: direct `cycle_of_donations`; `frequency_in_days`/`frequencyInDays`; a persisted registration date to calculate `registration_days`; explicit `role`; persisted blood group; explicit male/female gender; `donorType`/`donor_type`; and explicit `eligibilityStatus`/`eligibility_status`. It does not infer eligibility from `hasConditions`, donation count, account role, or other fields. Missing, invalid, future-dated, or non-eligible model input produces no model request.
- `app/api/ml/predict-donor/route.ts` continues to require coordinator authorization and a persisted donor ID. It now uses the same feature mapper and inference client as matching. Caller-supplied feature values are ignored.
- `CoordinationEngine.generateMatches` first applies its existing opt-out, ABO, self-reported condition, distance, 90-day activity, and antibody rules; an explicit persisted `not eligible` value is also excluded. It deterministically selects the same `maxCandidates` shortlist before asking ML to reorder it. Only that shortlist is sent, with a maximum of four concurrent calls.
- The shortlist is reordered by validated active probability only when every shortlist record has complete features and every remote response is valid. Ties use the existing deterministic score and donor ID. ML does not add/remove candidates or alter compatibility, eligibility, antibody risk, or coordinator approval. Individual probabilities are not persisted or returned with donor records; the request records only whether ordering was `APPLIED` or `UNAVAILABLE` and a non-sensitive reason/model version.
- Invalid schema, inconsistent class/probability values, probabilities outside [0,1], probabilities not summing to approximately one, missing configuration, authentication rejection, timeout, service errors, and network failures all retain deterministic order and report ML unavailable.
- The coordinator matching API message and dashboard status notice explain when retrospective engagement ordering was applied and when deterministic order was retained. The UI disclaimer says ML does not determine clinical eligibility.

## Tests and build evidence

Baseline before edits:

```powershell
node --experimental-strip-types --test --test-reporter=spec tests/test_coordination_api_routes.mjs tests/test_donor_coordination_workflow.mjs tests/test_remote_ml_integration.mjs tests/test_end_to_end_integration.mjs
```

**30 tests passed, 0 failed, 0 skipped.**

Final focused regression command:

```powershell
node --experimental-strip-types --test --test-reporter=spec tests/test_ml_matching_integration.mjs tests/test_remote_ml_integration.mjs tests/test_coordination_api_routes.mjs tests/test_donor_coordination_workflow.mjs
```

**29 tests passed, 0 failed, 0 skipped.** Coverage includes exact feature mapping, no fabricated inputs, active/inactive probability ordering, existing compatibility and eligibility filters, unchanged candidate membership, duplicate prevention, bounded concurrency, API-key forwarding without response/log leakage, missing features/configuration, rejected authentication, malformed/inconsistent responses, timeout, and network failure.

Full Node suite:

```powershell
$env:MONGODB_URI='mongodb://127.0.0.1:1/rakshai_prompt3_test?serverSelectionTimeoutMS=200'
Remove-Item Env:FASTAPI_BACKEND_URL -ErrorAction SilentlyContinue
Remove-Item Env:RAKSHAI_ML_API_KEY -ErrorAction SilentlyContinue
$tests=Get-ChildItem tests -Filter '*.mjs' | ForEach-Object { "tests/$($_.Name)" }
node --experimental-strip-types --test --test-reporter=tap $tests
```

**120 tests passed, 0 failed, 0 skipped; exit 0.** The unavailable loopback Mongo URI and unset ML variables prevented database and live inference access. The existing legacy matcher test reported its expected DNS failure for `raksha-model-api.onrender.com` and passed its local fallback assertion.

TypeScript:

```powershell
node node_modules/typescript/bin/tsc --noEmit --pretty false
```

**Exit 0; 0 diagnostics.**

Production build:

```powershell
node node_modules/next/dist/bin/next build --webpack
```

The first sandboxed attempt exited 1 because Windows denied creating a directory under the existing `.next` output. The authorized rerun with build-output write permission completed with **exit 0**, TypeScript phase passed, and static generation completed **53/53**. `.next` is generated build output. TypeScript also updated the already-modified `tsconfig.tsbuildinfo` incremental metadata; that file was dirty before this task and was not restored or discarded.

No Python source was changed, so Python tests were not run. No browser flow or live prediction request was run. The public Render `/health` and `/model/info` endpoints had returned HTTP 200 in the preceding live endpoint check, but that does not establish Next.js-to-Render prediction success.

## Files changed for Prompt 3

- `lib/ml/donor-status.ts` — new shared feature mapper and server-only inference client.
- `lib/coordination/engine.ts` — ML ordering after deterministic gates and explicit not-eligible exclusion. This file already contained earlier uncommitted edits before Prompt 3; this change was applied without reverting them.
- `lib/coordination/types.ts` — request-level ML ordering status.
- `app/api/ml/predict-donor/route.ts` — reused shared mapper/client while preserving coordinator authentication. This file already had uncommitted Prompt 2 work.
- `app/api/coordination/requests/[requestId]/matches/route.ts` — truthful ordering status in response message.
- `components/raksha/console/coordination-dashboard.tsx` — coordinator-visible status/disclaimer.
- `tests/test_ml_matching_integration.mjs` — new synthetic matching regressions.
- `tests/test_remote_ml_integration.mjs`, `tests/test_end_to_end_integration.mjs`, `tests/test_coordination_api_routes.mjs` — synthetic persisted eligibility fixtures and API status assertions. These test files already had uncommitted work before this task.
- `RAKSHAI_PROMPT_3_ML_MATCHING_INTEGRATION_HANDOFF.md` (new), `CURRENT_STATE.md`, `RAKSHAI_FINAL_GAP_REGISTER.md`, and `RAKSHAI_FINAL_MANDATORY_REMEDIATION_HANDOFF.md` — append-only status updates.

The checkout was already broadly modified/untracked at task start. No reset, clean, stash, staging, commit, push, credential edit, Render change, database access, notification, or real donor/patient data use occurred. No unrelated existing work was intentionally changed. The tracked `tsconfig.tsbuildinfo` was already modified initially and its original pre-task content was not separately saved; TypeScript's incremental mode rewrote its metadata during required validation.

## Remaining limitations and next state

- ML integration is verified with mocked inference, not a live prediction. Both required server environment variables were absent locally. Keep the API key out of chat; configure it only as a server-side secret, then make a synthetic coordinator matching request to verify the live call.
- The patient search and patient-dashboard matching routes remain separate, as noted above. They were inspected and their call sites verified; no claim is made that they use this ML ranking.
- The Render service was left unchanged. No Prompt 4 patient clinical-history work was started.
- **Prompt 3 status: IMPLEMENTED_NOT_FULLY_VERIFIED for the canonical coordinator request lifecycle.** The implementation and local checks passed; live service integration remains unverified. Browser rendering of the status notice also remains untested.
