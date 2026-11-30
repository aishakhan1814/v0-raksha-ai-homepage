# RakshAI Prompt 1 — Account Isolation Completion Handoff

**Date:** 2026-11-26 (Asia/Calcutta)  
**Scope:** Complete the implementation of server session revocation, account switching, private state clearing, stale-request protection, role isolation, and protected navigation for patient, donor, and coordinator sessions. No browser acceptance claim is made.

## Exact problems addressed

- The shared `AuthGate` treated `localStorage.raksha_user` as authentication and role authority.
- Sign-in failures could leave an earlier HTTP-only cookie active; logout only expired that cookie without invalidating a copied token server-side.
- Patient, donor, and coordinator dashboards could retain component state or accept delayed responses across transitions; coordinator requests were polled without a generation check.
- Client responses/pages had no common private `no-store` policy, and back-forward cache could restore a previous rendered dashboard.
- The global chat widget retained chat state and sent a client-provided user ID; the API accepted that ID when constructing account-specific context.
- Legacy admin login used a local sessionStorage flag and a hardcoded demo credential path in addition to the shared server session.
- A marketing registration component stored patient-identifying data in localStorage.

## Implementation changes

### Server session lifecycle and identity authority

- `lib/auth.ts` issues JWTs with unique `jti` and `iat`, verifies expiration, hashes each presented token, and checks persistent `revoked_sessions` before treating a token as authenticated. Logout stores only the token hash, identity/role metadata and expiry; the raw token is not persisted. The token hash is used as Mongo `_id` for idempotent unique revocation. Revocation-storage errors fail closed.
- `app/api/auth/signout/route.ts` revokes the cookie session (and any distinct bearer token), expires the HTTP-only cookie, and returns 503 if server-side invalidation cannot be confirmed. `app/api/auth/session/route.ts` delegates to the same behavior.
- `app/api/auth/signin/route.ts` and `app/api/auth/login/route.ts` revoke the previous cookie session before parsing/authenticating the new account. Failure responses expire the cookie; successful responses issue a fresh HTTP-only cookie using the shared helper. Unsupported role values are rejected. Donor login no longer returns the session token in JSON.
- `app/api/auth/me/route.ts` uses the same session/revocation verifier and returns `Cache-Control: private, no-store`; stale/invalid cookies are expired.
- `app/console/layout.tsx`, `app/admin/layout.tsx`, `app/dashboard/patient/layout.tsx`, and `app/dashboard/donor/layout.tsx` verify the signed, non-revoked server session and role before rendering. Coordinator access remains limited to coordinator sessions.
- `components/raksha/auth-gate.tsx` now obtains identity and role from `/api/auth/me`. It never trusts localStorage for authorization, hides protected children while rechecking, redirects on role mismatch/expiry, revalidates on focus/pageshow, and responds to same-tab and cross-tab account-change signals.

### Logout, cache and asynchronous work

- New `lib/client-session.ts` clears only account-scoped browser storage (including legacy identity and patient registration keys), preserving public preferences such as language. It broadcasts account changes with a storage event and `BroadcastChannel`; logout signals an immediate private-state clear, then refreshes server identity after the signout response.
- Shared navbar, patient/donor dashboards, admin logout, and login/signup entry paths use this lifecycle. Login and signup clear the existing browser session before creating/switching to another account. Identity is not written back to localStorage.
- Patient and donor dashboard effects clear state before loading. Patient requests use `AbortController`; donor requests use a generation guard; the coordinator console uses abort plus generation checks, no-store fetches, and handles 401/403 by leaving the protected view.
- `components/raksha/chat-widget.tsx` clears messages and aborts pending chat requests on account transitions, then guards responses by generation. `app/api/chat/route.ts` derives the account from `verifyAuth(request)`, rejects invalid supplied sessions, ignores caller-supplied user IDs, and does not use the demo donor fallback for personal queries.
- `next.config.mjs` adds `private, no-store, max-age=0, must-revalidate`, `Pragma: no-cache`, and `Vary: Cookie` for API and protected page routes.
- `AuthGate` hides the document on pagehide and reloads restored bfcache pages before displaying them. Dashboard server layouts and no-store route headers make direct navigation/reloads reauthenticate server-side.
- `components/raksha/patients/registration-form-section.tsx` no longer persists submitted patient details in browser storage.
- `app/admin/page.tsx` no longer grants a local demo administrator credential/session; it relies on the shared coordinator session established by the protected server layout.

## Role and ownership regression coverage

New `tests/test_session_isolation.mjs` creates synthetic patient, donor, and coordinator accounts. It verifies login rotation and revocation, failed login invalidation, signout, no-store identity response, and all nine role-to-role pairs (including same-role switches between two separate synthetic accounts).

Existing `tests/test_final_mandatory_authorization.mjs` covers two synthetic patients and donors, patient history tampering, appointment-list ownership, confirmation tampering, and coordinator access. Existing patient authorization and Phase 1 security tests remain in the run.

## Verification

Tests ran from the repository root with an unavailable command-scoped Mongo URI so the Node test adapter was used. No MongoDB service was contacted or written; the existing `rakshai_durability_test` database and its records were not modified. No real notification was sent.

### Targeted suites

```powershell
$env:MONGODB_URI='mongodb://127.0.0.1:1/rakshai_test_unavailable?serverSelectionTimeoutMS=200'
node --experimental-strip-types --test --test-reporter=tap tests/test_session_isolation.mjs tests/test_final_mandatory_authorization.mjs tests/test_patient_request_authorization.mjs tests/test_phase1_security.mjs tests/test_phase2_workflow.mjs tests/test_coordination_api_routes.mjs tests/test_donor_coordination_workflow.mjs tests/test_inbound_webhooks.mjs tests/test_persistence_reliability.mjs
```

**72 passed, 0 failed, 0 skipped; exit 0.** This includes all nine role-pair login transitions.

### Full Node suite

```powershell
$env:MONGODB_URI='mongodb://127.0.0.1:1/rakshai_test_unavailable?serverSelectionTimeoutMS=200'
$tests = Get-ChildItem tests -Filter '*.mjs' | ForEach-Object { "tests/$($_.Name)" }
node --experimental-strip-types --test --test-reporter=tap $tests
```

**111 passed, 0 failed, 0 skipped; exit 0.** One existing clinical fallback scenario logged the unavailable external matcher DNS and passed using its local fallback; this does not establish that the external ML service is available.

### Checks that could not verify the app build/browser

- Browser account switching was **not run**. The repository has no Playwright/Cypress/Puppeteer setup in its package manifest or tests, and no browser flow was exercised. Therefore visual leakage, browser timing, actual bfcache behavior, and rendered stale-response behavior remain **NOT TESTED**.
- `node node_modules/typescript/bin/tsc --noEmit --pretty false` exited 2 with **189 TypeScript diagnostics**. The installed dependency tree is incomplete (`next/headers`, `next/navigation`, `next/server`, and `lucide-react` declarations were unavailable), and the checked-in `tsconfig.json` does not enable `allowImportingTsExtensions` despite existing `.ts` imports. This is not a passing typecheck.
- `node node_modules/next/dist/bin/next build` exited 1 before build startup because `node_modules/next/dist/server/require-hook` is missing. No Next.js HTTP server was started.

## Files changed for this pass

- `lib/auth.ts`
- `lib/client-session.ts` (new)
- `app/api/auth/login/route.ts`
- `app/api/auth/signin/route.ts`
- `app/api/auth/signout/route.ts`
- `app/api/auth/session/route.ts`
- `app/api/auth/me/route.ts`
- `app/api/chat/route.ts`
- `app/admin/layout.tsx`
- `app/admin/page.tsx`
- `app/console/layout.tsx`
- `app/console/page.tsx`
- `app/dashboard/patient/layout.tsx` (new)
- `app/dashboard/donor/layout.tsx` (new)
- `components/raksha/auth-gate.tsx`
- `components/raksha/navbar.tsx`
- `components/raksha/chat-widget.tsx`
- `components/raksha/patients/registration-form-section.tsx`
- `app/dashboard/patient/page.tsx`
- `app/dashboard/donor/page.tsx`
- `app/signin/page.tsx`
- `app/login/page.tsx`
- `app/register/patient/page.tsx`
- `app/register/donor/page.tsx`
- `next.config.mjs`
- `tests/test_session_isolation.mjs` (new)
- `tests/test_phase2_workflow.mjs`
- `CURRENT_STATE.md`
- `RAKSHAI_FINAL_GAP_REGISTER.md`
- `RAKSHAI_FINAL_MANDATORY_REMEDIATION_HANDOFF.md`
- This handoff.

The checkout already contained uncommitted changes before this task. No reset, checkout, cleanup of unrelated modifications, or destructive Git operation was used. Only the account/session scope and required handoff files were edited in this pass.

## Persistence/security implications and remaining limitations

- Session revocation now depends on persistent database availability. If it cannot be confirmed, `verifyAuth` fails closed and signout reports 503 while still expiring the browser cookie. In-memory test revocations are not durable and are not represented as production persistence.
- Account/API ownership and route authorization have Node route-level tests; no live Next.js server or production database test was run.
- Browser account switching, rendered stale requests, actual back/forward cache restoration, and multi-tab timing remain unverified due absent runnable browser tooling and incomplete Next.js dependencies.
- Existing MongoDB database `rakshai_durability_test` was not reset, dropped, or accessed by these tests. No account/session documents were written to MongoDB during this task.

## Status and next prompt

**Implementation status: completed for the requested code scope.** Patient, donor and coordinator role-switch logic is covered by nine synthetic server-session transition cases. **Browser acceptance remains NOT TESTED**, so no full browser isolation or production readiness claim is made.

Prompt 2 (remote ML deployment) can begin without overlapping these account-isolation changes. Keep the browser acceptance limitation visible; do not imply it was completed by this handoff.
