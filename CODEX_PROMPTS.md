# RakshAI — Codex Prompt Pack

Use these prompts in order. Do not paste all of them at once.

## Prompt 1 — First session: inspect and produce the Phase 2 handoff (NO IMPLEMENTATION)

Read `AGENTS.md` and `CURRENT_STATE.md` first. I have already executed the Phase 2 implementation prompt in another coding agent. I have NOT yet executed its separate handoff/review prompt.

Your task is ONLY to inspect the current repository and available local evidence, verify what Phase 2 actually accomplished, and create the handoff documents. Do not restart Phase 2 implementation and do not modify application code.

### Inspect
1. Git status, current branch, recent commits, and uncommitted changes.
2. Existing `RAKSHAI_MASTER_AUDIT_HANDOFF.md`, `RAKSHAI_PHASE_1_SECURITY_HANDOFF.md`, `RAKSHAI_LOGICAL_AUDIT_HANDOFF.md`, any Phase 2 notes/logs, test reports, and relevant test files.
3. The current implementation for:
   - FLOW-01: `app/api/blood/request/route.ts`, `CoordinationEngine.createRequest`, shared request schema, persistence, matching/coordinator consumers.
   - FLOW-02: donor profile API, authenticated identity mapping, donor dashboard, removal of static `Ramesh R.` fallback, empty/null history states.
   - CLIN-01: alloimmunization risk mapping and preservation of High risk.
   - FLOW-03: Emergency SOS path, CRITICAL urgency, coordination engine, coordinator visibility, mock-only notification behavior.
   - DATA-01: logout endpoint, HTTP-only cookie clearing, client state/cache clearing, account switching.
4. Phase 1 security paths: password hashing/verification, donor/patient/coordinator authentication, patient record isolation, credential-field filtering.
5. Persistence implementation: MongoDB connection/configuration, in-memory fallback, JSON stores, production behavior, restart durability.
6. Relevant frontend components, API routes, data models, and tests. Follow each flow end-to-end rather than inspecting only one file.

### Verification
- Run appropriate existing tests if the environment allows.
- Record exact commands and actual pass/fail/skip counts.
- If a test cannot run, state why. Do not infer its result.
- Use synthetic data only. Do not send real messages or notifications.
- Do not deploy or provision services.

### Required output files
A. Create `RAKSHAI_PHASE_2_EXECUTION_HANDOFF.md` containing:
- Phase 2 scope and actual findings.
- Each of the five issues with status: WORKING / PARTIALLY WORKING / BROKEN / NOT IMPLEMENTED / MOCKED / NOT TESTED.
- Evidence, file paths, relevant functions/line numbers, tests, and runtime observations.
- Phase 1 security regression results.
- Persistence findings, including whether writes are durable or ephemeral.
- End-to-end workflow results.
- Exact test commands and counts.
- Remaining blockers and limitations.

B. Update `RAKSHAI_MASTER_AUDIT_HANDOFF.md` without deleting historical findings. Update issue statuses only where evidence supports doing so.

C. Create `RAKSHAI_NEXT_PHASE_RECOMMENDATIONS.md` ranking remaining work by priority. Separate mandatory prototype blockers from optional improvements. Do not start that work.

D. Update `CURRENT_STATE.md` with the verified current state, files changed, tests run, unresolved issues, and the single recommended next task.

### Final response
Summarize:
1. What was inspected.
2. Whether any application code was changed (expected answer: no).
3. Phase 2 issue statuses.
4. Exact test results.
5. Persistence status.
6. Security regression status.
7. Files created/updated.
8. Remaining blockers.
9. Recommended next task.

Strictly do not invent metrics, tests, or completion claims.

## Prompt 2 — Fix the next verified blocker (use only after reviewing Prompt 1 results)

Read `AGENTS.md`, `CURRENT_STATE.md`, `RAKSHAI_MASTER_AUDIT_HANDOFF.md`, and `RAKSHAI_NEXT_PHASE_RECOMMENDATIONS.md`.

Select ONLY the highest-priority unresolved issue that blocks a safe end-to-end prototype. Before editing:
- Explain the observed defect with exact code evidence.
- State acceptance criteria and tests.
- Identify affected files and risks.

Then implement the smallest complete fix. Add regression tests. Run targeted tests and relevant broader tests. Do not fix unrelated issues in the same task. Do not deploy, use paid services, or send real notifications. Update the handoff and `CURRENT_STATE.md` with exact results. Stop and report; do not automatically proceed to another issue.

## Prompt 3 — Full prototype readiness audit (after priority fixes)

Read all project instructions and current handoffs. Audit RakshAI as an end-to-end prototype, not as a collection of UI pages.

Trace and test these journeys with synthetic accounts:
1. Donor registration → sign-in → own profile → availability → matching → coordinator review → donor response → donation outcome/history.
2. Patient request → validation → persistence → matching → coordinator review → donor outreach approval → response tracking → fulfilment/cancellation.
3. Coordinator sign-in → authorized dashboard → real persisted requests → review → outreach → response monitoring → completion verification.
4. Cross-user isolation and role authorization for every relevant API.
5. Empty/null states for a newly registered donor and patient; no fabricated history or identity.
6. ML assessment integration and explicit experimental/non-clinical labeling.
7. RAG retrieval, citation grounding, abstention, and whether retrieved context actually reaches the generation step.
8. Matching constraints, duplicate prevention, opt-out handling, and human clinical review.
9. Notification provider behavior, idempotency, webhook verification, and mock-vs-live status.
10. Persistence across process restart and database unavailability.

For every UI action, identify the frontend handler, API request, backend validation/authentication, persistence operation, downstream effect, and test. Mark each as WORKING / PARTIALLY WORKING / BROKEN / NOT IMPLEMENTED / MOCKED / NOT TESTED.

Run tests using synthetic data only. Do not send real notifications, deploy, or provision paid services.

Create `RAKSHAI_PROTOTYPE_READINESS_REPORT.md` and update `CURRENT_STATE.md`. Give an evidence-backed list of remaining blockers. Do not claim clinical validation. Do not begin unrelated feature work.

## Prompt 4 — Release candidate verification (only after blockers are fixed)

Prepare a local, reproducible release-candidate verification:
- Document prerequisites and exact local startup commands.
- Verify environment variables without exposing secret values.
- Verify frontend and backend startup.
- Run migrations/initialization only if the existing project requires them; do not invent migrations.
- Run the complete automated test suite.
- Run synthetic end-to-end smoke tests.
- Verify persistence and restart behavior.
- Verify no real messaging provider is activated.
- Verify build/typecheck/lint commands that actually exist in package scripts.
- Record known limitations and manual coordinator/clinical review steps.

Do not deploy. Create `RAKSHAI_RELEASE_CANDIDATE_HANDOFF.md`, update `CURRENT_STATE.md`, and report exact evidence. The prototype is ready only if all mandatory acceptance criteria pass; otherwise state NOT READY and list blockers.
