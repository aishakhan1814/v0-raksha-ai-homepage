# RakshAI Test Failure Investigation

**Date:** 2026-11-26 (Asia/Calcutta)  
**Scope:** Investigate the 19 reported Node test failures after Prompt 2. No application code, tests, databases, or project data were intentionally edited or deleted. No real notifications were sent.

## Summary

- Full suite rerun: `node --experimental-strip-types --test --test-reporter=tap tests/*.mjs` — **87 total, 68 passed, 19 failed, 0 skipped**; exit code 1; duration 9289.7882 ms.
- The 19 failures are 10 donor coordination workflow cases and 9 inbound webhook cases. With the opt-out JSON copied to isolated temporary working directories, those files reproduced **10/16** and **9/20** failures with detailed diagnostics. With empty temporary data directories, they passed **16/16** and **20/20**.
- Targeted patient authorization / Phase 2 / coordination API suite rerun: **14 passed, 0 failed, 0 skipped**.
- These are pre-existing failures: the prior Phase 2 handoff records the same 19 failure groups before Prompt 2, then at 84 total / 65 passed / 19 failed. Current run adds three passing Prompt 2 tests; failure count and failure groups did not increase.
- Root cause confirmed: tests use `process.cwd()/data` for persistent opt-out state. `data/donor_opt_outs.json` contains the synthetic fixture opt-out for `DNR-HYD-001` and `+919876543210`. That phone number is also assigned to `DNR-B-001` in another synthetic suite. Matching correctly excludes both by different matching keys (DNR-HYD-001 donor ID; DNR-B-001 colliding phone). Their downstream tests then fail because they select a candidate that was filtered out.
- Test isolation is **UNRELIABLE** across runs sharing the project CWD: new store instances reload ignored JSON files, and opt-out test writes persist. Clean-CWD isolation succeeds. Shared process memory is not the cross-run cause; the persistent JSON is.

## Full-suite output and reproduction commands

The first full-suite TAP run reported the exact aggregate above and listed all failing test names below. To obtain assertion diagnostics without modifying project JSON, the suites were rerun with the current opt-out file copied into separate temporary working directories:

- Donor diagnostics: `node --experimental-strip-types --test --test-reporter=spec C:\Users\Alfalima\Downloads\RAKSHAAI\tests\test_donor_coordination_workflow.mjs` from a temp CWD containing a copy of `data/donor_opt_outs.json` — **16 tests; 6 pass, 10 fail, 0 skipped**.
- Webhook diagnostics: same command with `tests\test_inbound_webhooks.mjs`, in a separate temp CWD with a copy of the same JSON — **20 tests; 11 pass, 9 fail, 0 skipped**.
- Isolation control: those same commands from fresh empty temp CWDs — donor **16 pass, 0 fail**; webhook **20 pass, 0 fail**.
- Targeted authorization regression: `node --experimental-strip-types --test --test-reporter=spec tests/test_patient_request_authorization.mjs tests/test_phase2_workflow.mjs tests/test_coordination_api_routes.mjs` — **14 tests, 14 pass, 0 fail, 0 skipped**.

The exact failing diagnostics in the opt-out reproduction were either (a) assertion `Expected B+ donor DNR-B-001` with actual `false`, expected `true`, or (b) `Selected donor ID '…' is not among the evaluated candidates for this request`, thrown at `lib/coordination/engine.ts:388:15`. The webhook errors arise in setup before the webhook behavior under test executes. `node --experimental-strip-types` emitted a non-fatal `MODULE_TYPELESS_PACKAGE_JSON` warning for TypeScript modules. The Phase 2 test also emitted `ENOTFOUND raksha-model-api.onrender.com` and exercised its local fallback; the targeted suite still passed.

## Individual failures

“Related to Prompt 2” means caused by the patient identity/ownership implementation. All are assessed **No**: Prompt 2 did not change the matching engine, opt-out store, donor fixtures, webhook code, or these failing tests. The prior 84-test report already contained these exact 19 failures.

| # | Test (file and test line) | Expected | Actual / failure | Root cause | Prompt 2 related? |
|---|---|---|---|---|---|
| 1 | `3. Deterministic matching generates compatible candidates and filters ineligible donors` (`tests/test_donor_coordination_workflow.mjs:150`; assertion :171) | Candidate list includes `DNR-B-001` | Assertion failed: actual `false`, expected `true` | Its fixture phone `+919876543210` matches the persisted opt-out phone, despite its donor ID not being opted out. | No |
| 2 | `6. Coordinator approval workflow validates compatible selections` (same file :229) | Approve selected `DNR-B-001` | `Selected donor ID 'DNR-B-001' is not among the evaluated candidates` (`engine.ts:388:15`; test call :238) | Candidate filtered by phone opt-out. | No |
| 3 | `8. Notification delivery dispatches via adapter and tracks delivery status` (same file :265) | Approve/outreach to `DNR-B-001` | Same selected-donor error (`engine.ts:388:15`; call :273) | Candidate filtered by phone opt-out; notification assertions are not reached. | No |
| 4 | `9. Duplicate notification prevention and idempotency enforcement` (same file :284) | Approve `DNR-B-001`, then test idempotency | Same selected-donor error (`engine.ts:388:15`; call :292) | Candidate filtered by phone opt-out; idempotency assertions are not reached. | No |
| 5 | `10. Notification retry policy executes on transient gateway failure and succeeds` (same file :304) | Approve `DNR-B-001`, exercise retry | Same selected-donor error (`engine.ts:388:15`; call :321) | Candidate filtered by phone opt-out; retry behavior is not reached. | No |
| 6 | `11. Donor acceptance records status and transitions to ACCEPTED_FULFILLED` (same file :329) | Approve `DNR-B-001`, then accept | Same selected-donor error (`engine.ts:388:15`; call :337) | Candidate filtered by phone opt-out; acceptance behavior is not reached. | No |
| 7 | `12. Donor decline records status and maintains pending fulfillment` (same file :349) | Approve selected `DNR-B-001` and `DNR-O-002` | Same selected-donor error for `DNR-B-001` (`engine.ts:388:15`; call :357) | Candidate filtered by phone opt-out; decline behavior is not reached. | No |
| 8 | `13. Timeout handling and automatic escalation when donors do not respond in time` (same file :366) | Approve `DNR-B-001`, then timeout/escalate | Same selected-donor error (`engine.ts:388:15`; call :374) | Candidate filtered by phone opt-out; timeout behavior is not reached. | No |
| 9 | `14. Request completion and cancellation enforce valid state machine transitions` (same file :392) | Approve `DNR-B-001`, exercise transitions | Same selected-donor error (`engine.ts:388:15`; call :400) | Candidate filtered by phone opt-out; transition assertions are not reached. | No |
| 10 | `15. Audit trail completeness and donor PII masking in notification logs` (same file :425) | Approve `DNR-B-001`, inspect audit/PII behavior | Same selected-donor error (`engine.ts:388:15`; call :433) | Candidate filtered by phone opt-out; audit assertions are not reached. | No |
| 11 | `4. Valid Inbound SMS Acceptance: updates state, candidate status, and audit log` (`tests/test_inbound_webhooks.mjs:206`) | Setup outreach for `DNR-HYD-001`, process acceptance | `Selected donor ID 'DNR-HYD-001' is not among the evaluated candidates` (`engine.ts:388:15`, via setup :94) | This donor ID itself is in the persisted opt-out record; setup fails before inbound SMS handling. | No |
| 12 | `5. Valid Inbound WhatsApp Acceptance (Meta format): updates candidate status and channel` (same file :252) | Setup outreach and process WhatsApp acceptance | Same selected-donor error via setup :94; test call :254 | Donor ID opt-out; webhook handling is not reached. | No |
| 13 | `6. Donor Rejection: records DECLINED and maintains fulfillment requirement` (same file :301) | Setup outreach and process rejection | Same selected-donor error via setup :94; call :303 | Donor ID opt-out; rejection handling is not reached. | No |
| 14 | `7. Invalid Message Content: returns UNKNOWN with clarification reply` (same file :334) | Setup outreach and test unknown intent | Same selected-donor error via setup :94; call :336 | Donor ID opt-out; invalid-message handling is not reached. | No |
| 15 | `9. Duplicate Provider Message ID: deduplicated without double processing` (same file :391) | Setup outreach, process duplicate message ID | Same selected-donor error via setup :94; call :393 | Donor ID opt-out; dedup behavior is not reached. | No |
| 16 | `11. Strict Outreach Verification: Rejects response if sender has no outreach record` (same file :453) | Approve intended donor and verify outreach rejection | Same selected-donor error (`engine.ts:388:15`; direct approval :468) | Donor ID opt-out; verification behavior is not reached. | No |
| 17 | `12. Idempotent Concurrent Responses: Second response from same donor is ignored` (same file :495) | Setup outreach and test repeated responses | Same selected-donor error via setup :94; call :497 | Donor ID opt-out; response concurrency is not reached. | No |
| 18 | `15. Dashboard Webhook Metrics: verifies tracking of inboundResponses, invalidCount, and lastResponseAt` (same file :605) | Setup outreach, process response, verify metrics | Same selected-donor error via setup :94; call :607 | Donor ID opt-out; metrics path is not reached. | No |
| 19 | `17. Donor Opt-Out Workflow: records opt-out, un-schedules donor, and replies with confirmation` (same file :683) | Setup outreach, then process STOP and confirm | Same selected-donor error via setup :94; call :685 | Existing opt-out blocks setup before the test can exercise STOP. | No |

## Why the two donor IDs are excluded differently

`CoordinationStore` constructs its file paths from `process.cwd()` and loads `data/donor_opt_outs.json` when instantiated (`lib/coordination/store.ts:22–43`). Loaded records are indexed by both donor ID and normalized phone. `isDonorOptedOut` checks donor ID and the candidate phone (`store.ts:283–320`); `CoordinationEngine.generateMatches` applies this as a hard filter before ABO compatibility and other matching checks (`lib/coordination/engine.ts:248–253`).

- `DNR-HYD-001` is excluded because that exact donor ID is persisted as opted out. The inbound webhook synthetic fixture uses `DNR-HYD-001` with phone `+919876543210` (`tests/test_inbound_webhooks.mjs` harness around lines 40–70).
- `DNR-B-001` is excluded because its synthetic fixture phone `+919876543210` collides with the persisted opted-out phone. The record is keyed under `DNR-HYD-001`, so `DNR-B-001` itself is not the opted-out donor. Its fixture and candidate assertion are in `tests/test_donor_coordination_workflow.mjs` around lines 20–55 and 150–171.

Thus this is both shared fixture phone data and persistent state contamination, not one identical identity lookup. The donor suite alone reproduces its failures from a copied opt-out JSON; the webhook suite alone reproduces its failures from that same file. In a clean temp CWD both pass.

## Isolation, persistence, ordering, and side effects

- **Persistent JSON:** `CoordinationStore` reads opt-outs and webhook-dedup entries at construction. It writes opt-outs (`store.ts:258–280`) and webhook dedup (`store.ts:345–372`) below the current CWD `data/` directory. `data/` is ignored by Git (`.gitignore`). The project opt-out JSON was present with the synthetic `DNR-HYD-001`/`+919876543210` record; the full suite run wrote/updated this fixture state. The listed number is a synthetic fixture value, not live personal data.
- **In-memory stores:** each harness constructs a fresh `CoordinationStore`, and sets fresh donors. This does not clear persistent JSON. The module-level singleton exists for production consumers, but these failing tests instantiate stores directly. Shared memory alone does not explain cross-run failures.
- **Cleanup:** `CoordinationStore.clear()` deletes both JSON files, but the relevant failing test files do not call it. Calls to `WebhookDeduplicator.clear()` clear only that helper's in-memory cache, not the coordination store JSON. No safe cleanup was performed; project data was not deleted.
- **Test order:** full suite is launched with Node test runner across files. Per-file test order is serial as reported; the same failure groups also existed in the prior full-suite run, proving they are not only caused by the current run's order. The STOP test persists opt-out, but its test fails in setup before reaching STOP in the contaminated state. Running either suite in its own clean CWD passes.
- **Webhook side effects:** adapters are mocks; no real notifications were sent. Webhook test endpoints and in-process processing are exercised locally. Persistent webhook dedup can affect repeated IDs across executions, though it is not the cause of these 19 failures: failures occur during candidate setup/selection before webhook handling. Its persistence is an additional isolation risk.
- **Project data safety:** no JSON was removed or reset. To reproduce diagnostics, copies of the JSON were placed in fresh temporary directories; fresh-CWD controls wrote only under temp directories.

## Prompt 2 regression and history assessment

Prompt 2’s patient ownership/signup changes did not touch the matching engine/store or the failed test fixtures. The previous Phase 2 execution handoff recorded **84 total, 65 passed, 19 failed** before Prompt 2, with the same ten `DNR-B-001` donor cases and nine `DNR-HYD-001` webhook cases. The current suite is **87 total, 68 passed, 19 failed**. This indicates three added passing tests and no increase or change in the known failure set. Based on available evidence, all 19 are **PRE-EXISTING** and no Prompt 2 regression is indicated. Git status shows Prompt 2 files are uncommitted and the failing tests/store were not modified by that implementation; the earlier audit’s test totals provide the before/after comparison.

## Recommended corrective action

The next fix should be confined to test isolation and synthetic fixtures: assign distinct synthetic phone numbers to donors across test files and make opt-out/dedup persistence injectable or test-scoped so each test run uses an isolated temporary data directory (or explicit safe setup/teardown confined to the temp directory). Preserve production opt-out semantics and do not delete a shared project data file as part of routine tests. Add regression coverage that runs the affected files repeatedly and in the full suite with a clean, isolated store. This investigation did not implement that work.

## Limitations

- MongoDB availability and production persistence were not tested as part of this failure investigation.
- No browser, live messaging provider, live database, or clinical behavior was exercised.
- The reported clean-CWD test controls validate these two test files only, not every test’s external-state assumptions.


## Remediation follow-up — 2026-11-26

**Status: RESOLVED for automated Node test isolation.** The repository-level opt-out JSON was preserved. Investigation during implementation also confirmed that each store could consult the shared in-memory Mongo fallback, so isolated test stores must disable Mongo as well as use scoped JSON. `CoordinationStore` accepts optional `dataDir` and `useMongo` settings for explicit isolated test scope; without options, it retains the existing CWD `data/` and Mongo behavior. Route tests that use the global engine install a per-test engine with an explicit data directory and reset it during `afterEach`. Test harnesses use a unique OS temporary directory per test and remove it in `afterEach`, including after assertion failures. Coordination fixture stores disable Mongo access so the test Mongo in-memory fallback cannot leak opt-outs between tests. The donor workflow fixture `DNR-B-001` now has a unique synthetic phone. Webhook test processors use per-test `WebhookDeduplicator` and `WebhookRateLimiter`; webhook dedup can be pointed to an explicit file, and disk loading is lazy so merely importing the module does not read a shared dedup file.

Regression coverage proves: opt-outs from one test scope do not enter another scope; same-scope opt-out survives a store recreation; the opted-out donor is excluded while a distinct donor remains a candidate. All affected suites passed independently and in the full suite.

Exact verification:

- `node --experimental-strip-types --test --test-reporter=spec tests/test_donor_coordination_workflow.mjs` — **16 passed, 0 failed, 0 skipped**.
- `node --experimental-strip-types --test --test-reporter=spec tests/test_inbound_webhooks.mjs` — **20 passed, 0 failed, 0 skipped**.
- `node --experimental-strip-types --test --test-reporter=spec tests/test_patient_request_authorization.mjs` — **3 passed, 0 failed, 0 skipped**.
- `node --experimental-strip-types --test --test-reporter=spec tests/test_phase1_security.mjs` — **6 passed, 0 failed, 0 skipped**.
- `node --experimental-strip-types --test --test-reporter=spec tests/test_phase2_workflow.mjs tests/test_coordination_api_routes.mjs` — **11 passed, 0 failed, 0 skipped**.
- `node --experimental-strip-types --test --test-reporter=spec tests/test_coordination_store_isolation.mjs` — **2 passed, 0 failed, 0 skipped**.
- From the repository working directory, `node --experimental-strip-types --test --test-reporter=spec tests/*.mjs` — **89 passed, 0 failed, 0 skipped** (exit 0).

The Phase 2 scenario logged `ENOTFOUND raksha-model-api.onrender.com` and used its local fallback; this did not fail tests. Node emitted non-fatal `MODULE_TYPELESS_PACKAGE_JSON` warnings. No live integrations or messages were used. The existing ignored `data/donor_opt_outs.json` remained length 219 bytes with its pre-remediation modification time `2026-11-26 10:25:23 AM`.

Files changed for this remediation: `lib/coordination/store.ts`, `lib/coordination/webhooks/security.ts`, `lib/coordination/webhooks/processor.ts`, `tests/test_donor_coordination_workflow.mjs`, `tests/test_inbound_webhooks.mjs`, `tests/test_coordination_dashboard_ui.mjs`, `tests/test_coordination_api_routes.mjs`, `tests/test_patient_request_authorization.mjs`, `tests/test_phase2_workflow.mjs`, `lib/coordination/engine.ts`, and new `tests/test_coordination_store_isolation.mjs`. No unrelated application behavior was changed. MongoDB restart durability remains unverified and deferred.

## Follow-up: persistence reliability remediation (2026-11-26)

This follow-up is separate from the original 19-test isolation investigation. Test isolation remains covered by `tests/test_coordination_store_isolation.mjs` and the donor/webhook suites. The persistence task added `tests/test_persistence_reliability.mjs` and changed Mongo fallback and coordination-store behavior so failures are surfaced instead of silently returning memory-backed success.

Final repository-root verification:

- `node --experimental-strip-types --test --test-reporter=spec tests/test_persistence_reliability.mjs` — 6 passed, 0 failed, 0 skipped.
- `node --experimental-strip-types --test --test-reporter=tap tests/*.mjs` — 95 passed, 0 failed, 0 skipped; exit 0.
- Donor workflow 16/16, webhook 20/20, patient authorization 3/3, Phase 1 security 6/6, Phase 2 plus coordination API 11/11, coordination dashboard plus isolation 13/13.

These tests use synthetic data, fake providers, temporary storage, and an explicitly unreachable localhost endpoint. They do not verify connection to real MongoDB or restart recovery from a live database. `MONGODB_URI` was absent and local port 27017 was unreachable. The original 19 failures remain resolved by test isolation; the persistence implementation did not introduce a regression in the complete test suite. Full evidence is in `RAKSHAI_PERSISTENCE_RELIABILITY_HANDOFF.md`.


