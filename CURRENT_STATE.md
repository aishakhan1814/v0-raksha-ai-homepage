# RakshAI — Current State

**Last updated:** 2026-12-05 (Asia/Calcutta)

| | |
|---|---|
| **Frontend (Vercel)** | https://v0-raksha-ai-homepage-delta.vercel.app (latest deployment on commit `dcda3c1`; `v0-raksha-ai-homepage.vercel.app` belongs to a separate Vercel project) |
| **ML Service (Render)** | https://rakshai-ml-inference.onrender.com |
| **Repository** | https://github.com/aishakhan1814/v0-raksha-ai-homepage |
| **Branch** | `main` |

---

## Deployment Stack

| Layer | Technology | Status |
|---|---|---|
| Frontend / API routes | Next.js 16, App Router | Deployed on Vercel (local dev verified against MongoDB Atlas) |
| Database | MongoDB Atlas (persistent, fail-closed) | Connected and verified |
| ML inference | FastAPI + XGBoost on Render | Running; wired as controlled assistive ranking signal (weight `0.15`) |
| CI pipeline | GitHub Actions | Lint & Python tests required; legacy Lambda deploy non-blocking (`continue-on-error: true`) |
| SMS / WhatsApp | Twilio / Meta Cloud API / AWS SNS | Intentionally gated off (`ENABLE_LIVE_NOTIFICATIONS` defaults to `false`; mock provider active) |
| Email verification | Pluggable `IEmailProvider` | Mocked delivery active (`ENABLE_LIVE_EMAIL` defaults to `false`) |

---

## Current Status / Verified Capabilities

### Authentication, Unified Login & Email Verification
- **Unified login (`/signin` + `/login` -> `POST /api/auth/signin`):** Accepts either **email or phone number** (with `+91` normalization for donors and patients; coordinators require email). `POST /api/auth/login` remains intact for backwards compatibility.
- **Session management:** JWT (HS256) sessions validated server-side via `verifyAuth()` against the `revoked_sessions` MongoDB collection (fail-closed). `POST /api/auth/signout` revokes the token and `clearPrivateClientState()` wipes private browser storage.
- **Email ownership verification (mocked delivery):** New patient and donor signups start with `emailVerified: false`, store a 15-minute HMAC-hashed 6-digit code in `email_verifications` (max 5 attempts), and verify via `POST /api/auth/verify-email` or reissue via `POST /api/auth/resend-verification`. `/api/auth/me` and `/api/auth/signin` expose `emailVerified`. `devCode` is never exposed in production.
- **Patient signup + initial request reliability:** Enforces partial unique indexes on `patients.email` and `patients.phone` (returning `409` on duplicate-key `E11000` or concurrent reservation races), wraps signup reservation + initial request creation + completion in a MongoDB transaction (`runWithMongoTransactionIfSupported`) when the deployment topology supports it (rolling back partial `patients` reservations on failure) and falls back to the deterministic `request_pending` + `REQ-INITIAL-...` recoverable/idempotent workflow otherwise (with concurrent-retry `409` protection and non-fatal `deliveryDeferred` handling if verification email dispatch fails after completion).

### Account Isolation & Honest Empty States (Playwright E2E Verified)
- Patient dashboard loads data exclusively for the authenticated user's `patientId` (`foundPatient.patientId !== loggedInUser.userId` redirects to `/signin`).
- Logging out or switching accounts cleanly isolates private state with no cross-user leakage.
- Empty transfusion/hemoglobin histories display explicit empty notices instead of fabricated numbers.
- The decorative fake scanning counter (`7033` / `setInterval`) on `app/patient/search/page.tsx` has been removed and replaced with a truthful loading indicator.
- Coordinator console overview (`components/raksha/console/stats-panel.tsx`), admin portal (`app/admin/page.tsx`), and donor dashboard (`app/dashboard/donor/page.tsx`) contain no hardcoded/fabricated clinical or execution defaults (no fake Step Functions, CloudWatch logs, `Dr. Meera Iyer`, `"7.6 g/dL"`, `"2026-06-15"`, or `"Mumbai"` fallbacks); empty accounts render explicit empty/unavailable states.
- Admin portal write handlers (`app/admin/page.tsx`) use authenticated same-origin APIs (`POST /api/console/donors`, `POST /api/patients`, `DELETE /api/patient/[patientId]`) with coordinator-only org/site scope enforcement; bulk SMS outreach and donor deletion remain safely disabled without external `${apiUrl}` calls.
- **Full Browser E2E Verification (`tests/e2e/full-workflow-verification.spec.ts` + `tests/e2e/account-isolation.spec.ts`):** 7/7 Playwright tests passed on Desktop (`1280x800`) and Mobile (`390x844`) against an isolated local test server, verifying patient 3-step registration, dashboard honesty, cross-patient/donor denials, donor login/dashboard, coordinator admin portal/disabled outreach, console/B2 integration, and fixing `AuthGate` public-route unmount on `endCurrentSession()`, `PatientDashboard` `AbortError` handling, `AdminPage` donor list `key` props, and `lib/mongodb.ts` `globalThis.__rakshaMemoryDb` + `.limit()` support for Next.js dev testing.
- **Full Automated Test Suite:** `npx tsc --noEmit` (0 errors) and `node --test tests/test_*.mjs` (**235/235 passed**, `0 failed`, `0 skipped`), including aligned scoped coordinator/consent fixtures in `tests/test_phase1_security.mjs`, `tests/test_inbound_webhooks.mjs`, and `tests/test_coordination_store_isolation.mjs`.

### Durable Persistence (MongoDB-Backed, Fail-Closed)
- **Opt-outs:** Stored in `donor_opt_outs` (unique sparse index on `phoneNormalized`, sparse index on `donorId`).
- **Webhook deduplication:** Stored in `webhook_dedup` (unique index on `providerMessageId`, 24h TTL on `createdAt`).
- **Dispatch idempotency:** Stored in `coordination_idempotency` (unique index on `key`, 7-day TTL on `createdAt`).
- In production and normal dev (`useMongo === true`), `CoordinationStore` reads and writes exclusively to MongoDB and throws `CoordinationPersistenceUnavailableError` (HTTP `503`) on DB unavailability—zero fallback to `data/*.json`. Local JSON/in-memory storage is restricted strictly to automated tests.

### ML Ranking Policy (Clinical Hard Filters + Controlled Assistive Signal)
- **Clinical filters are hard constraints:** Opt-out status, ABO compatibility, medical eligibility, distance, 90-day donation interval, and minor antigen compatibility (`isAntigenCompatible`) are enforced **before** ML is invoked. Clinically incompatible donors are excluded and never scored or promoted by ML.
- **Controlled assistive weight (`ML_RANKING_WEIGHT = 0.15`):** Among clinically compatible candidates, `CoordinationEngine.generateMatches()` queries `/predict/donor-status` in parallel (5 s timeout) and computes:
  ```ts
  mlDonorStatusScore = prediction.probabilities.active * 100 // 0..100
  finalScore = Math.round(clinicalScore + (mlDonorStatusScore * 0.15))
  ```
- **Graceful degradation:** Match requests never fail because of ML unavailability. If `FASTAPI_BACKEND_URL` / `RAKSHAI_ML_API_KEY` is unconfigured, donor features are incomplete, or the ML service times out / returns an error, ranking falls back to pure deterministic `clinicalScore`.
- Human-in-the-loop coordinator approval remains mandatory before any outreach.

### Notification Feature Flag
- `ENABLE_LIVE_NOTIFICATIONS` defaults to `false` (unset). `buildNotificationProvider()` selects `MockNotificationProvider` unless `ENABLE_LIVE_NOTIFICATIONS === "true"`.

---

## Gap Register (Resolved vs Remaining)

| ID / Area | Description | Status | Resolution |
|---|---|---|---|
| `UI-01` | Decorative fake scanning counter (`7033`) on `app/patient/search/page.tsx` | **RESOLVED** | Removed `scanCount` and `setInterval`; replaced with neutral loading state (`ee08a02`) |
| `PERSIST-01` | Non-durable opt-out / webhook dedup / dispatch idempotency (local JSON + Maps) | **RESOLVED** | Moved to MongoDB collections `donor_opt_outs`, `webhook_dedup`, `coordination_idempotency` with fail-closed `CoordinationPersistenceUnavailableError` (`fd5b6af`) |
| `ML-01` | XGBoost donor-status predictor not wired into matching rank | **RESOLVED** | Integrated into `CoordinationEngine.generateMatches()` as assistive signal (`weight = 0.15`) after clinical hard filters, with graceful degradation |
| `AUTH-01` | Confusing dual login paths (phone on `/login` vs email on `/signin`) | **RESOLVED** | Unified `/signin` and `/login` behind `POST /api/auth/signin` accepting email or phone |
| `AUTH-02` | Email ownership verification missing on signup | **RESOLVED (Mocked)** | Implemented `email_verifications` collection, `POST /api/auth/verify-email`, `POST /api/auth/resend-verification`, and pluggable `MockEmailProvider` |
| `AUTH-03` | Partial failure / race edge cases on patient signup + initial request | **RESOLVED** | Added concurrent upsert race guard (`409`) and authenticated `request_pending` recovery (`71fd410`) |
| `NOTIF-01` | Live SMS/WhatsApp provider selection | **GATED OFF** | Controlled by `ENABLE_LIVE_NOTIFICATIONS` (default `false` -> `MockNotificationProvider`) |
| `CI-01` | Failing GitHub Actions Python version, flake8 scope, and legacy Lambda deploy | **RESOLVED** | Updated to Python 3.11, scoped `flake8` to `backend/app/`, made Lambda deploy non-blocking (`3db69ff`) |
| `LIVE-SMS` | Paid Twilio / Meta WhatsApp / AWS SNS credentials in production | **DEFERRED** | Intentionally disabled in production until regulatory/billing activation |
| `PHONE-VERIFY` | Independent phone OTP ownership verification | **DEFERRED** | Planned as future extension |
| `E2E-PROD` | Live Playwright run against production Vercel URL in CI | **DEFERRED** | Playwright suite currently runs locally against dev server |

---

## How to Run Locally

```bash
# Install
npm install

# Configure .env.local (copy from .env.example and set MONGODB_URI + JWT_SECRET)
cp .env.example .env.local

# Dev server
npm run dev

# Type-check
npx tsc --noEmit

# Core Node.js test suites (uses fast-fail local URI or in-memory test adapter)
MONGODB_URI="mongodb://127.0.0.1:27017/raksha?serverSelectionTimeoutMS=100&connectTimeoutMS=100" \
  node --experimental-strip-types --test \
  tests/test_coordination_mongo_durability.mjs \
  tests/test_inbound_webhooks.mjs \
  tests/test_persistence_reliability.mjs \
  tests/test_donor_coordination_workflow.mjs \
  tests/test_coordination_api_routes.mjs \
  tests/test_ml_matching_integration.mjs \
  tests/test_notification_feature_flag.mjs \
  tests/test_email_verification.mjs \
  tests/test_patient_request_authorization.mjs \
  tests/test_session_isolation.mjs \
  tests/test_unified_signin.mjs

# Playwright E2E (Terminal 1: start dev server in test mode; Terminal 2: run suite)
NODE_TEST_CONTEXT=1 ALLOW_IN_MEMORY_DB=true JWT_SECRET=super_secret_rakshaai_jwt_key npx next dev --webpack
npm run test:e2e
```

---

## Document Index

| File | Purpose |
|---|---|
| `README.md` | Project overview, architecture diagram, verified capabilities |
| `CURRENT_STATE.md` | **This file** — single source of truth for current status and gap register |
| `docs/ARCHITECTURE.md` | System design and data-flow diagrams |
| `docs/DEPLOYMENT_READINESS.md` | Pre-launch checklist and environment variables |
| `docs/LIMITATIONS.md` | Known boundaries, ML policy, and clinical disclaimers |
| `docs/METRICS.md` | Model evaluation metrics and benchmarks |
| `docs/SECURITY.md` | Threat model and security controls |
| `docs/TESTING.md` | Test strategy and coverage notes |
| `docs/archive/` | Historical handoff, audit, and gap-register files (read-only reference) |
