# RakshAI Prompt 4 — Patient Clinical History Handoff

**Date:** 2026-11-27 (Asia/Calcutta)  
**Objective:** Implement the existing patient-history workflow using persistent application storage, enforce server-side ownership, and ensure missing clinical information is not presented as patient fact.  
**Scope boundary:** No Prompt 5 or unrelated implementation was started. No files were staged or committed, and nothing was pushed.

## What was inspected

- Existing `patients` documents, `transfusions` collection, Mongo persistence helper, patient signup and auth, patient history/profile and transfusion routes, donor consumers, patient dashboard and search, matching paths, and Node tests.
- Existing patient Hb profile data was embedded in `patients.hemoglobinHistory`; transfusion events were associated in `transfusions` by `patientId` (with legacy `patient_id` read support). The code had no explicit write route for transfusion history; the old donor-facing transfusions route seeded sample records when empty.
- The dashboard contained sample passport and clinical data. Signup had been recording an Hb value as self-reported but incorrectly assigning a measurement date; complication selections were also being confused with antibodies in request construction.

## Implementation

### Persistence and schema

- Reused the existing persistent database helper and collections. No collection migration or destructive database action was introduced.
- Transfusion records are written to `transfusions` with a generated `transfusionId`, exact `patientId`, date, nullable units/Hb/reaction fields, source, verification flag, `recordedAt` and `recordedBy` metadata. Coordinator-entered records are explicitly unverified.
- Existing patient Hb measurements remain in `patients.hemoglobinHistory`; the signup value is stored as self-reported/unverified with `measurementDate: null` and an actual `recordedAt` timestamp.
- No records for real patients were inserted. Tests use the Node test adapter and unique synthetic identifiers. The fresh-handle test confirms visibility through another `getDb()` handle in the same test adapter; it is not a Mongo restart or independent-client durability test.

### APIs and authorization

- `GET /api/patient/[patientId]/history` requires a patient or coordinator session. Patient identity must match the path; coordinators retain justified review access. Reads exact patient-owned records and returns `{ success, records, hemoglobinHistory }` with private/no-store headers.
- Coordinator-only `POST` on the same path creates a history record for the path patient, after confirming that patient exists. Caller-supplied `patientId` cannot override the path. Failed/unacknowledged writes return an error; errors do not include clinical values.
- There were no history `PUT`, `PATCH`, or `DELETE` handlers to secure. A regression asserts these handlers are absent. Next.js HTTP method behavior was not exercised in a live server.
- `GET /api/patient/[patientId]` now requires patient/coordinator authorization, binds patient reads to the session identity, filters credentials, and uses no-store headers.
- `GET /api/transfusions` now requires donor/coordinator authorization, restricts donors to their own donor ID, does not seed samples, and returns a donor activity projection that omits patient IDs and clinical lab/reaction fields.

### Dashboard, registration, and matching inputs

- The patient dashboard consumes persisted history and distinguishes loading, empty, and unavailable states. Missing values are rendered “Not recorded”; missing reaction is not converted to “no reaction.” Hb entries identify self-reported/unverified data and do not invent measurement dates.
- Removed fabricated passport identifiers, blood-bank verification/QR/hash claims, sample antibodies, sample Hb/transfusion data, and false success claims for unavailable share/transfer actions from the patient dashboard.
- Patient search defaults diagnosis and transfusion count to unknown/blank and labels optional values self-reported. Patient signup labels diagnosis/frequency as self-reported; its Hb value is labeled unverified and the UI explains that a measurement date is not collected.
- Signup complication selections are stored as reported complications and no longer populated into antibody history. Only coordinator-recorded antibody history is passed as antibody data. Requests without recorded antibody history are explicitly marked and matching produces no candidates with `clinicalMatchingStatus: BLOCKED` and reason `antibody_history_not_recorded`.
- Patient matching flows no longer substitute complication or donor-count fields as antibodies/transfusion history. Patient diagnosis is sent to prediction only when marked clinician-verified. Matching algorithms and Prompt 3 coordinator ML ordering were not rewritten.

## Evidence and verification

All Node test commands used a command-scoped unavailable Mongo URI so automated tests used the synthetic Node test adapter and did not access the running local Mongo service or `rakshai_durability_test`.

| Command | Result |
|---|---|
| `$env:MONGODB_URI='mongodb://127.0.0.1:1/rakshai_prompt4_unavailable?serverSelectionTimeoutMS=200'; node --experimental-strip-types --test --test-reporter=tap tests/test_patient_clinical_history.mjs tests/test_final_mandatory_authorization.mjs tests/test_patient_request_authorization.mjs tests/test_phase1_security.mjs tests/test_phase2_workflow.mjs tests/test_coordination_api_routes.mjs tests/test_donor_coordination_workflow.mjs tests/test_inbound_webhooks.mjs tests/test_persistence_reliability.mjs` | **80 tests: 80 passed, 0 failed, 0 skipped; exit 0** |
| `$env:MONGODB_URI='mongodb://127.0.0.1:1/rakshai_prompt4_unavailable?serverSelectionTimeoutMS=200'; $files = Get-ChildItem tests -Filter '*.mjs' | ForEach-Object { "tests/$($_.Name)" }; node --experimental-strip-types --test --test-reporter=tap $files` | **132 tests: 132 passed, 0 failed, 0 skipped; exit 0** |
| `node_modules/.bin/tsc.cmd --noEmit` | **exit 0**, no diagnostics |
| `node_modules/.bin/next.cmd build` | **exit 1**; Turbopack worker exited before connection while processing `app/globals.css`/PostCSS. Panic reported “Failed to write app endpoint /page.” |
| `node_modules/.bin/next.cmd build --webpack` | **exit 1**; `EPERM: operation not permitted, mkdir '.next/server/app/api/notifications/read-all'`. The pre-existing `.next/server/app/api/notifications` directory grants the sandbox read/execute only. |

The prior Prompt 3 coordinator matching test remains green in the full Node suite. Remote prediction requests in tests remain mocked/unavailable; this is not live Render verification. No Python source changed, so Python tests were not run. No browser automation harness was available or run.

## Files changed for this work

- `app/api/patient/[patientId]/history/route.ts`
- `app/api/patient/[patientId]/route.ts`
- `app/api/transfusions/route.ts`
- `app/api/donor/profile/route.ts`
- `app/api/donor/[donorId]/route.ts`
- `app/api/blood/request/route.ts`
- `app/api/patient/[patientId]/matches/route.ts`
- `app/api/match/route.ts`
- `app/api/coordination/requests/[requestId]/matches/route.ts`
- `app/dashboard/patient/page.tsx`
- `app/patient/search/page.tsx`
- `app/register/patient/page.tsx`
- `components/raksha/console/coordination-dashboard.tsx`
- `lib/coordination/engine.ts`
- `lib/coordination/types.ts`
- `tests/test_patient_clinical_history.mjs` (new)
- `tests/test_final_mandatory_authorization.mjs`
- `tests/test_phase2_workflow.mjs`
- `RAKSHAI_PROMPT_4_PATIENT_CLINICAL_HISTORY_HANDOFF.md` (new)
- `RAKSHAI_FINAL_GAP_REGISTER.md`
- `RAKSHAI_FINAL_MANDATORY_REMEDIATION_HANDOFF.md`
- `CURRENT_STATE.md`

Some application/test files already contained changes from earlier prompts. The working tree was not reset or cleaned; this list describes files touched as part of Prompt 4, not the complete set of dirty paths.

## Status and limitations

- History API/database integration: **IMPLEMENTED_NOT_FULLY_VERIFIED**. Tests use an in-process adapter; this Prompt 4 run did not execute these new routes against MongoDB or across a process restart.
- Patient identity enforcement and error behavior: **VERIFIED** by synthetic route tests for tested methods; coordinator access is intentional. Browser and full Next HTTP behavior remain untested.
- Empty/missing-data handling and removal of dashboard sample clinical claims: **IMPLEMENTED_NOT_FULLY_VERIFIED**; code/static assertions and API tests pass, but no browser rendering was performed.
- Clinical integration remains outstanding. No real medical records or blood-bank validation were used. Self-reported and coordinator-entered values are unverified; unknown antibody history blocks matching.
- Production build remains unverified due Turbopack worker failure and a sandbox ACL denial in the existing `.next` directory. TypeScript and Node tests pass.
- No live Render prediction test was performed. Existing Prompt 1–3 implementation was preserved; its previously reported browser/remote-service limitations remain.
- The existing `rakshai_durability_test` database and records were not accessed or modified. No configuration or generated build artifacts were intentionally edited, no staging/commit/push occurred, and pre-existing work was not discarded.

**Prompt 4 assessment:** implementation and Node/type checking are complete, but final build and live/browser/persistent integration verification are incomplete. Do not label the whole product ready for final acceptance on these results alone.
