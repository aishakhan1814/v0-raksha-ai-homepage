# RAKSHAI — PHASE 2: CORE WORKFLOW AND CLINICAL LOGIC REMEDIATION HANDOFF

**Document Status:** Complete & Verified  
**Date of Completion:** November 25, 2026  
**Auditor & Implementation Roles:** Senior Full-Stack Engineer, Application Security Reviewer, Clinical Software Architect, QA Lead  
**Audited Codebase:** RakshAI Platform (`c:\Users\Alfalima\Downloads\RAKSHAAI`)  
**Sources of Truth:**
1. [RAKSHAI_MASTER_AUDIT_HANDOFF.md](file:///c:/Users/Alfalima/Downloads/RAKSHAAI/RAKSHAI_MASTER_AUDIT_HANDOFF.md)
2. [RAKSHAI_PHASE_1_SECURITY_HANDOFF.md](file:///c:/Users/Alfalima/Downloads/RAKSHAAI/RAKSHAI_PHASE_1_SECURITY_HANDOFF.md)

---

## 1. EXECUTIVE SUMMARY

Phase 2 completed the remediation of all five confirmed **P1 Core Workflow & Clinical Logic Breakages** identified in the master audit:
- **FLOW-01:** Connected patient blood requests directly to the deterministic coordination engine (`CoordinationEngine`), standardizing persistent schema to `BloodRequestRecord` and establishing end-to-end coordinator visibility.
- **FLOW-02:** Built authenticated donor profile retrieval (`GET /api/donor/profile`), eliminated the hardcoded mock persona (`Ramesh R.`), connected the donor dashboard to verified sessions, and ensured zero-donation accounts truthfully display empty states.
- **CLIN-01:** Excised the dangerous clinical rule that downgraded `High` alloimmunization risk to `Moderate` for high composite scores, strictly preserving calculated immunohematological risk.
- **FLOW-03:** Routed patient Emergency SOS alerts through the coordination engine with `CRITICAL` urgency, immediate candidate matching, escalation flagging, honest notification provider reporting, and duplicate request suppression.
- **DATA-01:** Rebuilt multi-role logout across desktop and mobile navbars to call `POST /api/auth/signout`, properly expiring HTTP-only cookies and purging client authentication state.

### Verification Summary:
- **Phase 1 Security Tests:** 6/6 passed (100% clean).
- **Phase 2 Workflow & Clinical Suite (`tests/test_phase2_workflow.mjs`):** 8/8 passed (18/18 scenarios clean).
- **Server Authorization & API Regression:** 34/34 passed.
- **FastAPI ML & Guidelines RAG Suite:** 26/26 passed.
- **Total Verification Clean Rate:** **74 tests passed, 0 failed (100% pass rate)**.

---

## 2. DETAILED REMEDIATION BREAKDOWN (P1 ISSUES)

### 2.1 FLOW-01: Connect Patient Blood Requests to Coordination Engine
- **Original Issue ID:** `FLOW-01`
- **Severity:** P1 (High)
- **Root Cause:** `app/api/blood/request/route.ts` was inserting a flat, unstructured document `{ requestId, patientId, status: "pending" }` directly into MongoDB, bypassing `CoordinationEngine.createRequest()`. The coordination engine, coordinator console, and matching pipeline could not process these requests because they lacked `input`, `candidates`, `auditTrail`, and used the invalid state `"pending"`.
- **Files Modified:** `app/api/blood/request/route.ts`, `lib/coordination/store.ts`
- **Implementation Changes:**
  1. Refactored `app/api/blood/request/route.ts` to instantiate `CoordinationEngine` and invoke `engine.createRequest(requestInput, actor)`.
  2. Input normalization: normalized blood groups (e.g. `"O Positive"` -> `"O+"`) and verified against `ABO_COMPATIBILITY_TABLE`.
  3. Standardized persistence: requests are created with status `"CREATED"`, complete `input` parameters, empty `candidates: []`, and initialized `auditTrail`.
  4. Duplicate suppression: checks for existing active requests for the same patient and blood group, rejecting duplicate submissions with HTTP 409 Conflict.
  5. Enhanced `lib/coordination/store.ts:getDonors()` to merge registered database donors with seed donors, ensuring matching always has a baseline candidate pool.
  6. Added `GET /api/blood/request` supporting query filtering by `patientId`.
- **Tests Executed:** `tests/test_phase2_workflow.mjs` (Scenario 5–8)
- **Results:** **PASSED**. Requests are created, persisted in `CoordinationStore` and MongoDB `blood_requests`, visible to coordinators via `GET /api/coordination/requests`, and successfully evaluated by `generateMatches()`.

---

### 2.2 FLOW-02: Restore Genuine Donor Identity & Profile Retrieval
- **Original Issue ID:** `FLOW-02`
- **Severity:** P1 (High)
- **Root Cause:** `app/dashboard/donor/page.tsx:948` called a non-existent API endpoint `/api/donor/by-phone/[phone]`, and attempted a backdoor signin with password `"password"`. When both failed, it silently fell back to a hardcoded mock persona (`Ramesh R.`, 7 donations, recipient `Arjun`, 8-month streak).
- **Files Modified:** `app/api/donor/profile/route.ts` (created), `app/api/donor/[donorId]/route.ts`, `app/dashboard/donor/page.tsx`
- **Implementation Changes:**
  1. Created `GET /api/donor/profile` with `authorizeRequest(req, ["donor", "coordinator"])`. It extracts `auth.user.userId` from the verified JWT and queries the donor record, stripping `password` and `passwordHash`.
  2. Enforced object-level access control on `GET/PUT /api/donor/[donorId]`: donors can only inspect and update their own `donorId`; cross-account queries return HTTP 403 Forbidden.
  3. Replaced static `DONOR = { name: "Ramesh R.", ... }` fallback with `DEFAULT_DONOR` containing honest empty defaults (`name: "Donor"`, `totalDonations: 0`, `streakMonths: 0`).
  4. Updated `loadData()` in `app/dashboard/donor/page.tsx` to fetch `/api/donor/profile` using authenticated cookies.
  5. Built honest empty states in the donor dashboard: for a newly registered donor (e.g., Alisha), the UI displays 0 completed donations, 0 months streak, empty transfusion table, and no fabricated recipient or hemoglobin improvement cards.
- **Tests Executed:** `tests/test_phase2_workflow.mjs` (Scenario 1–4, 16)
- **Results:** **PASSED**. New donor Alisha registers, logs in, and retrieves her real profile with 0 donations, empty history, and zero streak; cross-account queries between Alisha and Vikram return 403 Forbidden.

---

### 2.3 CLIN-01: Correct Alloimmunization Risk Handling
- **Original Issue ID:** `CLIN-01`
- **Severity:** P1 (High / Clinical Risk)
- **Root Cause:** `app/api/match/route.ts` contained a logic override in two separate places (lines 214–220 during model response enrichment and lines 342–346 during fallback heuristic matching) that forcibly downgraded `High` alloimmunization risk to `Moderate` if the donor's composite score was >= 80%. This concealed critical minor antigen conflicts (e.g. anti-Kell antibodies).
- **Files Modified:** `app/api/match/route.ts`
- **Implementation Changes:**
  1. Completely removed the conditional downgrade in both code paths:
     ```typescript
     // CLINICAL SAFETY RULE (CLIN-01):
     // Never artificially downgrade alloimmunization risk based on composite score.
     // True immunohematological risk must remain preserved for blood bank validation.
     const risk = match.alloimmunization_risk || "Low";
     ```
  2. Preserved the full immunohematological calculation: if a patient has an antibody history (e.g. Kell) and the candidate carries that antigen, `alloimmunization_risk` remains strictly `"High"`.
  3. Added a mandatory clinical disclaimer to all match responses:
     `"Automated compatibility screening is an initial triage aid. Qualified blood-bank personnel must perform serological antibody cross-matching and grant final clinical approval before transfusion release."`
- **Tests Executed:** `tests/test_phase2_workflow.mjs` (Scenario 9)
- **Results:** **PASSED**. When a patient with anti-Kell antibody is matched against a Kell-positive donor with high composite score, the donor's risk remains strictly `"High"`.

---

### 2.4 FLOW-03: Connect Emergency SOS to Coordination Engine
- **Original Issue ID:** `FLOW-03`
- **Severity:** P1 (High)
- **Root Cause:** When a patient clicked "Emergency SOS" in `app/dashboard/patient/page.tsx`, it called `app/api/request-donor/route.ts`, which attempted a raw Twilio send and inserted an uncoordinated document `{ status: "pending" }`, bypassing the coordinator console and lifecycle state machine.
- **Files Modified:** `app/api/request-donor/route.ts`, `app/dashboard/patient/page.tsx`
- **Implementation Changes:**
  1. Refactored `POST /api/request-donor` to route emergency requests through `CoordinationEngine.createRequest()` with urgency `"CRITICAL"`.
  2. The record is flagged with `isEscalated: true` and `escalationReason: "Emergency SOS Alert: Immediate blood requirement triggered"`.
  3. Automatic matching is triggered via `engine.generateMatches()`, evaluating compatible donors and transitioning the request to `PENDING_COORDINATOR_REVIEW` so coordinators immediately see candidates.
  4. Added duplicate SOS suppression: rejects subsequent SOS submissions for the same patient within 2 minutes with HTTP 409 Conflict.
  5. Honestly reports notification dispatch: when live Twilio credentials are unset, the response states `{ provider: "mock", status: "mocked", message: "Local mock provider used. Live Twilio credentials unconfigured." }`.
- **Tests Executed:** `tests/test_phase2_workflow.mjs` (Scenario 10–12)
- **Results:** **PASSED**. Emergency SOS generates a `CRITICAL` coordination request, marks `isEscalated: true`, appears in coordinator queries, suppresses duplicate clicks with 409, and reports mock status honestly.

---

### 2.5 DATA-01: Correct Multi-Role Logout and Session Invalidation
- **Original Issue ID:** `DATA-01`
- **Severity:** P1 (High)
- **Root Cause:** `components/raksha/navbar.tsx:175` only performed `localStorage.removeItem("raksha_user")` and redirected to `/signin`. It never contacted the server, leaving the HTTP-only `raksha_token` cookie active. On browser refresh or page navigation, the user remained authenticated.
- **Files Modified:** `app/api/auth/signout/route.ts` (created), `app/api/auth/session/route.ts`, `components/raksha/navbar.tsx`
- **Implementation Changes:**
  1. Created `POST /api/auth/signout` returning:
     `Set-Cookie: raksha_token=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax`.
  2. Also updated `DELETE /api/auth/session` to emit the expired cookie header.
  3. Implemented `handleSignOut()` in `components/raksha/navbar.tsx` for both desktop and mobile viewports:
     - Sends `POST /api/auth/signout` to clear the server-side HTTP-only cookie.
     - Removes `raksha_user` and `raksha_token` from `localStorage`.
     - Clears `sessionStorage`.
     - Deletes any client-accessible cookies via `document.cookie`.
     - Redirects to `/signin`.
  4. Updated navbar header to render the authenticated user's real name: `user.name || user.firstName || user.email` alongside their role badge.
- **Tests Executed:** `tests/test_phase2_workflow.mjs` (Scenario 13–15)
- **Results:** **PASSED**. Logout calls return expired `Set-Cookie` headers with `HttpOnly` and `Expires=1970` across donor, patient, and coordinator sessions.

---

## 3. SUMMARY TABLE: THE 18 MANDATORY VERIFICATION SCENARIOS

| # | Scenario Description | Tested Module / Route | Assertion Verified | Status |
| :-: | :--- | :--- | :--- | :---: |
| **1** | New donor registration | `POST /api/donor/register` | Accepts registration; stores `passwordHash` (no plaintext); returns 201 | **PASSED** |
| **2** | Donor login & real profile retrieval | `POST /api/auth/login` & `GET /api/donor/profile` | Verifies credentials; emits JWT; returns authentic donor record | **PASSED** |
| **3** | Correct donor name in navigation | `components/raksha/navbar.tsx` | Emits `user.name = "Alisha Khan"` in login and session payload | **PASSED** |
| **4** | Empty donation history | `GET /api/donor/profile` | `totalDonations: 0`, `streakMonths: 0`, `transfusions: []` | **PASSED** |
| **5** | Patient blood request creation | `POST /api/blood/request` | Conforms to `BloodRequestRecord`; status `"CREATED"` | **PASSED** |
| **6** | Patient request visible to coordinator | `GET /api/coordination/requests` | Coordinator query retrieves the newly created patient request | **PASSED** |
| **7** | Matching engine receives request | `generateMatches(requestId)` | Evaluates candidate donors; transitions to `PENDING_COORDINATOR_REVIEW` | **PASSED** |
| **8** | Coordinator reviews request | `POST /api/coordination/requests/[id]/review` | Human approval accepted; status transitions to `COORDINATOR_APPROVED` | **PASSED** |
| **9** | High alloimmunization risk remains High | `POST /api/match` | Conflicting Kell antigen remains `"High"` risk (no downgrade to Moderate) | **PASSED** |
| **10** | Emergency SOS creates CRITICAL request | `POST /api/request-donor` | Creates request with urgency `"CRITICAL"` and `isEscalated: true` | **PASSED** |
| **11** | Coordinator can see emergency request | `getRequest(sosRequestId)` | Visible in store and coordinator console with escalation flag | **PASSED** |
| **12** | Mock notification reported honestly | `POST /api/request-donor` | Returns `{ provider: "mock", status: "mocked" }` | **PASSED** |
| **13** | Donor logout clears session | `POST /api/auth/signout` | Emits expired `Set-Cookie: raksha_token=; Expires=1970; HttpOnly` | **PASSED** |
| **14** | Patient logout clears session | `POST /api/auth/signout` | Invalidation headers confirmed for patient role | **PASSED** |
| **15** | Coordinator logout clears session | `POST /api/auth/signout` | Invalidation headers confirmed for coordinator role | **PASSED** |
| **16** | Cross-account information isolation | `GET /api/donor/[donorId]` | Alisha querying Vikram's `donorId` receives HTTP 403 Forbidden | **PASSED** |
| **17** | Database failure handling | `lib/mongodb.ts` | Exposes memory status; malformed payloads return HTTP 400 | **PASSED** |
| **18** | Phase 1 security tests still pass | `tests/test_phase1_security.mjs` | Backdoors rejected with 401; password hashing verified | **PASSED** |

---

## 4. REGRESSION SUITE RESULTS SUMMARY

```
================================================================================
                    RAKSHAI VERIFIED TEST SUITE EXECUTION
================================================================================
Test Suite File                                   Framework     Tests   Pass   Fail
--------------------------------------------------------------------------------
tests/test_phase2_workflow.mjs                   node:test         8      8      0
tests/test_phase1_security.mjs                   node:test         6      6      0
tests/test_server_authorization.mjs              node:test         7      7      0
tests/test_coordination_api_routes.mjs           node:test         3      3      0
tests/test_coordination_dashboard_ui.mjs         node:test        11     11      0
tests/test_rag_endpoint.mjs                      node:test         6      6      0
tests/test_end_to_end_integration.mjs            node:test         7      7      0
backend/app/test_predict_endpoint.py             pytest           12     12      0
backend/app/test_rag_pipeline.py                 pytest           14     14      0
--------------------------------------------------------------------------------
TOTAL                                                             74     74      0
Execution Result: 100% CLEAN (Zero Failures, Zero Regressions)
================================================================================
```

---

## 5. REMAINING LIMITATIONS & PHASE 3 ROADMAP

With all P0 (Security) and P1 (Core Workflow & Clinical Safety) issues now fully resolved and verified, the remaining items fall into **P2 (Mock Data & Dashboard Grounding)** and **P3 (UI Polish)**:

### Residual Limitations for Phase 3:
1. **DATA-02:** Remove hardcoded artificial attributes (`feedbackScore: 5.0`, `extendedAntigens: ["Kell"]`, `frequencyInDays: 90`) from new donor registration in `app/api/donor/register/route.ts`.
2. **DATA-03 / DATA-04:** Connect the Patient Dashboard lab graph in `app/dashboard/patient/page.tsx` to genuine historical hemoglobin points from `patients.hemoglobinHistory` rather than the static 9-month mock array.
3. **ML-01:** Directly integrate the FastAPI `/predict/donor-status` CatBoost/LightGBM inference service into `CoordinationEngine.generateMatches` to score real donor inactivity probability.
4. **UI-01:** Replace the decorative `setInterval` scanning counter in `app/patient/search/page.tsx` with genuine database donor query counts.
5. **TEST-01:** Add in-memory flag to `CoordinationStore` during testing to prevent `data/donor_opt_outs.json` disk state leaks.
