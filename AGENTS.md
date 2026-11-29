# RakshAI — Agent Instructions

## Mission
Help complete RakshAI as a reliable, demonstrable, end-to-end blood-donation coordination prototype. Work from the existing codebase. Do not rebuild, redesign, or replace working components without evidence and a clear reason.

## Source of truth
1. The checked-out repository and its current code are authoritative for implementation.
2. Existing audit and handoff documents are authoritative records of previously reported findings, but their claims must be verified against code and test evidence before being treated as current.
3. `CURRENT_STATE.md` is the current-session handoff. Update it at the end of every substantial task.
4. Git history is useful evidence. Never discard or overwrite earlier audit history.

If a referenced document is absent, report that it is absent. Do not invent its contents.

## Mandatory working rules
- Inspect before changing. Map the relevant code paths, data models, API routes, frontend consumers, persistence layer, tests, and configuration first.
- Do not assume a feature works because a UI exists or code was added. Verify the complete path: user action → frontend request → backend authorization/validation → persistence → downstream consumer/UI → tests.
- Distinguish implementation from runtime verification.
- Never invent, estimate, round, or fabricate metrics, test results, users, records, dates, histories, eligibility, donation frequency, or integration status.
- Use explicit statuses: WORKING, PARTIALLY WORKING, BROKEN, NOT IMPLEMENTED, MOCKED, NOT TESTED.
- For every issue, record evidence: exact file paths, relevant functions/lines where available, commands run, actual output, and test results.
- Preserve existing audit documents. Append/update status carefully; do not erase historical findings.
- Make focused changes. Avoid unrelated refactors, new features, cosmetic changes, and unnecessary dependencies.
- Before editing, explain the intended change and affected files in the task report. After editing, show the diff summary and run relevant tests.
- Do not claim a test passed unless it was actually executed and passed. Report failures and skipped tests.
- Do not deploy, publish, provision cloud resources, incur charges, or enable paid services unless the user explicitly authorizes it.
- Do not send real SMS, WhatsApp, email, or push notifications during development/testing. Use mocks and synthetic test data.
- Never use real donor/patient personal data in tests. Do not expose secrets, passwords, API keys, tokens, or sensitive health information in logs or handoffs.
- Do not weaken authentication, authorization, validation, or clinical safeguards to make tests pass.
- Do not add fabricated fallback identities or hardcoded demo personas to production flows.
- Never describe an in-memory write as durable database persistence. Clearly identify ephemeral/mock storage and fail honestly where production persistence is required.

## RakshAI domain safeguards
- Donor inactivity is not the same as medical ineligibility.
- ML output is an experimental retrospective assessment, not a clinical decision or a guarantee of donor availability.
- Blood compatibility and donor suitability must not be represented as clinically validated unless qualified blood-bank validation has actually occurred.
- Preserve human/coordinator review for matching, eligibility, and fulfilment.
- Do not invent clinical thresholds or silently downgrade risk categories.
- A successful request submission must correspond to a real persisted request, not merely a frontend success message.
- Donor responses must be tied to the authenticated donor and the correct request.
- Respect STOP/opt-out state and prevent duplicate outreach.
- Enforce role-based access and record ownership on the server, not only in the UI.

## Required workflow for each task
1. Read `CURRENT_STATE.md` and relevant project documents.
2. Inspect the current implementation and Git status before editing.
3. Identify the precise acceptance criteria and risks.
4. Run the smallest relevant baseline tests before changes where practical.
5. Implement only the requested, justified changes.
6. Add/update tests for success, failure, authorization, isolation, empty/null states, and persistence as relevant.
7. Run targeted tests, then the broader available suite.
8. Report exact commands and exact results, including failures/skips.
9. Update `CURRENT_STATE.md` with verified facts, changed files, tests, unresolved items, and the next recommended task.
10. Do not begin the next phase unless requested.

## Handoff format
Every substantial task must end with:
- Objective and scope
- What was inspected
- What changed (or explicitly: no code changed)
- Files changed
- Tests run and exact outcomes
- Issues resolved / partially resolved / unresolved
- Mocked or unverified integrations
- Persistence and security implications
- Remaining risks
- Recommended next action
