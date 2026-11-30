# RakshAI Final Gap Register

**Prepared:** 2026-11-26 (Asia/Calcutta)  
**Scope:** Read-only consolidation of repository audit/execution handoffs, current state, and relevant source paths. No application, test, configuration, database, or existing handoff files were changed for this register.  
**Current acceptance recommendation:** **NOT READY** for final acceptance until the finite blockers below are resolved or explicitly accepted for the intended synthetic-only prototype.

## Evidence rules and status meanings

This register distinguishes code presence from runtime verification. Historical report claims are retained as history, but current status follows the latest evidence available. The accepted final MongoDB report verifies a specific local test database and tested paths across separate Node persistence processes; it does not establish a full Next.js server restart, live Mongo failure injection, or every Mongo-backed route.

- **VERIFIED** — current source and reported executed test/runtime evidence support the stated, bounded behavior.
- **IMPLEMENTED_NOT_FULLY_VERIFIED** — source implements the behavior, but important runtime, integration, or failure-path evidence is absent.
- **PARTIALLY_WORKING** — a meaningful part works, with a demonstrated limitation or gap.
- **MOCKED** — behavior uses mock/sample/local-fallback data or providers.
- **NOT_IMPLEMENTED** — no implementation was found for the stated behavior.
- **NOT_TESTED** — evidence does not establish execution or outcome.
- **BLOCKING** — a confirmed gap prevents safe final acceptance for the stated prototype scope. This is an acceptance judgment, not a new historical audit severity.

## Reconciliation and evidence hierarchy

The audit record contains dated addenda that supersede prior observations. In particular:

1. The original master/logical audit describes the pre-remediation application. It identified SEC-01–05, FLOW-01–03, CLIN-01, DATA-01 and DATA-02–06, UI-01–03, TEST-01 and ML-01. Those original defects are not treated as current merely because they remain in historic text.
2. Phase 1 and Phase 2 handoffs report implementation and early passing tests, but those reports sometimes overstate end-to-end completeness. Later source reviews identify remaining ownership, persistence, dashboard grounding and browser-verification limits.
3. The initial reports of 19 Node failures (87 total, 68 pass, 19 fail) were investigated and isolated. Subsequent isolation remediation reports affected suites and the full suite passing. Do not treat the old 19 failures as current; do not mistake historical results for the latest test run.
4. Persistence handoffs initially say MongoDB was unavailable, then report database-name configuration, then final successful synthetic writes and recovery. The latest `RAKSHAI_FINAL_MONGODB_DURABILITY_HANDOFF.md` supersedes earlier “not tested” claims for the specific patient/request/audit scenario. It expressly leaves full Next.js HTTP restart and live Mongo failure injection untested.
5. `RAKSHAI_TEST_ISOLATION_REMEDIATION_HANDOFF.md` is absent from the working tree and recorded as absent in prior handoffs. Its contents are not inferred; remediation evidence is drawn from `RAKSHAI_TEST_FAILURE_INVESTIGATION.md` and later suite reports.
6. Recommendations are not automatically defects. The mandatory/optional distinction below relies on observed current source or explicit acceptance needs, and names recommendation-only items as such.

## Original audit issue register — current status

| ID / original finding | Current status | Current evidence and qualification |
|---|---|---|
| SEC-01 donor-login password backdoors | **VERIFIED** | `app/api/auth/login/route.ts`, `lib/auth.ts`; password verification uses stored hashes. `tests/test_phase1_security.mjs` reports backdoor rejection; latest targeted report 6/6. This is code/test evidence, not an external penetration test. |
| SEC-02 general donor/patient signin backdoors | **VERIFIED** | `app/api/auth/signin/route.ts`, `lib/auth.ts`; handoff and Phase 1 tests report rejection of old hardcoded passwords. Latest Phase 1 suite 6/6. |
| SEC-03 coordinator zero-password bypass | **VERIFIED** | `app/api/auth/signin/route.ts`; coordinator password is checked against stored hash/configured secret; no domain-only bypass per Phase 1 handoff and test suite. Production secret configuration is not independently audited here. |
| SEC-04 patient registry disclosure | **VERIFIED** for `GET /api/patients` tested authorization | `app/api/patients/route.ts` requires patient/coordinator authorization, filters patient reads, rejects cross-patient query tampering and removes credential fields. `tests/test_phase1_security.mjs` reports these checks. Other patient-ID routes are separately listed below because this does not prove all routes are isolated. |
| SEC-05 plaintext donor password storage | **VERIFIED** for current registration path | `app/api/donor/register/route.ts`, `lib/auth.ts`; scrypt hashes and response filtering reported by test 6 of `tests/test_phase1_security.mjs`. Existing external/legacy database records were not migrated or audited. |
| FLOW-01 flat request schema / coordinator disconnection | **IMPLEMENTED_NOT_FULLY_VERIFIED** | `app/api/blood/request/route.ts` uses `CoordinationEngine.createRequest`; `lib/coordination/engine.ts`, `lib/coordination/store.ts` produce/store lifecycle request and audit. Authenticated request POST/GET plus restart recovery are reported in latest final Mongo handoff. Signup and request are separate writes; full browser journey and atomic/recovery behavior on second-write failure remain unverified. |
| FLOW-02 donor profile missing route/static Ramesh fallback | **PARTIALLY_WORKING** | `app/api/donor/profile/route.ts` is session-based; `app/dashboard/donor/page.tsx` fetches it and initializes a generic empty donor. The former profile fallback is removed. The profile route suppresses a transfusion query error into an empty array per Phase 2 execution handoff; other sample dashboard content and history endpoints remain. Browser account-switch behavior is not tested. |
| CLIN-01 High alloimmunization risk downgraded by score | **VERIFIED** for risk-preservation rule only | `app/api/match/route.ts` retains reported High risk and includes clinical disclaimer; `lib/coordination/engine.ts` derives risk from configured antigen conflicts. `tests/test_phase2_workflow.mjs` reports the anti-Kell High-risk case passed using local fallback after remote DNS failure. Clinical/blood-bank validation is not established. |
| FLOW-03 Emergency SOS bypassed coordination | **PARTIALLY_WORKING** | `app/api/request-donor/route.ts` authenticates patient/coordinator, binds patient profile, makes `CRITICAL` request through engine, attempts matches, and reports mock provider if Twilio is not configured. Tests cover route logic. Actual delivery is mocked; full app/browser runtime and real provider are not verified. |
| DATA-01 logout left token/cookie active | **IMPLEMENTED_NOT_FULLY_VERIFIED** | `lib/auth.ts` now revokes signed tokens by token hash in persistent `revoked_sessions`; login attempts revoke the prior cookie session before authentication, failed sign-in expires the cookie, and the shared client clears private state and broadcasts transitions. `tests/test_session_isolation.mjs` covers signout, failed login and all nine role-pair switches. Browser cache/back-forward behavior remains not browser-tested. |
| DATA-02 fabricated donor clinical attributes on registration | **IMPLEMENTED_NOT_FULLY_VERIFIED** | `app/api/donor/register/route.ts` keeps unknown counts, phenotype, frequency, feedback, activity and prediction values null; registration/profile tests cover empty state. Browser rendering is not verified. |
| DATA-03 streak shown for zero donations | **IMPLEMENTED_NOT_FULLY_VERIFIED** | `app/api/donor/profile/route.ts` returns unknown streak/count as null; `app/dashboard/donor/page.tsx` uses unavailable state rather than inferred streak/impact. Route test coverage passed, but no browser rendering test ran. |
| DATA-04 patient Hb graph uses sample array | **IMPLEMENTED_NOT_FULLY_VERIFIED** | The patient dashboard derives graph points only from persisted history and displays empty/unavailable states; no fixed sample history remains in that dashboard. Rendered browser behavior was not verified. |
| DATA-05 fabricated ML features in donor dashboard | **IMPLEMENTED_NOT_FULLY_VERIFIED** | The dashboard no longer submits fabricated model features; `app/api/ml/predict-donor/route.ts` resolves persisted features and returns 422 when required values are unknown. Node regression tests cover missing feature handling; live ML/browser integration remains unverified. |
| UI-01 random scanning counter | **MOCKED** | Current `app/patient/search/page.tsx:54` increments the displayed count with `setInterval`; it is not a database query result. |
| TEST-01 persistent test state contamination | **VERIFIED** resolved for reported Node suites | `RAKSHAI_TEST_FAILURE_INVESTIGATION.md` records scoped temp stores, unique donor phone, isolated webhook dedup/rate limiter; `tests/test_coordination_store_isolation.mjs` coverage. Affected suites and full suite later reported green. Not proof every possible test has no environmental coupling. |
| ML-01 ML status model absent from matching rank | **PARTIALLY_WORKING** (central matcher remains deterministic) | `lib/coordination/engine.ts` computes ABO/activity/distance/antigen scores; no call to donor-status endpoint is in the reviewed matching engine. Separate ML endpoint exists, but that does not establish ML ranking integration. |
| UI-02 navbar role-only identity | **IMPLEMENTED_NOT_FULLY_VERIFIED** | `components/raksha/navbar.tsx` loads identity from no-store `/api/auth/me`, not localStorage. Actual browser rendering and transitions were not tested. |
| UI-03 coordinator 401 shown as sync failure | **NOT_TESTED** | Historical audit identifies `/console` handling as a sync failure. No later handoff or current test evidence establishes a corrected redirect. Do not elevate to a confirmed defect without current browser proof. |
| DATA-06 inconsistent coordinate maps | **NOT_TESTED** | Historical audit identifies divergent coordinate maps. No later evidence establishes unification. Not a confirmed blocker absent a current comparison/test. |
| Patient signup + initial request can leave partial state (later finding) | **IMPLEMENTED_NOT_FULLY_VERIFIED** | `app/api/blood/request/route.ts` reserves a pending patient record and stable request ID, retries recover idempotently, and it returns no success before request persistence. `tests/test_patient_request_authorization.mjs` injects request-write failure and checks state/retry. Test adapter only; live Mongo transaction support was not assumed or tested. |
| Local JSON opt-out/webhook state not shared across instances (later deployment limitation) | **IMPLEMENTED_NOT_FULLY_VERIFIED** | `lib/coordination/store.ts` and webhook security use local-file state plus process caches. Test isolation is verified; cross-process/multi-instance shared durability is not. Blocker before multi-instance production/live outreach, not a single-process synthetic prototype. |
| Dispatch idempotency process-local (later deployment limitation) | **IMPLEMENTED_NOT_FULLY_VERIFIED** | Persistence handoff says dispatch idempotency can be lost on restart; no real notification was used. Keep live delivery disabled until durable idempotency is provided. |

## Remediation tasks reported complete and evidence

| Remediation | Evidence / scope | Status |
|---|---|---|
| Phase 1 authentication and patient registry security | `RAKSHAI_PHASE_1_SECURITY_HANDOFF.md`; `tests/test_phase1_security.mjs` latest reported 6/6; current auth and patient routes inspected | **VERIFIED** within tested paths; legacy external records and deployment secrets are outside evidence. |
| Phase 2 five issues (FLOW-01/02, CLIN-01, FLOW-03, DATA-01) | `RAKSHAI_PHASE_2_EXECUTION_HANDOFF.md` plus later patient authorization follow-up and current source. Initial completion language is narrowed by later evidence. | **IMPLEMENTED_NOT_FULLY_VERIFIED** overall, with CLIN-01 rule verified. |
| Patient ownership/auth for signup, requests, SOS | `tests/test_patient_request_authorization.mjs` latest reported 3/3; password hash/session, duplicate handling, spoof rejection, role checks reported | **VERIFIED** for targeted route tests. Real-world email/phone ownership and browser flow are absent. |
| Test isolation remediation | `tests/test_coordination_store_isolation.mjs` 2/2; donor/webhook suites 16/16 and 20/20; root suite latest 101/101 | **VERIFIED** for reported suites; production local-file scope is unchanged. |
| Persistence failure honesty | `tests/test_persistence_reliability.mjs` 6/6 with fake/unavailable providers; Mongo adapter blocks production ephemeral fallback and sanitizes errors per handoff | **VERIFIED** for synthetic failure adapters; live Mongo failure injection is **NOT TESTED**. |
| Database selection | `lib/mongodb.ts`; explicit name > URI path > default `raksha`; selection tests 6/6; actual driver connection to isolated DB reported | **VERIFIED** for selection/read-only connection. |
| Mongo persistence and recovery | Final synthetic patient inserted/read/updated; authenticated blood-request handler/engine/store wrote request and audit; a separate app persistence process recovered IDs, values, timestamps and relationship in `rakshai_durability_test` | **VERIFIED** for these precise paths/process boundary. Full Next.js HTTP restart and live failure injection remain untested. |
| Credential-bearing utility URI cleanup | Persistence handoff reports removing URI literals from `list_databases.js`, `utils/inspect_real_db.js` and sanitizing utility logging | **IMPLEMENTED_NOT_FULLY_VERIFIED**; utilities were not run and historical credential rotation is not verified. |

## End-to-end journeys and backend integration

### Donor journey — registration to donation confirmation

| User action | Backend/data path | Current assessment |
|---|---|---|
| Register donor | Registration form → `POST /api/donor/register` → `donors` Mongo collection, password hash | Registration/auth path is implemented and security-tested. Donor profile attributes must not be treated as clinically measured when fabricated/unknown. Live donor registration persistence was not part of the Mongo recovery run. **IMPLEMENTED_NOT_FULLY_VERIFIED** |
| Sign in | Form → `/api/auth/login` or `/api/auth/signin` → hashed password check/session cookie | Password/backdoor checks and Phase 1 regression reported. Browser sign-in not reported. **VERIFIED** within route tests |
| View profile and donation history | Donor dashboard → `GET /api/donor/profile`; appointments/notifications use `/api/appointments`, `/api/notifications` | Profile endpoint and generic empty profile exist. Profile route may collapse history read failure to empty; sample panels remain. **PARTIALLY_WORKING** |
| Accept/confirm appointment | Dashboard handler → `PUT /api/appointments/[appointmentId]/confirm` | Route wiring exists. Handoffs do not establish authenticated donor ownership, blood-bank verified donation event, or complete confirmation-to-history round trip. **NOT_TESTED** as true donation confirmation |
| Sign out / switch accounts | Shared navbar → `POST /api/auth/signout`, clears storage and cookie | Route/handler implemented; dashboard browser cache isolation not verified. **IMPLEMENTED_NOT_FULLY_VERIFIED** |

**Journey result:** no reported full browser test establishes donor registration → real profile → appointment → donation confirmation → persisted transfusion history. Sample donor UI values and absent blood-bank confirmation prevent treating this as a grounded journey.

### Patient journey — registration to request fulfilment

| User action | Backend/data path | Current assessment |
|---|---|---|
| Register and create initial request | Patient form → `POST /api/blood/request`; route validates email/password, hashes, inserts patient and invokes engine request creation | Route integration and Mongo request path have evidence. Patient insert and request save are distinct writes; partial patient-only signup is a confirmed risk. **BLOCKING** |
| Read own requests | `GET /api/blood/request`; session role and ownership filter | Authorization regression and post-restart GET are reported. **VERIFIED** for tested route paths |
| Load dashboard | `/api/auth/me`, `/api/patient/by-email/[email]`, `/api/patients`, `/api/appointments`, `/api/patient/[patientId]/matches`, `/api/patient/[patientId]/history` | Dashboard calls multiple endpoints; no single browser integration test covers them all. Sample Hb/transfusion content remains. **PARTIALLY_WORKING / MOCKED** |
| Emergency SOS | Patient UI → `POST /api/request-donor` → patient lookup → `CoordinationEngine.createRequest(CRITICAL)` → matching; mock notification report | Auth/profile binding and test scenarios reported; notification is mocked unless configured. **PARTIALLY_WORKING** |
| Track matching/outcome | Patient match/history/appointment APIs and coordination request reads | Request recovery is verified, but full patient-facing lifecycle to actual transfusion fulfillment is not. **IMPLEMENTED_NOT_FULLY_VERIFIED** |
| Sign out / account switch | Shared signout path | Cached patient data/account-switch browser behavior not verified. **IMPLEMENTED_NOT_FULLY_VERIFIED** |

**Journey result:** authenticated synthetic request submission, ownership, API read and Mongo recovery have bounded evidence. Patient dashboard clinical history/fulfillment is not fully grounded; signup/request atomicity blocks clean acceptance.

### Coordinator journey — request review to completion

| User action | Backend/data path | Current assessment |
|---|---|---|
| Sign in/open console | `/api/auth/signin`; console loads `/api/console/data` | Credential logic is security-tested; full console login/401 browser behavior is not. **IMPLEMENTED_NOT_FULLY_VERIFIED** |
| List/create requests | `GET/POST /api/coordination/requests`; dashboard fetches routes | Authenticated list/create routes and UI fetches exist. Coordinator create form includes randomly generated fallback patient ID; linkage to an existing patient in every case is not verified. **PARTIALLY_WORKING** |
| Generate candidates | `POST /api/coordination/requests/[id]/matches` → deterministic `CoordinationEngine.generateMatches` | Tests report ABO/activity/opt-out/distance/antigen logic. This is coordination support, not clinically validated compatibility. **VERIFIED** for synthetic rules |
| Review/approve candidates | `POST .../review` and human approval state guard | Tests cover approval and block outreach without explicit coordinator approval. **VERIFIED** in route/engine tests |
| Dispatch outreach | `POST .../outreach` → `NotificationDispatcher` | `MockNotificationProvider` is used in reported tests; no real delivery. **MOCKED** |
| Record donor response | SMS/WhatsApp webhook endpoints → parser, dedup/rate limit, response/status/audit | Synthetic webhook tests reported 20/20; actual provider callback/signature and real-message round trip not tested. **IMPLEMENTED_NOT_FULLY_VERIFIED** |
| Escalate, complete, cancel | Corresponding request routes and dashboard controls | Engine/API tests cover transitions; no blood-bank completion confirmation. **IMPLEMENTED_NOT_FULLY_VERIFIED** |

**Journey result:** request review, matching, mock outreach, response state, escalation and completion are locally testable. Real-world outreach and transfusion fulfillment are not established.

## Matching and clinical safeguards

- `lib/coordination/engine.ts` applies blood-group compatibility, donation recency/activity, donor opt-out, distance, antigen conflict risk and scoring. Human coordinator approval is required before outreach. Reported synthetic coordination tests cover candidate filtering, approvals, response and state transitions. **VERIFIED** for tested deterministic rules.
- `app/api/match/route.ts` no longer downgrades High alloimmunization risk based on score. The Phase 2 scenario passed against local fallback after remote matcher DNS failure. **VERIFIED** for risk preservation; remote path **NOT_TESTED** in that run.
- Donor suitability, data freshness, extended phenotype accuracy and serological crossmatch are not validated against a blood bank. Keep clinical disclaimer/human review; match rank is not clinical clearance. **NOT_TESTED** clinically.
- Legacy registration fields (antigen phenotype, feedback score, frequency) and sample donor labels are not proven verified measurements. This is a data-grounding concern, not proof that deterministic compatibility code itself is broken.

## ML and RAG

| Component | Current status | Evidence and boundary |
|---|---|---|
| Donor-status ML service | **IMPLEMENTED_NOT_FULLY_VERIFIED** | FastAPI prediction route/model and `app/api/ml/predict-donor/route.ts` exist; historical Phase 1 pytest handoff reports 12 prediction tests. No live deployment/endpoint verification is reported. |
| ML in candidate ranking | **NOT_IMPLEMENTED** for central coordination matcher | `lib/coordination/engine.ts` has deterministic scoring and no donor-status inference call. The separate `app/api/match/route.ts` does not demonstrate `generateMatches` uses the classifier. Historical ML-01 remains open in this scope. |
| Remote matcher | **NOT_TESTED** in latest workflow | Phase 2 handoffs report DNS `ENOTFOUND raksha-model-api.onrender.com`, followed by local fallback passing. Fallback success is not remote success. |
| Clinical guidelines RAG | **IMPLEMENTED_NOT_FULLY_VERIFIED** | `app/api/rag/query/route.ts` authenticates coordinators and forwards to FastAPI; `backend/app/guidelines_engine.py` indexes local corpus; `components/raksha/console/guidelines-assistant.tsx` is the UI. Older tests report Node endpoint 6 and pytest pipeline 14 passed. No current deployment/live external LLM verification. |
| Bedrock / generative RAG | **MOCKED** or unavailable per deployment table | Historical master says Bedrock undeployed and local/extractive fallback used. No cloud integration was tested or deployed. |

ML output is retrospective, not a clinical decision. RAG answers require qualified review; citations/retrieval tests do not establish clinical appropriateness.

## Database persistence and recovery

- `lib/mongodb.ts` selects `MONGODB_DB_NAME` → URI database path → default `raksha`, with validation/conflict checks per `RAKSHAI_DATABASE_CONFIGURATION_FIX_HANDOFF.md`. Final run asserted exact `rakshai_durability_test`, `isInMemory=false`, and `persistenceMode=mongodb`; no `raksha` connection was reported.
- Final persistence run used the application database module, actual blood-request route, coordination engine/store, and a separate Node persistence process for recovery. It verified synthetic patient, updated marker, request-to-patient relationship, and audit IDs/timestamps after process exit/reconnect. **VERIFIED** for those records/paths only.
- No full Next.js HTTP server stop/start was performed; handlers were directly invoked in separate Node processes. Live Mongo write failure injection was not performed. These explicit limits are carried forward.
- Donor signup, direct collection routes (appointments, notifications, transfusions, outreach), Mongo failover/transactions, and every collection were not covered. **NOT_TESTED**.
- Opt-outs/webhook dedup use local JSON plus process memory and are not shared multi-instance state. Dispatch idempotency is process-local. Real notifications remain mocked. These are blockers before multi-instance/live outreach, not established blockers for isolated local synthetic acceptance.
- Final report says synthetic test records remain in the isolated DB; no database or collection was dropped.

## Authentication, authorization, and isolation

- Password hashes, backdoor rejection, coordinator password enforcement, patient registry filtering, credential response filtering: `lib/auth.ts`, auth routes, `app/api/patients/route.ts`; latest Phase 1 suite reported 6/6. **VERIFIED** for covered route tests.
- Patient signup/request authorization: `app/api/blood/request/route.ts`; tests report signup hash/session, duplicate handling, spoof rejection, patient-only request access and coordinator listing. **VERIFIED** for `tests/test_patient_request_authorization.mjs` (3/3) and covered route cases.
- Donor profile maps verified session to donor in `app/api/donor/profile/route.ts`; donor ID APIs enforce ownership per Phase 2 report. Browser account switch was not tested.
- Coordinator review/outreach/escalate/complete routes use coordinator authorization per route sources; the complete secondary API surface is not comprehensively covered by one security suite.
- **Current-scope route-isolation gap:** `app/api/patient/[patientId]/history/route.ts` accepts an ID and queries records; source review found no authentication/ownership guard before patient/transfusion queries. `app/api/appointments/route.ts` accepts donorId/patientId query parameters and queries appointments without a visible role/ownership gate. Treat this as **BLOCKING** for cross-account acceptance until guards are implemented and tested. This is source evidence, not a claim of demonstrated runtime exfiltration.
- Cookie clear response is implemented, but effective browser cookie removal, every dashboard cache/local key and prior-account render prevention have not been browser-tested. **IMPLEMENTED_NOT_FULLY_VERIFIED**.
- Signup establishes password-protected account access, not real-world email/phone ownership; no OTP proof was evidenced. **NOT_IMPLEMENTED** as real-world identity verification.

## Major UI actions and backend integration map

| UI/action | Backend integration found | Remaining unverified or mock |
|---|---|---|
| Donor registration | Form → `/api/donor/register` | Live donor insert/recovery and truthful phenotype/engagement fields not covered in final DB exercise. |
| Donor sign-in | `/api/auth/login` / `/api/auth/signin`; profile via `/api/donor/profile` | Full browser sign-in/account switching. |
| Donor profile/history | `/api/donor/profile`, `/api/appointments`, `/api/notifications` | Sample panel content; route error may look like empty history; completed donation workflow not established. |
| Donor appointment confirmation | `/api/appointments/[appointmentId]/confirm` from donor dashboard | Owner authorization and persisted blood-bank-confirmed donation event not evidenced by latest reports. |
| Patient registration/request | `/api/blood/request` | Two-write partial state on failure; no browser end-to-end test. |
| Patient request list | `GET /api/blood/request` | Targeted route/recovery tested; full client render/state not. |
| Patient emergency SOS | `/api/request-donor` | Mock notification; no live provider or full Next server runtime. |
| Patient dashboard health/history | `/api/auth/me`, patient lookup, `/api/patients`, appointments, matches, history | Static Hb/transfusion/sample data remains; endpoints not verified together. |
| Patient sign-out | Shared signout path | Cached data/account-switch browser behavior not established. |
| Coordinator request list/create | `/api/coordination/requests` | Create form has generated placeholder patient ID; linkage to registered patient not verified for all cases. |
| Coordinator matching/review | request `/matches`, `/review` | Deterministic/test data; no blood-bank validation. |
| Coordinator outreach | `/outreach` | Mock provider only; no delivery configured/tested. |
| Coordinator responses | `/respond`, SMS/WhatsApp webhook endpoints | Synthetic webhook behavior tested; external callback/signature round trip unverified. |
| Coordinator escalation/completion/cancel | Corresponding request API routes | State transitions covered by tests; actual transfusion confirmation not linked/verified. |
| Coordinator clinical assistant | `/api/rag/query` → FastAPI RAG | Local corpus/fallback; no Bedrock deployment or clinical validation. |
| Coordinator donor activity panel | `/api/ml/predict-donor` | Separate from core matching rank; runtime deployment unverified. |
| Patient donor search | `/api/match` and search page | Original audit reports simulated counts; remote matcher unavailable during Phase 2 verification. |

## Exact tests already reported (not rerun for this read-only task)

Latest final Mongo handoff reports these repository-root results. No tests were executed for this register.

| Exact reported command | Total | Passed | Failed | Skipped |
|---|---:|---:|---:|---:|
| `node --experimental-strip-types --test --test-reporter=tap tests/test_persistence_reliability.mjs` | 6 | 6 | 0 | 0 |
| `node --experimental-strip-types --test --test-reporter=tap tests/test_mongodb_database_selection.mjs` | 6 | 6 | 0 | 0 |
| `node --experimental-strip-types --test --test-reporter=tap tests/test_patient_request_authorization.mjs` | 3 | 3 | 0 | 0 |
| `node --experimental-strip-types --test --test-reporter=tap tests/test_phase1_security.mjs` | 6 | 6 | 0 | 0 |
| `node --experimental-strip-types --test --test-reporter=tap tests/test_phase2_workflow.mjs tests/test_coordination_api_routes.mjs` | 11 | 11 | 0 | 0 |
| `node --experimental-strip-types --test --test-reporter=tap tests/test_donor_coordination_workflow.mjs` | 16 | 16 | 0 | 0 |
| `node --experimental-strip-types --test --test-reporter=tap tests/test_inbound_webhooks.mjs` | 20 | 20 | 0 | 0 |
| `node --experimental-strip-types --test --test-reporter=tap tests/*.mjs` | 101 | 101 | 0 | 0 |

These are reported results, not independently reproduced here. Full Node suite used an unavailable localhost Mongo port to avoid test access to the running DB. Older handoffs report different historical totals (74, 87 with 19 failures, 89, 95); the 19 were attributed to shared JSON opt-out/fixture state and later reported resolved for isolated suites. The latest reported full Node result is 101/101. Phase 1 handoff additionally reports older pytest counts (12 prediction + 14 RAG = 26/26) and combined 74/74; do not combine those with the latest Node suite or imply they were rerun during final Mongo verification.

## Mandatory blockers for final acceptance

Finite list based on current evidence and the intended safe synthetic end-to-end prototype:

1. **Patient signup/request partial-write handling — BLOCKING.** Make the first account plus initial request atomic or explicitly recoverable/idempotent; add failure-path coverage proving no misleading “request created” result or ambiguous orphan state. This is the exact next task recommended by latest verified state.
2. **Enforce ownership on patient history and appointment APIs — BLOCKING before cross-account acceptance.** `app/api/patient/[patientId]/history/route.ts` queries by caller-provided path ID and `app/api/appointments/route.ts` queries caller-provided ID parameters without a visible auth/ownership check. Protect these paths and confirmation route, then test cross-account denials.
3. **Remove or suppress fabricated clinical/history content in patient dashboard acceptance — BLOCKING.** Hb/transfusion arrays are sample content in `app/dashboard/patient/page.tsx`; history route has prior source evidence that it seeds sample transfusions. Acceptance must show persisted synthetic history or honest empty/unavailable states, never sample data as a real patient’s history.
4. **Demonstrate client session/cache isolation for account switching — BLOCKING for multi-role final acceptance.** Cookie expiry is implemented, but dashboard-specific state and browser transition are unverified. Browser-test patient/donor/coordinator switching and prove old identity/history disappears; make code changes only if that test confirms a defect.

These are blockers for trustworthy final acceptance, not a claim that the app cannot run. Real notifications, multi-instance deployment and clinical approval are outside a synthetic-only prototype and remain disabled/optional until separately scoped.

## Optional improvements and pre-production gates

- Shared durable opt-out/webhook dedup storage before multi-instance use; preserve STOP and dedup semantics.
- Durable cross-restart notification idempotency before enabling live SMS/WhatsApp/email/push.
- Full Next.js HTTP server restart and live Mongo failure injection, plus recovery checks for donor, appointment, notification and transfusion collections.
- Integrate ML into deterministic coordination ranking if desired; keep retrospective/non-clinical labeling and test fallback.
- Restore/decommission remote matcher endpoint; latest reported DNS error fell back locally.
- Review RAG source corpus, citations and clinical content with qualified reviewers; configure Bedrock only if required by scope.
- Browser-verify that null/unknown donor attributes remain unavailable throughout registration, profile and prediction views; the code-level defaults were changed in the remediation above.
- Replace simulated search counter and other sample console panels; label retained demo data.
- Browser verification of navbar identity/logout, coordinator 401 handling, shared coordinate maps, schema validation, and operator health reporting.
- Real email/phone ownership proof, legacy plaintext cleanup in any external database, and high-entropy production coordinator secret before a real pilot.

## Realistic remaining implementation estimate

For a **synthetic local prototype**, estimate **4 focused implementation/verification tasks**, not elapsed hours:

1. Atomic/recoverable patient signup + initial request and failure-path regression.
2. Verify/fix ownership on patient history and appointment APIs, with cross-account tests.
3. Ground patient clinical history and empty/error states; remove sample data presented as personal records.
4. Browser acceptance for account switching and complete donor/patient/coordinator journeys; fix only observed failures.

Production/multi-instance readiness is additional: shared opt-out/webhook state, durable dispatch idempotency, provider/security operations, clinical workflow validation and broader persistence/failure testing. No completion estimate for that wider scope is claimed.

## Proposed final acceptance test

Use synthetic accounts/records only, local MongoDB `rakshai_durability_test`, mocked notifications, and no external services:

1. Start MongoDB and the Next.js HTTP server with command-scoped database selection; assert exact DB name and Mongo mode before writes.
2. Register a synthetic patient and create the initial request; inject a request-write failure on a separate synthetic attempt and verify atomic/recoverable state plus truthful HTTP/UI outcome.
3. Sign in as two synthetic patients; verify patient lists, history, appointments, matches and requests cannot cross-read. Verify credential fields are absent.
4. Verify patient dashboard shows only persisted synthetic history or honest empty/unavailable states.
5. Create a synthetic donor/appointment; exercise donor profile and confirmation with ownership checks. Confirm no donation history is fabricated.
6. As coordinator, review request, generate candidates, preserve High antigen risk, approve outreach, observe mock-only delivery, process synthetic response, and complete/cancel/escalate without claiming transfusion occurred.
7. Switch patient/donor/coordinator accounts in a browser; verify cookies, local/session state and visible identity/history are correctly cleared/reloaded.
8. Stop/restart the **full Next.js HTTP server** while Mongo remains running; reread exact records/relationships through HTTP. Safely inject Mongo unavailability against only the isolated test DB and confirm honest failure/no false success.
9. Run targeted persistence, auth/security, patient authorization, donor, webhook and coordination suites plus the full Node suite; report actual counts/skips. No real messages, DB resets, or external deployment.

## Final recommendation

**NOT READY** for final acceptance yet. The final Mongo result is accepted for its precise synthetic application-persistence paths, but patient signup/request partial writes and other ownership/history/account-switch acceptance gaps remain. Full HTTP server restart and live Mongo failure injection remain explicitly untested; these are verification gaps, not evidence of failure.

## Post-remediation status update — 2026-11-26

This section supersedes the stale status assertions above for the four scopes implemented in the final mandatory remediation pass. Historical findings and previous reported test totals are retained as history.

| Mandatory scope | Current status | Verified evidence and limitation |
|---|---|---|
| Signup plus initial request reliability | **IMPLEMENTED_NOT_FULLY_VERIFIED** | `app/api/blood/request/route.ts` uses a pending patient state and stable patient/request identifiers with retry recovery; no success response is returned until the request write is acknowledged. `tests/test_patient_request_authorization.mjs` injects failure at the boundary and verifies response/state/retry idempotency. This uses the Node test adapter; Mongo transaction support was not verified or assumed. |
| Patient history / appointment ownership | **IMPLEMENTED_NOT_FULLY_VERIFIED** | History, listing, and confirmation routes authenticate and bind patient/donor actors to their session; coordinator access remains. New `tests/test_final_mandatory_authorization.mjs` exercises two synthetic patients and donors, cross-ID attempts, own results, and coordinator access. Browser and full Next HTTP server behavior remain untested. |
| Truthful donor/patient/ML data | **IMPLEMENTED_NOT_FULLY_VERIFIED** | Null/unknown donor attributes remain unknown; absent ML features produce 422; matching skips missing evidence; sample patient health history and donor fabricated impact/assignment/badges/community views were removed or replaced with unavailable states. Regression tests include new donor null data and missing ML feature handling. No rendered browser QA was run. |
| Browser account-switch isolation | **BLOCKING** | Cache bypass, local state clearing, stale-load invalidation, signout storage clearing, and persisted-page reload protections are in source. No browser testing framework is configured in `package.json`/`tests`, so the requested patient A→B, donor A→B, coordinator, history/back-navigation, and stale-request observations were not executed. |

### Remediation verification recorded

Targeted command (synthetic test adapter, unavailable local Mongo URI):

```powershell
$env:MONGODB_URI='mongodb://127.0.0.1:1/rakshai_test_unavailable?serverSelectionTimeoutMS=200'
node --experimental-strip-types --test --test-reporter=tap tests/test_final_mandatory_authorization.mjs tests/test_patient_request_authorization.mjs tests/test_phase1_security.mjs tests/test_phase2_workflow.mjs tests/test_coordination_api_routes.mjs tests/test_donor_coordination_workflow.mjs tests/test_inbound_webhooks.mjs tests/test_persistence_reliability.mjs
```

**68 passed, 0 failed, 0 skipped.**

Full suite command:

```powershell
$env:MONGODB_URI='mongodb://127.0.0.1:1/rakshai_test_unavailable?serverSelectionTimeoutMS=200'
$tests = Get-ChildItem tests -Filter '*.mjs' | ForEach-Object { "tests/$($_.Name)" }
node --experimental-strip-types --test --test-reporter=tap $tests
```

**107 passed, 0 failed, 0 skipped.** No MongoDB writes were made; `rakshai_durability_test` was not touched. These results do not establish live DB persistence or browser correctness. `git diff --check` still reports whitespace/EOF findings elsewhere in this broadly modified checkout.

### Updated finite blockers and recommendation

The previously listed blockers 1–3 now have tested route/source implementations and are no longer confirmed unresolved defects; their live Mongo/Next/browser limitations remain verification gaps. The finite mandatory blocker is **browser account-switch acceptance**. Therefore the recommendation remains **NOT READY for final acceptance** until browser switching and stale-data/back-navigation checks genuinely run. The previously recommended task list above is historical; the next action is to run that targeted browser acceptance using existing project browser tooling if/when made available. No new tooling was installed.

## Account/session isolation implementation update — 2026-11-26

This update supplements the prior final-remediation snapshot. `lib/auth.ts` now checks persistent session revocations; login routes revoke any prior cookie session and clear cookies on failure; signout records token-hash revocations. Protected layouts and `/api/auth/me` derive identity from the server session. Client state clearing, no-store behavior, stale-request guards, and role-switch handling are implemented in the shared session helpers and dashboards. Synthetic Node tests cover the nine patient/donor/coordinator role transition pairs.

Current code status for account-switch protections: **IMPLEMENTED_NOT_FULLY_VERIFIED**. Current final-acceptance status for browser account switching remains **BLOCKING / NOT_TESTED**: no browser flow ran, so visible identity/history after real navigation, back/forward cache behavior, multi-tab timing, and delayed rendered responses remain unverified. This distinction supersedes any implication that the earlier 107-test result covered the newer account/session implementation.

Latest reported session-isolation regression run: **72 passed, 0 failed, 0 skipped**. Latest reported full Node suite: **111 passed, 0 failed, 0 skipped**. Both used the Node test adapter and a command-scoped unavailable Mongo URI; they did not access MongoDB or verify persistent revocation against a live database. `rakshai_durability_test` was not touched. TypeScript validation exited 2 with 189 diagnostics due to unavailable/incomplete framework/UI module typings and existing `.ts` import configuration; `next build` exited 1 before startup because `next/dist/server/require-hook` is missing. No browser acceptance result is claimed.

**Readiness remains NOT READY.** The single next acceptance task is a synthetic patient/donor/coordinator browser account-switch flow, including back navigation and stale request completion, using existing runnable browser tooling. No additional implementation or tooling installation is included in this status update.

## Prompt 2 addendum — build and remote ML status (2026-11-26)

The preceding audit and status entries are retained as historical snapshots. The current Prompt 2 evidence is in `RAKSHAI_PROMPT_2_BUILD_REPAIR_AND_REMOTE_ML_DEPLOYMENT_HANDOFF.md`.

- **TypeScript / Next.js build — VERIFIED.** `node node_modules/typescript/bin/tsc --noEmit --pretty false` exited 0 with 0 diagnostics. `node node_modules/next/dist/bin/next build --webpack` exited 0, completed the build's TypeScript phase, and generated 53/53 static pages.
- **Local ML API surface — IMPLEMENTED_NOT_FULLY_VERIFIED.** Existing artifact loading and the minimal health/metadata/prediction FastAPI app are covered by synthetic `TestClient` tests. Python model/API/RAG test run: 30 passed, 0 failed, 0 skipped. This is local model execution, not remote deployment.
- **Remote ML deployment and app-to-host communication — BLOCKING / NOT_TESTED.** Render blueprint and server-side client configuration are prepared, but there is no Render service URL, CLI, token, or ML endpoint environment configuration. No remote service or prediction request was verified.
- **ML-01 central donor ranking — NOT_IMPLEMENTED.** The predictor remains separate from the deterministic coordination ranking in `lib/coordination/engine.ts`; this is Prompt 3 scope.
- Full Node suite after mocked endpoint test setup corrections: 114 passed, 0 failed, 0 skipped, with a command-scoped unavailable Mongo URI. Neither `raksha` nor `rakshai_durability_test` was accessed.

**Readiness remains NOT READY. Prompt 3 should wait until a free remote service is deployed and the app-to-host checks pass.**

## Prompt 3 verification addendum — 2026-11-27

This addendum updates ML-01 based on the implementation and evidence recorded in `RAKSHAI_PROMPT_3_ML_MATCHING_INTEGRATION_HANDOFF.md`; earlier audit history above is retained. The historical statement that ML-01 was not implemented describes the prior snapshot.

- **ML-01 central coordinator candidate ordering: IMPLEMENTED_NOT_FULLY_VERIFIED.** `CoordinationEngine.generateMatches` invokes the server-side donor-status client only after the existing deterministic eligibility/compatibility gates and shortlist selection. Valid predictions can reorder only that shortlist. Missing/incomplete persisted model inputs or any invalid/unavailable prediction preserve deterministic ordering and set an unavailable status. Tests and TypeScript/build checks passed as recorded in the Prompt 3 handoff.
- **Live application-to-Render inference: NOT_TESTED.** Public Render `/health` and `/model/info` GETs were reported HTTP 200 in the preceding live-endpoint task. Local `FASTAPI_BACKEND_URL` and `RAKSHAI_ML_API_KEY` were absent during Prompt 3, so no live prediction was made. Automated inference integration tests use mocks.
- **Scope limitation:** patient search's `/api/match` path and the patient dashboard's `/api/patient/[patientId]/matches` path remain distinct and unchanged. ML integration is only claimed for the canonical coordinator lifecycle.
- **Coordinator status UI rendering: NOT_TESTED.** Node source/route tests and build do not establish browser rendering or account/session behavior.

The single next verification task is a synthetic coordinator matching run with the Render base URL and API key configured only in the server environment, observing either validated ML ordering or explicit deterministic fallback. Do not treat public health/metadata GETs as proof that prediction or the app-to-service path works.

## Prompt 4 follow-up — patient clinical history — 2026-11-27

This addendum supersedes earlier patient-history/sample-data and patient-ID route observations above where current source/tests now provide newer evidence. Historical text is retained.

| Area | Current status | Updated evidence and limits |
|---|---|---|
| Patient history API and persistence wiring | **IMPLEMENTED_NOT_FULLY_VERIFIED** | `app/api/patient/[patientId]/history/route.ts` reads patient-owned history and embedded Hb entries through `getPersistentDb()`, and coordinator-only POST inserts a patient-associated transfusion record with source/verification metadata. API tests cover ownership, empty/null values, invalid input, failure responses, and fresh-handle visibility using the in-process Node test adapter. Prompt 4 did not run the new endpoint against Mongo or test process-restart recovery. |
| Patient profile API | **IMPLEMENTED_NOT_FULLY_VERIFIED** | `app/api/patient/[patientId]/route.ts` now authenticates, binds patient reads to session identity, permits coordinator access, filters credential fields, and returns private/no-store headers. Synthetic route test passes; no browser/HTTP server test. |
| Transfusion sample endpoint | **VERIFIED** for tested donor route contract | `app/api/transfusions/route.ts` no longer seeds sample records; donor identity is session-bound and projection omits patient ID, Hb values and reaction. Synthetic donor projection/redaction test passes. Donor profile/history consumers were narrowed to donor-safe projections. |
| Dashboard clinical history | **IMPLEMENTED_NOT_FULLY_VERIFIED** | Patient dashboard reads persisted API records; loading, empty and unavailable states differ; missing values remain not recorded; fabricated passport/clinical claims and sample Hb/transfusion values were removed. Source/API tests pass, but rendered browser behavior is untested. |
| Patient search and matching clinical inputs | **IMPLEMENTED_NOT_FULLY_VERIFIED** | Search now starts diagnosis/transfusion count blank and labels optional inputs self-reported. Signup Hb remains explicitly unverified with no invented measurement date. Complications no longer masquerade as antibodies; unknown antibody history blocks candidate generation; patient matching does not substitute donor count/complications into clinical fields. Phase 2 and Prompt 3 regression tests pass. |
| Clinical truth/validation | **PARTIALLY_WORKING** | Unknown values remain unknown and unverified records are labeled accordingly. No real clinical records, blood-bank validation, or clinical qualification were performed. |
| Prompt 4 regression/build verification | **PARTIALLY_WORKING** | Targeted set: 80/80 Node tests passed; full set: 132/132 passed; `tsc --noEmit` exited 0. Next Turbopack build failed in worker startup on CSS/PostCSS; Webpack build was blocked by `EPERM` creating output below existing `.next` directory. Neither build is claimed successful. No browser test ran. |

Prompt 4 tests used the synthetic Node test adapter with a command-scoped unavailable Mongo URI. They did not access or modify `rakshai_durability_test`. Prompt 4 did not test Mongo durability for history records, full Next.js restart, browser rendering/account switching, or live Render prediction. See `RAKSHAI_PROMPT_4_PATIENT_CLINICAL_HISTORY_HANDOFF.md` for exact commands and file list.

**Prompt 4 assessment:** scoped implementation is complete, but **NOT READY** to claim fully verified clinical-history persistence or final product acceptance until build and relevant live/browser verification limitations are resolved.


