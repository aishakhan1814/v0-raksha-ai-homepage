# RakshAI — Current State

**Last updated:** 2026-11-30 (Asia/Calcutta)

| | |
|---|---|
| **Frontend (Vercel)** | https://v0-raksha-ai-homepage.vercel.app |
| **ML Service (Render)** | https://rakshai-ml-inference.onrender.com |
| **Repository** | https://github.com/aishakhan1814/v0-raksha-ai-homepage |
| **Branch** | `main` |
| **HEAD commit** | `c49c68f` |

---

## Deployment stack

| Layer | Technology | Status |
|---|---|---|
| Frontend / API routes | Next.js 16, App Router | ✅ Deployed on Vercel |
| Database | MongoDB Atlas (persistent) | ✅ Connected |
| ML inference | FastAPI + XGBoost on Render | ✅ Running (administrative only) |
| CI pipeline | GitHub Actions | ✅ Passing (Python 3.11, scoped flake8) |
| SMS / WhatsApp | Twilio / Meta Cloud API | ⚠️ Intentionally disabled in production |

---

## What is working and confirmed

### Authentication & session management
- JWT (HS256) sessions issued via `/api/auth/login` and `/api/auth/signup`.
- Server-side `verifyAuth()` validates token signature + checks `revoked_sessions` collection in MongoDB (fail-closed: revocation check failure returns 403).
- `POST /api/auth/signout` hashes and inserts the token into `revoked_sessions`, rendering it immediately invalid.
- `clearPrivateClientState()` wipes all private `localStorage`/`sessionStorage` keys on logout.
- Role-based routing enforced at the SSR layout layer: patients → `/dashboard/patient`, donors → `/dashboard/donor`, coordinators → `/console`.

### Account isolation (Playwright E2E verified)
- Patient dashboard loads data exclusively for the authenticated user's `patientId`.
- Identity binding: `foundPatient.patientId !== loggedInUser.userId` → redirect to signin.
- After logout, fresh unauthenticated browser contexts are redirected to `/signin` without any cached private state.
- Account-switching (Patient A → Patient B) isolates all profile, history, and donor data cleanly.

### Durable persistence (MongoDB-backed)
- **Opt-out:** `POST /api/coordination/opt-out` writes to `donor_opt_outs` collection with TTL index; subsequent coordination runs skip opted-out donors atomically.
- **Webhook deduplication:** `POST /api/webhooks/inbound` checks `webhook_events` collection by composite key `(donorId, eventType, timestamp)` before processing; exact-once delivery enforced.
- **Dispatch idempotency:** `coordination_dispatches` upserted on `(requestId, donorId)` before any notification is sent; replayed webhooks or retried API calls produce no duplicate messages.
- All three operations fail with HTTP 503 (not silently) when MongoDB is unavailable.

### ML — strictly administrative, never clinical ranking
- `/api/ml/predict-donor` calls the Render XGBoost service to compute a retrospective *administrative retention signal* (likelihood a donor goes inactive).
- **The ML score has zero influence on the core matching rank.** `lib/coordination/engine.ts` ranks donors using only: ABO compatibility, antigen matching, activity recency, and geographic distance.
- Product copy throughout the UI uses "compatibility matching" or "deterministic matching"; references to "AI matching" or "AI-powered ranking" have been removed.
- The ML endpoint and admin UI remain intact for coordinator dashboards; every surface carries a non-clinical disclaimer.

### Patient search — no fake scanning counter
- The animated "scanning X donors" counter on `app/patient/search/page.tsx` was replaced with a static indicator. No fabricated progress is shown to users.

### Dashboard empty / unknown states
- When a patient has no persisted transfusion records, the History panel displays: *"No persisted transfusion records are available."*
- When a patient has no hemoglobin measurements, the panel displays: *"No persisted hemoglobin measurements are available."*
- When a patient has no clinical measurements, the Health Tracker displays: *"No persisted clinical measurements are recorded."*
- None of these surfaces show fabricated sample clinical data.

### CI pipeline
- GitHub Actions workflow (`.github/workflows/deploy.yml`) updated:
  - Python `3.9` → `3.11` (matches Render runtime in `backend/serverless.yml`)
  - `actions/checkout@v3` → `@v4`, `actions/setup-python@v4` → `@v5`, `actions/setup-node@v3` → `@v4`, `aws-actions/configure-aws-credentials@v2` → `@v4`
  - `flake8` now scoped to `backend/app/` only (avoids scanning vendored `backend/package/` tree)
  - `scikit-learn` and `xgboost` pins relaxed to `>=` constraints compatible with Python 3.11

### Playwright E2E test suite
- **Location:** `tests/e2e/account-isolation.spec.ts`
- **Config:** `playwright.config.ts` (webpack mode, `reuseExistingServer: true`, 60 s timeout)
- **Requires:** pre-started dev server with `NODE_TEST_CONTEXT=1 ALLOW_IN_MEMORY_DB=true`
- **Results (latest run):** 4/4 passed in 4.1 s

| # | Test | Result |
|---|---|---|
| 1 | Patient login shows only that patient's profile data | ✅ |
| 2 | Logout clears state; unauthenticated redirect enforced | ✅ |
| 3 | Account-switching isolates Patient A vs Patient B data | ✅ |
| 4 | Empty dashboard shows honest notices, no fabricated data | ✅ |

---

## Known limitations and intentional deferrals

| ID | Description | Decision |
|---|---|---|
| SMS/WhatsApp | Twilio / Meta Cloud API credentials not configured in production | Intentionally disabled; no silent fallback — routes return 501 |
| Email verification | Patient signup does not verify email ownership | Deferred; documented in `docs/LIMITATIONS.md` |
| Alloimmunization tracking | Rh/Kell phenotype matching is deterministic but not auto-approved | Human coordinator approval required (by design) |
| Production smoke tests | Live Playwright run against `vercel.app` URL not in CI | Deferred — requires production seeded test accounts |
| Node.js test suite | 137-test suite not wired into GitHub Actions | Deferred — runs locally only |

---

## How to run locally

```bash
# Install
npm install

# Dev server (standard)
npm run dev

# Dev server in test/offline mode (no MongoDB needed)
NODE_TEST_CONTEXT=1 ALLOW_IN_MEMORY_DB=true JWT_SECRET=super_secret_rakshaai_jwt_key \
  npx next dev --webpack

# E2E tests (requires the dev server above running in another terminal)
npm run test:e2e          # headless
npm run test:e2e:ui       # interactive Playwright UI

# Type-check
npx tsc --noEmit

# Node.js unit/integration tests
node --experimental-strip-types --test tests/*.mjs

# Python backend tests
cd backend && pytest -v
```

---

## Recent commit history

| Commit | Description |
|---|---|
| `c49c68f` | test(e2e): add Playwright account-isolation and dashboard-honesty suite |
| `08211e7` | ci: scope flake8 to backend/app and fix invalid Python package pins |
| `9e4565c` | fix(matching): keep ML strictly administrative, remove overstated AI claims |
| `37a161d` | ci: update GitHub Actions to Python 3.11 and current action versions |
| `fd5b6af` | fix(coordination): make opt-out, webhook dedup and dispatch idempotency durable |
| `ee08a02` | fix(ui): remove decorative fake scanning counter on patient search |
| `ef4921d` | Production deployment: Vercel + Render ML verified |

---

## Document index

| File | Purpose |
|---|---|
| `README.md` | Project overview, architecture diagram, feature list |
| `CURRENT_STATE.md` | **This file** — single source of truth for current status |
| `docs/ARCHITECTURE.md` | System design and data-flow diagrams |
| `docs/DEPLOYMENT_READINESS.md` | Pre-launch checklist and environment variables |
| `docs/LIMITATIONS.md` | Known gaps, deferred items, and non-goals |
| `docs/METRICS.md` | Performance benchmarks and SLA targets |
| `docs/SECURITY.md` | Threat model and security controls |
| `docs/TESTING.md` | Test strategy, how to run suites, coverage notes |
| `docs/archive/` | Historical handoff, audit, and gap-register files (read-only reference) |
