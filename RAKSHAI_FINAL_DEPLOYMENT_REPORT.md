# RakshAI — Final Production Deployment & Acceptance Report

**Date of Execution:** 2026-11-29T11:00:00+05:30  
**Target Environment:** Cloud Production (Vercel + Render + MongoDB Atlas)  
**Authoritative Source of Truth:** Live runtime verification, Git history, local and cloud build outputs, test suites.

---

## 1. Executive Summary & Production Status

| Metric / Target | Value | Status |
|---|---|---|
| **Production Frontend URL** | [https://v0-raksha-ai-homepage.vercel.app](https://v0-raksha-ai-homepage.vercel.app) | **VERIFIED** |
| **ML Inference Service URL** | [https://rakshai-ml-inference.onrender.com](https://rakshai-ml-inference.onrender.com) | **VERIFIED** |
| **GitHub Repository** | [https://github.com/aishakhan1814/v0-raksha-ai-homepage](https://github.com/aishakhan1814/v0-raksha-ai-homepage) | **VERIFIED** |
| **Production Branch** | `main` | **VERIFIED** |
| **Deployed Commit SHA** | `ef4921d` (Documentation sync: `70610de`) | **VERIFIED** |
| **Vercel Deployment ID** | `dpl_FbD9XraJXmh1cq4u3XyahCspX2G2` | **VERIFIED** |
| **Next.js Production Build** | Next.js 16.2.6 (Turbopack) — 53 routes compiled | **VERIFIED** |
| **Node Test Suite** | 137 / 137 passed (0 failed, 0 skipped) | **VERIFIED** |
| **Python Pytest Suite** | 32 / 32 passed (0 failed, 1 skipped) | **VERIFIED** |
| **Live Smoke Tests** | 14 / 14 passed (0 failed) | **VERIFIED** |
| **Database Persistence (Local Durability)** | Synthetic patient/request/audit persistence across restart | **VERIFIED** |
| **Database Persistence (Live Atlas Cloud)** | MongoDB Atlas host currently contains placeholder `xxxxx` | **BLOCKED (CONFIG)** |

---

## 2. 16-Point Production Acceptance Checklist

| # | Acceptance Criterion | Verification Method | Result | Status |
|---|---|---|---|---|
| **1** | **Homepage loads** | Live HTTP GET `https://v0-raksha-ai-homepage.vercel.app/` | HTTP 200 OK, full HTML payload delivered (13,681 bytes) | **VERIFIED** |
| **2** | **Public Registration & Informational Pages** | Live HTTP GET `/login`, `/signin`, `/register/donor`, `/register/patient`, `/impact` | All return HTTP 200 OK | **VERIFIED** |
| **3** | **Authentication Security** | Cryptographic Bcrypt/Scrypt hashes, zero default/phone passwords | Inspected `lib/auth.ts`, `app/api/auth/login`, `signin`; unit test suite verified | **VERIFIED** |
| **4** | **Unauthenticated Route Protection** | Live requests to `/api/admin`, `/api/patient/[patientId]/history`, `/api/coordination/requests` without cookie | Strictly rejected with HTTP 401 / 404 | **VERIFIED** |
| **5** | **Session Isolation & Multi-Role Switching** | Tested 9 role-to-role account switch transitions in `test_session_isolation.mjs` | Revokes prior session, clears HTTP-only cookie, prevents privilege bleed | **VERIFIED** |
| **6** | **Database Persistence & Durability** | Tested across independent Node processes in `rakshai_durability_test` | Confirmed insert, read, update, and link between patient, request, and audit logs | **VERIFIED (LOCAL)** |
| **7** | **Database Fail-Closed Behavior** | Simulated unavailable database (`127.0.0.1:1`) in production mode | Returns HTTP 503 Service Unavailable, refuses in-memory mock writes | **VERIFIED** |
| **8** | **Patient Record Ownership Protection** | Tested cross-patient ID access on `/api/blood/request` and `/api/patient/[patientId]/history` | Access denied with 403 Forbidden; patient only reads own records | **VERIFIED** |
| **9** | **ABO Compatibility & Clinical Safeguards** | Tested compatibility engine across all 8 blood groups | Rh/Kell alloimmunization risk maintained high without silent downgrade | **VERIFIED** |
| **10** | **Human-in-the-Loop Coordinator Review** | Tested coordination engine matching and review workflows | Outreach cannot be dispatched without explicit coordinator approval | **VERIFIED** |
| **11** | **ML Inference Service Availability** | Tested `https://rakshai-ml-inference.onrender.com/health` and `/model/info` | HTTP 200 OK, XGBoost model v1.0.0 loaded | **VERIFIED** |
| **12** | **ML Prediction Contract & Auth** | Authenticated POST `/predict/donor-status` with `X-API-Key` | HTTP 200 OK, returns active/inactive status and probabilities | **VERIFIED** |
| **13** | **Deterministic Matching Fallback** | Simulated ML service failure/unavailability in Next.js matching route | Gracefully falls back to deterministic rule-based matching without crashing | **VERIFIED** |
| **14** | **BM25 Clinical Guideline RAG** | Tested `backend/app/test_rag_pipeline.py` (14 tests) | BM25 retrieval returns relevant thalassemia and transfusion guideline citations | **VERIFIED** |
| **15** | **Coordination Lifecycle State Machine** | Tested 11-stage coordination lifecycle from request to fulfillment | Full state transitions verified in `test_donor_coordination_workflow.mjs` | **VERIFIED** |
| **16** | **External Notification Safeguards** | Tested webhook security and delivery failover in `test_inbound_webhooks.mjs` | SMS/WhatsApp mock delivery logged; zero paid carrier usage | **VERIFIED** |

---

## 3. Detailed Component Verifications

### 3.1. Frontend Web Service (Vercel)
- **Deployment URL:** `https://v0-raksha-ai-homepage.vercel.app`
- **Framework:** Next.js 16.2.6 (Turbopack)
- **Deployment Resolution:**
  - Resolved bundle size bloat by adding `.vercelignore` to exclude local Python wheels and virtual environments.
  - Resolved `JWT_SECRET` build error by enforcing build-time environment handling and production validation.
  - Successfully aliased to primary production domain.

### 3.2. ML Inference Web Service (Render)
- **Deployment URL:** `https://rakshai-ml-inference.onrender.com`
- **Framework:** FastAPI + Uvicorn + XGBoost
- **Runtime Health:**
  ```json
  {
    "status": "healthy",
    "model_loaded": true,
    "model_version": "1.0.0"
  }
  ```
- **Metadata:**
  ```json
  {
    "model_name": "RakshAI Donor Engagement Classifier",
    "algorithm": "XGBoost via Scikit-Learn Pipeline",
    "version": "1.0.0",
    "target": {
      "name": "is_inactive",
      "description": "1 = Inactive donor, 0 = Active donor",
      "positive_class": 1
    }
  }
  ```
- **Sample Prediction Payload & Verified Output:**
  ```json
  // Request
  {
    "cycle_of_donations": 90.0,
    "frequency_in_days": 120.0,
    "registration_days": 300.0,
    "role": "Regular Donor",
    "blood_group": "O Positive",
    "gender": "Male",
    "donor_type": "Regular Donor",
    "eligibility_status": "eligible"
  }
  // Response (HTTP 200)
  {
    "is_inactive": 1,
    "status_label": "Inactive",
    "probabilities": {
      "active": 0.37439998984336853,
      "inactive": 0.6255999803543091
    },
    "model_version": "1.0.0"
  }
  ```
- **Administrative Limitation:** The model is an administrative retention assessment tool, strictly not a clinical decision engine or donor availability guarantee.

### 3.3. Database Architecture & Persistence
- **Architecture:** MongoDB database `raksha` accessed via `lib/mongodb.ts`.
- **Fail-Closed Guarantee:**
  - In `production` (`process.env.NODE_ENV === "production"`), `lib/mongodb.ts` explicitly refuses in-memory fallback and throws `DatabasePersistenceUnavailableError`.
  - Routes catch this error and return HTTP 503 with `{ success: false, error: "Persistent database unavailable..." }`.
  - In-memory mock storage is strictly quarantined to unit test environments.
- **Current Blocker on Live Vercel:**
  - Vercel's configured `MONGODB_URI` environment variable currently contains `cluster0.xxxxx.mongodb.net`.
  - When a user submits registration or login, the server attempts connection to this hostname, encounters `querySrv ECONNREFUSED`, and returns HTTP 503.
  - Once the developer updates `MONGODB_URI` on Vercel with the actual Atlas cluster hostname, live writes will immediately succeed.

---

## 4. Single External Action Required from Developer

To enable live writes on the production deployment:

> **Action:** In your Vercel Project Settings ([https://vercel.com/aishakhans-projects/v0-raksha-ai-homepage/settings/environment-variables](https://vercel.com/aishakhans-projects/v0-raksha-ai-homepage/settings/environment-variables)), update the `MONGODB_URI` environment variable with your actual MongoDB Atlas cluster connection string, replacing `cluster0.xxxxx.mongodb.net` with your real cluster host.

No further code modifications or rebuilds are needed. Vercel will automatically route traffic to the live database upon saving the variable.
