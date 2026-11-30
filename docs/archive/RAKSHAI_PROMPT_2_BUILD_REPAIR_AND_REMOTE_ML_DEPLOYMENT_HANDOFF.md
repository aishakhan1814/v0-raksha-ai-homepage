# Prompt 2 — TypeScript/build repair and remote ML deployment

**Date:** 2026-11-26  
**Scope:** Prompt 2 of the four-prompt completion plan. Repair strict TypeScript/build failures and prepare/deploy the existing ML service without starting central matcher integration (Prompt 3) or patient clinical history integration (Prompt 4).

## Outcome

- **Part A — TypeScript and Next.js build: COMPLETED.** The final TypeScript check exited 0 with zero diagnostics. The production build exited 0, compiled the application, ran its TypeScript phase, and generated 53/53 static pages.
- **Part B — source, service, and deployment preparation: IMPLEMENTED_NOT_FULLY_VERIFIED.** A dedicated ML-only FastAPI surface, existing-artifact loading, deployment blueprint, server-side Next.js client, authentication, and synthetic mocked integration tests are present. **Remote deployment did not occur**: this environment had no Render CLI, Render API token, deployed service URL, `FASTAPI_BACKEND_URL`, or `RAKSHAI_ML_API_KEY`. The existing browser inventory had no Chrome browser provider available to complete the dashboard deployment. No remote health/prediction call was made. RakshAI has therefore **not been verified calling a deployed remote model**.
- No AWS/Bedrock/Twilio/WhatsApp services were provisioned, and no messages were sent. The existing `rakshai_durability_test` Mongo database was not accessed.

## Part A — TypeScript and build repair

### Original failure causes

The prior handoff recorded 189 TypeScript diagnostics: 86 from existing `.ts` import specifiers rejected by the `noEmit` configuration, 78 missing-module/type-resolution diagnostics caused by an incomplete installed dependency tree, and 25 genuine source typing/Next route errors. The original production build also had an incomplete Next installation and was configured to ignore TypeScript errors.

The exact causes addressed were:

1. Restored declared packages from the existing npm lockfile using `npm ci --no-audit --no-fund`. `package.json` and the npm lockfile were not changed. Installed direct versions resolve as Next 16.2.6, React/React DOM 19.2.7, TypeScript 5.7.3, `lucide-react` 0.564.0 and `date-fns` 4.1.0.
2. Enabled `allowImportingTsExtensions` for the repository's existing `.ts` imports while keeping strict checking enabled.
3. Removed `typescript.ignoreBuildErrors` from `next.config.mjs` so `next build` performs the real type check.
4. Corrected the reported genuine source issues: nullable authenticated user narrowing, `ActorContext` imports, MongoDB route callback/document types, required `Request` arguments on Next route handlers, and a disallowed named export from `app/impact/page.tsx`.
5. The build could not fetch Google Fonts in this environment. `app/layout.tsx` and `app/globals.css` now use local system font stacks, removing build-time and runtime Google Fonts network requests. Typography may differ from the previous remote typefaces.

### Verification

Commands run from the repository root:

```powershell
npm ci --no-audit --no-fund
npm ls next react react-dom typescript lucide-react date-fns --depth=0
node node_modules/typescript/bin/tsc --noEmit --pretty false
node node_modules/next/dist/bin/next build --webpack
```

Results:

- `npm ci`: exit 0; added 325 packages. It initially hit a sandbox permission error, then completed with the permitted local install. Manifest and lockfile remained unchanged.
- `npm ls ... --depth=0`: exit 0; all listed direct packages resolve.
- TypeScript: exit 0; **0 diagnostics**.
- Next.js production build: exit 0. Webpack compiled successfully; build TypeScript completed; static generation reached **53/53**; route table and build trace finalization completed.

## Part B — existing model, API, and integration

### Artifact and contract

- Artifact: `backend/model_artifacts/rakshai_xgboost_pipeline.joblib`.
- SHA-256: `5FA20421463FBFD84953BE8157649660BA241D9AD01BE64432422AE7E07C095E`.
- Metadata reports model `RakshAI Donor Engagement Classifier`, version **1.0.0**, XGBoost via Scikit-Learn Pipeline, target `is_inactive` (1=Inactive, 0=Active), and 8 ordered features from `backend/model_artifacts/feature_schema.json`.
- `backend/app/main.py` reads metadata/schema and loads the existing artifact; checks the required feature ordering; uses the fitted pipeline for probabilities; validates numeric inputs; checks the API key using constant-time comparison; and returns honest 503 health/inference errors if model assets or inference are unavailable.
- `backend/app/ml_api.py` exposes only `/health`, `/model/info`, and API-key-protected `/predict/donor-status`; it does not expose the legacy app's operational donor/patient endpoints.
- Model limitations in metadata and the UI continue to state that this is a retrospective administrative engagement assessment, not a prospective or clinical eligibility decision.

### Deployment setup

- Provider/configuration selected: Render Blueprint, using `render.yaml` and `plan: free`; `autoDeploy: false` prevents an automatic deployment just from connecting the repository.
- Start command: `uvicorn app.ml_api:app --host 0.0.0.0 --port $PORT`; root directory `backend`; health path `/health`.
- Render generates `RAKSHAI_ML_API_KEY`. The Next.js server must receive the deployed base URL as `FASTAPI_BACKEND_URL` and the matching key as `RAKSHAI_ML_API_KEY`. `.env.example` documents the two server-only variables with blank values; no key or service URL was added to source.
- `backend/requirements.txt` adds Uvicorn and pins Scikit-Learn 1.9.1 and XGBoost 3.4.1 to the artifact metadata. `backend/requirements-test.txt` includes the runtime requirements and the Starlette-compatible `httpx2` test client dependency.
- The Next.js endpoint `app/api/ml/predict-donor/route.ts` requires coordinator authorization, loads donor features from persisted server-side donor data only, rejects missing measured features, validates server URL and API key, forwards to `/predict/donor-status`, uses a 65-second timeout, validates the response, and does not return the key. No client-side URL/key fallback or heuristic prediction remains in `utils/predictDonor.ts`, `utils/predictDonor.js`, the donor profile page, or the inactivity panel.
- New `tests/test_remote_ml_integration.mjs` covers mocked upstream contract, server-side secret forwarding, missing/malformed URL, malformed output and upstream unavailability. It does not prove remote hosting.

### Local synthetic API verification

Added `backend/app/test_ml_api_surface.py` to exercise the ML-only FastAPI app with the actual bundled model artifact through `TestClient`: route surface, health, model metadata/version, API-key auth, valid synthetic prediction, and invalid-schema rejection.

Exact command:

```powershell
.\.venv\Scripts\python.exe -u -m unittest backend.app.test_predict_endpoint backend.app.test_ml_api_surface backend.app.test_rag_pipeline
```

**30 tests ran, 30 passed, 0 failed, 0 skipped; exit 0.** The test process used local synthetic inputs. Windows sandbox restrictions stalled during Mangum's asyncio event-loop setup, so the command was rerun outside that process sandbox. No MongoDB or live ML host was used. The RAG suite's Bedrock credential-absence scenario passed; no Bedrock service was provisioned.

Remote health, deployed-model identity, remote valid/invalid prediction, API-key behavior at the host, timeout against a real host, and app-to-deployed-host traffic remain **NOT TESTED** because there is no deployed host or provider access in this session. Local `TestClient` and mocked Node integration must not be described as remote deployment success.

## Node and security regressions

Initial post-install full Node run produced 108 passed and 6 failed. Five failures were old ML route tests that omitted the now-required server URL, despite mocking the upstream fetch. One logout test still invoked a route handler with no `Request` after Next's handler type was corrected. The existing expected assertions were retained: test setup now uses the reserved `.example.test` HTTPS host while mocking all upstream calls, and logout tests pass a synthetic `Request`.

Targeted command:

```powershell
$env:MONGODB_URI='mongodb://127.0.0.1:1/rakshai_test_unavailable?serverSelectionTimeoutMS=200'
node --experimental-strip-types --test --test-reporter=tap tests/test_remote_ml_integration.mjs tests/test_end_to_end_integration.mjs tests/test_phase2_workflow.mjs
```

**18 passed, 0 failed, 0 skipped; exit 0.**

Full Node suite:

```powershell
$env:MONGODB_URI='mongodb://127.0.0.1:1/rakshai_test_unavailable?serverSelectionTimeoutMS=200'
$tests = Get-ChildItem tests -Filter '*.mjs' | ForEach-Object { "tests/$($_.Name)" }
node --experimental-strip-types --test --test-reporter=tap $tests
```

**114 tests, 114 passed, 0 failed, 0 skipped; exit 0.** Tests used the unavailable loopback port to prevent MongoDB access. Prompt 1 session tests and the security/ownership cases were included in this full run. A legacy matcher test logged a DNS failure for its old endpoint and passed its existing local fallback assertion; this does not establish that central matching is remotely deployed.

Python syntax check:

```powershell
.\.venv\Scripts\python.exe -m compileall -q backend/app
```

Exit 0. `git diff --check` still reports historical whitespace/EOF issues across broadly pre-modified files; these were not normalized as unrelated cleanup. The checked-out tree contains many pre-existing uncommitted Prompt 1/earlier-phase changes; no reset, stash, clean, or checkout-over was performed. Package manifests/lockfile were not altered by this task. Build output and `.venv` are local/ignored artifacts.

## Persistence, safety, and remaining blockers

- No MongoDB URI to either `raksha` or `rakshai_durability_test` was used. The test URI above targets only an unavailable local port. The durability database and its previously retained synthetic records were left untouched.
- No real donor/patient data, real notifications, AWS provisioning, paid service, cloud credentials, Render credential, or production endpoint was used.
- **Remote deployment is the sole Prompt 2 completion blocker.** The repo and app are prepared, but the current environment has no Render CLI, `RENDER_API_KEY`/`RENDER_TOKEN`, service URL, or ML server env configuration; browser access to a Chrome provider was unavailable. No deploy was submitted and no remote address can be truthfully reported.
- Remaining exact external action: in an authenticated Render account, create a Blueprint from this repository's `render.yaml`, verify the service is **Free**, then deploy. Copy Render's service base URL and generated `RAKSHAI_ML_API_KEY` into the Next.js **server-side** `FASTAPI_BACKEND_URL` and `RAKSHAI_ML_API_KEY` settings. After that action, verify `/health`, `/model/info`, valid and invalid predictions, API key rejection, and the application proxy end-to-end. No credentials should be committed.
- Render free-instance capacity and cold-start/memory fit for this model have not been verified by a deployment; no fit claim is made.
- Prompt 1 source protections were preserved. Browser account-switch behavior remains unverified as recorded in its handoff.
- Prompt 3 (central matching/ranking integration) **must not begin yet** under the fixed sequence because Prompt 2's remote-deployment and app-to-host verification criteria are still outstanding. The synthetic local service tests do not replace that requirement.

## Prompt 2 files

Build/type repair and local typography: `tsconfig.json`, `next.config.mjs`, `lib/mongodb.ts`, `app/api/blood/request/route.ts`, `app/api/request-donor/route.ts`, `app/api/appointments/route.ts`, `app/api/donors/[donorId]/route.ts`, `app/api/notifications/route.ts`, `app/api/patient/[patientId]/history/route.ts`, `app/api/patient/[patientId]/matches/route.ts`, `app/api/patients/route.ts`, `app/api/requests/route.ts`, `app/api/transfusions/route.ts`, `app/api/auth/signout/route.ts`, `app/impact/page.tsx`, `app/layout.tsx`, and `app/globals.css`.

ML source/deployment/integration: `backend/app/main.py`, `backend/app/ml_api.py`, `backend/requirements.txt`, `backend/requirements-test.txt`, `render.yaml`, `.env.example`, `app/api/ml/predict-donor/route.ts`, `app/donor/profile/[donorId]/page.tsx`, `components/raksha/console/inactivity-panel.tsx`, `utils/predictDonor.ts`, and `utils/predictDonor.js`.

Tests: `tests/test_remote_ml_integration.mjs`, `tests/test_end_to_end_integration.mjs`, `tests/test_phase2_workflow.mjs`, and `backend/app/test_ml_api_surface.py`.

Historical Prompt 1 and earlier worktree changes remain; this list identifies files relevant to Prompt 2 and is not a claim that every working-tree modification originated in this task.
