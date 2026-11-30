# RAKSHAI — LOGICAL FUNCTIONALITY AUDIT HANDOFF DOCUMENT
**Date of Audit:** November 25, 2026  
**Auditor Roles:** Senior Full-Stack Engineer, Software Architect, QA Lead, Application Security Reviewer  
**Platform Version:** RakshAI v1.0 (Tasks 01–27)  
**Repository State:** Local Git Working Tree (`main`)

---

## EXECUTIVE SUMMARY & AUDIT SCORECARD

RakshAI was conceived as an intelligent, clinical-grade blood donor coordination platform specifically architected for children suffering from **Thalassemia Major** and hemoglobinopathies who require lifelong, recurrent blood transfusions every 14 to 28 days.

This audit evaluated every layer of the application:
1. Frontend interfaces (`app/`, `components/`)
2. Backend REST APIs and server routes (`app/api/`, `backend/app/`)
3. Data storage and schemas (`lib/mongodb.ts`, `lib/coordination/store.ts`, `public/seed_data.json`)
4. Security, Authentication, and RBAC (`lib/auth.ts`, `app/api/auth/`)
5. Matching Engine & Algorithms (`app/api/match/route.ts`, `lib/coordination/engine.ts`, `lib/rag-matcher.ts`)
6. Machine Learning Service (`backend/app/main.py`, `app/api/ml/predict-donor/route.ts`)
7. RAG Clinical Guidelines Engine (`backend/app/guidelines_engine.py`, `app/api/rag/query/route.ts`)
8. Notification & Inbound Webhooks (`lib/coordination/notifications/`, `app/api/coordination/webhooks/`)

### Audit Scorecard
- **Overall True Product Functionality:** **42% Fully Functional** (38% Partially Working / Disconnected, 20% Mocked / Decorative)
- **Coordinator Coordination Engine (Tasks 24–26):** **WORKING (Local / Mock backing)**
- **Clinical Guidelines RAG Engine (BM25 + Extractive Chunking):** **WORKING (Local Python engine)**
- **ML Retrospective Donor Status Classifier:** **WORKING (FastAPI endpoint; decorative in coordinator matching flow)**
- **Donor Experience & Dashboard:** **BROKEN / DISCONNECTED (Falls back to hardcoded mock user Ramesh R. with Arjun's transfusions)**
- **Patient Experience & Dashboard:** **PARTIALLY WORKING / MOCKED (Hardcoded 5 past transfusions and static Hb points)**
- **Cross-User Data Isolation & Security:** **CRITICAL SECURITY RISKS (Password bypass backdoors, unauthenticated coordinator route, patient directory leak)**

---

## 1. COMPREHENSIVE PRODUCT UNDERSTANDING

### 1.1 Clinical Purpose
Thalassemia Major patients suffer from severe anemia due to impaired beta-globin synthesis. They require lifelong blood transfusions every 2 to 4 weeks. Repeated transfusions create two lethal clinical risks:
1. **Alloimmunization:** Exposure to foreign minor red blood cell antigens (Kell, Duffy, Kidd, Rh sub-antigens C, c, E, e) causes the patient's immune system to generate alloantibodies, making future matching extremely difficult and precipitating hemolytic transfusion reactions.
2. **Donor Attrition:** Regular patients require dedicated, repeating "Donor Bridges" (dedicated panels of 3–4 repeating donors per patient) to minimize antigenic exposure and ensure continuous supply.

### 1.2 Declared Architecture vs. Reality
| Subsystem | Declared / Marketing Claim | Actual Engineering Reality |
| :--- | :--- | :--- |
| **Cloud Hosting** | Production AWS architecture (ECS/Lambda, Bedrock, API Gateway, SNS) | **Localhost / Serverless Declarative Only.** Runs via Next.js dev server on port 3000 and FastAPI on port 8000. No AWS resources provisioned. |
| **Authentication** | Cryptographic RBAC with phone OTP and strict access control | **Hardcoded bypasses active.** Anyone can sign in as any donor or coordinator with bypass passwords `"raksha123"`, `"password"`, or the donor's phone number. No OTP provider configured. |
| **Donor Matching** | Two-stage AI-driven matching with ML and Bedrock RAG | **Split into two uncoordinated engines:** 1) `app/api/match`: heuristic distance/ABO with LLM reranker (Claude/Gemini/local heuristic) and Render fallback; 2) `CoordinationEngine`: pure deterministic arithmetic formula (40% ABO, 30% Distance, 20% Activity, 10% Antigen). The trained ML model is NOT called during matching. |
| **Guidelines RAG** | Bedrock Knowledge Bases + OpenSearch Serverless vector search | **Local in-memory BM25 retrieval engine** querying `clinical_guidelines_corpus.json` with deterministic chunk extraction and fallback text synthesis. |
| **Messaging & Notifications** | Live Twilio SMS and WhatsApp Business outreach with 2-way conversation | **Mock notification provider** and local webhook simulator. Live Twilio API keys are unconfigured (`status: "not_configured"`). |
| **Data Persistence** | Unified MongoDB cloud database | **Split schemas and local file fallbacks.** `CoordinationStore` falls back to `data/*.json` and in-memory maps; `blood_requests` collection contains two incompatible document schemas. |

---

## 2. ACTUAL WORKFLOW TRACING (JOURNEY A, B, C)

### Journey A: The Donor Experience
1. **Registration (`/register/donor`):**
   - User enters name, phone, blood group, city, availability, and health disclosures.
   - Submits to `POST /api/donor/register`.
   - **Flaw:** Automatically injects fabricated attributes: `feedbackScore: 5.0`, `extendedAntigens: ["Kell"]`, `frequencyInDays: 90`, `donorType: "regular"`, `aiStatus: "Active"`, `aiConfidence: 85`. It also stores plaintext password `"raksha123"` in MongoDB.
2. **Authentication (`/signin` & `/api/auth/signin`):**
   - User enters phone/email and password.
   - If `donor@gmail.com` is entered, automatically seeds fake donor document with 4 past donations and `lastDonated: "2026-03-10"`.
   - Password check accepts `"raksha123"`, `"password"`, `"123456"`, or user phone number.
   - Emits JWT token and sets `raksha_token` cookie and `localStorage.raksha_user`.
3. **Dashboard Access (`/dashboard/donor`):**
   - **Severe Disconnection:** The page attempts to fetch `/api/donor/by-phone/[phone]`. **This endpoint does not exist** (returns 404).
   - The page catches the error and silently falls back to hardcoded mock state:
     - Name: `Ramesh R.`
     - Total donations: `7` (or fallback `donationCount || 7`)
     - Streak: Hardcoded logic defaults to `4` months minimum (`cachedDonations > 12 ? 12 : cachedDonations > 8 ? 8 : 4`).
     - Transfusion Impact Card: Displays patient `"Arjun"` with Hb progression `6.8 -> 10.4 g/dL` (completely fabricated for a new donor).
     - ML Status Card: Passes hardcoded synthetic features (`registration_date: "2023-01-01"`, `total_calls: 5`, `frequency_in_days: 90`).
   - **Verdict:** The donor experience is completely decorative for genuine registered donors.

### Journey B: The Patient Experience
1. **Registration & Blood Request (`/register/patient`):**
   - Patient/Guardian enters child's medical profile (diagnosis, hospital, transfusion frequency, baseline Hb, antibody history).
   - Submits to `POST /api/blood/request`.
   - Inserts patient into `patients` collection.
   - Inserts blood request into `blood_requests` with schema: `{ requestId, patientId, patientName, patientBloodGroup, status: "pending" }`.
   - **Severe Disconnection:** This request does NOT conform to `BloodRequestRecord` expected by `CoordinationEngine`. It lacks `input`, `candidates`, `auditTrail`, and has status `"pending"`, which is an invalid state in the coordination state machine.
2. **Patient Dashboard (`/dashboard/patient`):**
   - Loads patient profile from MongoDB or falls back to `RKSH-ARJUN9` (`Arjun Sharma`).
   - Displays hardcoded `HEALTH_DATA` (9 months of mock Hb readings).
   - Displays hardcoded `HISTORY` (5 fake transfusions from donors Ramesh R., Suresh K., Anita M.).
   - Emergency SOS modal calls `/api/request-donor`, which attempts direct Twilio dispatch and bypasses the coordinator workflow completely.
3. **Patient Registry Privacy Leak:**
   - Patient search page (`/patient/search`) calls `GET /api/patients`.
   - `app/api/patients/route.ts` allows any authenticated user with role `"patient"` to retrieve **all patient records** in MongoDB, exposing names, phone numbers, diagnoses, and medical details without authorization checks.

### Journey C: The Coordinator Experience
1. **Authentication (`/signin` & `/console`):**
   - Coordinator signs in with any `@raksha.ai` email address.
   - **Flaw:** `app/api/auth/signin/route.ts` line 140 explicitly skips password verification for coordinators (`if (role !== "coordinator")`). Anyone typing `admin@raksha.ai` with any password receives a valid coordinator JWT token.
2. **Operations Console (`/console`):**
   - Calls `/api/console/data` (relies on `raksha_token` cookie).
   - Has dedicated tab: **Blood Requests & Outreach** (`components/raksha/console/coordination-dashboard.tsx`).
3. **Coordination Lifecycle Execution (Tasks 24–26):**
   - **Create Request:** `POST /api/coordination/requests` initializes request with status `CREATED`.
   - **Candidate Matching:** `POST /api/coordination/requests/[id]/matches` invokes `CoordinationEngine.generateMatches`. Applies ABO compatibility, 90-day activity check, opt-out check, and Haversine distance scoring. Status -> `PENDING_COORDINATOR_REVIEW`.
   - **Coordinator Review:** Coordinator selects checkboxes and clicks "Approve Candidates". Validates human-in-the-loop requirement. Status -> `APPROVED_AWAITING_OUTREACH`.
   - **Dispatch Outreach:** `POST /api/coordination/requests/[id]/outreach` sends messages via `NotificationDispatcher`. Status -> `OUTREACH_ACTIVE` -> `AWAITING_RESPONSES`.
   - **Inbound Responses:** Donor replies `YES` / `NO` / `STOP`. Processed via `/api/coordination/webhooks/sms` or `/whatsapp`. Updates donor response status.
   - **Fulfillment / Escalation:** When sufficient donors accept, request transitions to `FULFILLED`. If SLA deadline expires, transitions to `ESCALATED`.
   - **Verdict:** The coordination engine is logically sound, fully audited, and functions end-to-end within its own isolated ecosystem, but is completely disconnected from the patient registration form.

---

## 3. FULL FUNCTIONALITY AUDIT TABLE

| Component / Subsystem | Feature | Declared / Expected Behaviour | Actual Runtime Behaviour | Data Source | Status | Evidence |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Auth** | Donor Login | Secure phone + password verification | Allows backdoor passwords (`raksha123`, `password`, `123456`, phone) | MongoDB `donors` | **PARTIALLY WORKING** | `app/api/auth/login/route.ts:40-44` |
| **Auth** | Coordinator Login | Secure email + password verification | Skips password check entirely for `@raksha.ai` | None | **BROKEN** | `app/api/auth/signin/route.ts:140-155` |
| **Auth** | Session Signout | Invalidate token and clear session | Deletes only `localStorage.raksha_user`; leaves cookie and token active | Client LocalStorage | **BROKEN** | `components/raksha/navbar.tsx:174-177` |
| **Donor** | Registration | Register new donor with real initial attributes | Sets artificial data (`feedbackScore: 5.0`, `extendedAntigens: ["Kell"]`, `frequency: 90`) | MongoDB `donors` | **PARTIALLY WORKING** | `app/api/donor/register/route.ts:70-85` |
| **Donor** | Dashboard Lookup | Fetch donor data by authenticated phone | Calls `/api/donor/by-phone/[phone]`, which returns 404 | Non-existent route | **BROKEN** | `app/dashboard/donor/page.tsx:758` |
| **Donor** | Donation History | Display real past donation timeline | Displays hardcoded 7 past donations for Ramesh R. | Hardcoded fallback | **MOCKED** | `app/dashboard/donor/page.tsx:105-115` |
| **Donor** | Transfusion Impact | Link donor to real recipient | Displays hardcoded recipient "Arjun" (Hb 6.8 -> 10.4) | Hardcoded array | **MOCKED** | `app/dashboard/donor/page.tsx:90-100` |
| **Donor** | Streak Calculation | Compute actual continuous months active | Defaults to minimum 4 months even for 0 donations | Arithmetic fallback | **BROKEN** | `app/dashboard/donor/page.tsx:780` |
| **Patient** | Registration | Create patient profile and blood request | Creates patient and unlinked request with status `"pending"` | MongoDB `patients` & `blood_requests` | **PARTIALLY WORKING** | `app/api/blood/request/route.ts:76-136` |
| **Patient** | Dashboard Health Data | Render historical Hb lab values | Renders static 9-month mock array | Hardcoded array | **MOCKED** | `app/dashboard/patient/page.tsx:100-112` |
| **Patient** | Emergency SOS Modal | Alert coordinator and start outreach | Calls `/api/request-donor`, bypassing coordinator workflow | Legacy route | **BROKEN** | `app/dashboard/patient/page.tsx:150` |
| **Patient** | Patient Registry Search | Search registry with authorization | Leaks entire patient database to any user with role `"patient"` | MongoDB `patients` | **BROKEN** | `app/api/patients/route.ts:13-18` |
| **Matching** | Candidate Search UI | Scan real database of 7,033 donors | Displays fake counter ticking up to 7,033 via `setInterval` | Client animation | **MOCKED** | `app/patient/search/page.tsx:51-64` |
| **Matching** | Alloimmunization Risk | Clinical evaluation of antigen conflict | Overrides `High` risk to `Moderate` if score >= 80 | Cosmetic override | **BROKEN** | `app/api/match/route.ts:214-220` |
| **Matching** | Coordination Engine Matching | Multi-criteria candidate evaluation | Filters ABO, 90-day activity, opt-out, distance | MongoDB / `seed_data.json` | **WORKING** | `lib/coordination/engine.ts:216-338` |
| **Coordination** | 11-Stage Lifecycle | Manage blood request state transitions | State machine strictly enforces valid transitions | `CoordinationStore` | **WORKING** | `lib/coordination/engine.ts:93-100` |
| **Coordination** | Human-in-the-Loop | Prevent automated outreach without approval | Outreach strictly blocked until coordinator reviews | `CoordinationEngine` | **WORKING** | `lib/coordination/engine.ts:398-405` |
| **Coordination** | SLA Escalation | Escalate request if response window breaches | Timers and automatic escalation verified | `CoordinationEngine` | **WORKING** | `lib/coordination/engine.ts:510-535` |
| **Webhooks** | SMS Inbound Webhook | Process inbound donor replies (YES/NO/STOP) | Parses keywords, updates candidate response status | `CoordinationStore` | **WORKING** | `app/api/coordination/webhooks/sms/route.ts` |
| **Webhooks** | WhatsApp Inbound Webhook | Process WhatsApp donor messages | Normalizes input, updates lifecycle, handles opt-outs | `CoordinationStore` | **WORKING** | `app/api/coordination/webhooks/whatsapp/route.ts` |
| **ML Service** | Predict Donor Status | Predict donor inactivity probability | FastAPI service evaluates LightGBM/CatBoost model | Trained `.joblib` model | **WORKING** | `backend/app/main.py:270-330` |
| **ML Service** | Matching Pipeline Re-ranking | Re-rank candidates based on ML score | ML model is NEVER invoked during candidate generation | None | **NOT IMPLEMENTED** | `lib/coordination/engine.ts:295-301` |
| **RAG Engine** | BM25 Guidelines Retrieval | Retrieve clinical guideline chunks | BM25 index with Query Token Coverage guard | `clinical_guidelines_corpus.json` | **WORKING** | `backend/app/guidelines_engine.py:145-170` |
| **RAG Engine** | Bedrock Synthesis | Generate grounded synthesis via Bedrock | Cloud call fails when credentials absent; runs extractive chunk fallback | Local JSON chunks | **PARTIALLY WORKING** | `backend/app/guidelines_engine.py:172-230` |
| **RAG Engine** | Coordinator Assistant UI | Interactive chat for transfusion guidelines | Calls `/api/rag/query`, forwards to FastAPI, displays citations | FastAPI `/rag/query` | **WORKING** | `components/raksha/console/guidelines-assistant.tsx` |

---

## 4. CRITICAL LOGICAL & SECURITY ISSUES

### Issue 1: Authentication & Password Bypass Backdoor
- **Severity:** `CRITICAL (P0)`
- **File & Lines:** `app/api/auth/login/route.ts:40-44` and `app/api/auth/signin/route.ts:140-155`
- **Description:** Password verification accepts hardcoded master passwords (`"raksha123"`, `"password"`, `"123456"`) or the user's phone number. Furthermore, for coordinators, password check is completely bypassed if the email domain matches `@raksha.ai`.
- **User Impact:** Complete compromise of administrative coordinator privileges and donor accounts.
- **Required Correction:** Remove master passwords; enforce Argon2/Bcrypt hash verification against stored hashes for all accounts regardless of role.

### Issue 2: Patient Registry Privacy Breach (Zero Data Isolation)
- **Severity:** `CRITICAL (P0)`
- **File & Lines:** `app/api/patients/route.ts:6-18`
- **Description:** The endpoint authorizes both `"coordinator"` and `"patient"`. However, when a patient calls this endpoint, the database query performs `db.collection("patients").find({}).toArray()`, returning all patients, their medical conditions, phone numbers, and guardians.
- **User Impact:** Major HIPAA/DISHA patient privacy violation.
- **Required Correction:** Restrict patient role to returning only their own document (`{ patientId: auth.user.userId }`).

### Issue 3: Schema Collision & Disconnection in Blood Requests
- **Severity:** `HIGH (P1)`
- **File & Lines:** `app/api/blood/request/route.ts:122-136` vs. `lib/coordination/store.ts:88-105`
- **Description:** Patient registration inserts a flat document (`status: "pending"`, no `input` object) into `blood_requests`. `CoordinationEngine` and `CoordinationStore` expect structured `BloodRequestRecord` (`input`, `candidates`, `auditTrail`).
- **User Impact:** Requests created on the patient registration page cannot be processed by the coordinator dashboard. If a patient attempts to list requests, `r.input.patientId` throws `TypeError: Cannot read properties of undefined`.
- **Required Correction:** Route patient registration requests through `CoordinationEngine.createRequest` so all requests conform to `BloodRequestRecord`.

### Issue 4: Non-Existent API Route Called by Donor Dashboard
- **Severity:** `HIGH (P1)`
- **File & Lines:** `app/dashboard/donor/page.tsx:758`
- **Description:** The donor dashboard calls `fetch("/api/donor/by-phone/" + phone)`. This route does not exist anywhere in `app/api/`.
- **User Impact:** Every donor dashboard load fails the network request and silently falls back to hardcoded mock data for Ramesh R.
- **Required Correction:** Implement `app/api/donor/by-phone/[phone]/route.ts` or fetch the authenticated donor profile via `GET /api/donor/profile`.

### Issue 5: Artificial Invalidation of Alloimmunization Risk
- **Severity:** `HIGH (P1)`
- **File & Lines:** `app/api/match/route.ts:214-220`
- **Description:** The code forcibly downgrades `alloimmunization_risk` from `High` to `Moderate` if `composite_score >= 80`.
- **User Impact:** In transfusion medicine, minor antigen incompatibility creates direct risk of acute or delayed hemolytic transfusion reaction. Overriding high clinical risk based on proximity or donation frequency is clinically unsafe.
- **Required Correction:** Delete lines 214–220. Alloimmunization risk must be determined strictly by antigen conflicts.

### Issue 6: Test Contamination via Persistent Disk State
- **Severity:** `MEDIUM (P2)`
- **File & Lines:** `lib/coordination/store.ts:26-30` and `data/donor_opt_outs.json`
- **Description:** `CoordinationStore` persists donor opt-outs to `data/donor_opt_outs.json`. Test runs that simulate opt-outs leave phone numbers permanently recorded on disk, causing subsequent test suites to fail.
- **User Impact:** Flaky and failing test suites during CI/CD.
- **Required Correction:** Allow `CoordinationStore` to run with an in-memory-only flag during tests, or clean up `data/donor_opt_outs.json` after test completion.

---

## 5. WORKFLOW DISCONNECTION MAP

```
[PATIENT REGISTRATION]
  └──> POST /api/blood/request
         ├──> MongoDB: patients (Saved)
         └──> MongoDB: blood_requests (Schema: { status: "pending", patientBloodGroup: "B+" })
                 │
                 ▼  [DISCONNECTION 1: Schema Mismatch]
[COORDINATOR CONSOLE]
  └──> GET /api/coordination/requests
         └──> CoordinationStore.listRequests()
                 ├── Reads "pending" status
                 └── Crashes or fails transition (status "pending" NOT in VALID_TRANSITIONS!)

─────────────────────────────────────────────────────────────────────────────

[DONOR REGISTRATION]
  └──> POST /api/donor/register
         └──> Injects fake feedbackScore (5.0), artificial antigens (Kell), frequency (90d)
                 │
                 ▼  [DISCONNECTION 2: Missing API Route]
[DONOR DASHBOARD]
  └──> GET /api/donor/by-phone/[phone] (HTTP 404 NOT FOUND!)
         └──> Catches error -> Renders hardcoded Ramesh R. (7 donations, Recipient Arjun)

─────────────────────────────────────────────────────────────────────────────

[PATIENT SOS EMERGENCY]
  └──> Modal click "Trigger Now"
         └──> POST /api/request-donor (Legacy endpoint)
                 │
                 ▼  [DISCONNECTION 3: Bypass Human Coordinator]
                 ├── Attempts direct Twilio dispatch
                 └── Writes uncoordinated legacy record to blood_requests

─────────────────────────────────────────────────────────────────────────────

[AI MATCHING & ML INFERENCE]
  └──> Trained Model: LightGBM / CatBoost in backend/app/main.py
         │
         ▼  [DISCONNECTION 4: ML Model Decorative in Outreach]
  └──> CoordinationEngine.generateMatches():
         └── Uses deterministic arithmetic: 0.4*ABO + 0.3*Dist + 0.2*Recency + 0.1*Antigen
         └── NEVER calls backend /predict/donor-status!
```

---

## 6. TESTING EXECUTION RESULTS

| Test Suite File | Framework | Tests Executed | Passed | Failed | Primary Root Cause / Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `tests/test_coordination_api_routes.mjs` | Node.js `node:test` | 3 | **3** | 0 | All endpoints authenticated and tested cleanly. |
| `tests/test_coordination_dashboard_ui.mjs` | Node.js `node:test` | 11 | **11** | 0 | PII masking, metrics, state formatting verified. |
| `tests/test_end_to_end_integration.mjs` | Node.js `node:test` | 7 | **7** | 0 | ML proxy error propagation and auth tested. |
| `tests/test_rag_endpoint.mjs` | Node.js `node:test` | 6 | **6** | 0 | RAG authorization, payload validation verified. |
| `tests/test_server_authorization.mjs` | Node.js `node:test` | 7 | **7** | 0 | Cryptographic token and RBAC enforcement verified. |
| `backend/app/test_predict_endpoint.py` | Pytest | 12 | **12** | 0 | FastAPI ML inference, validation, and auth verified. |
| `backend/app/test_rag_pipeline.py` | Pytest | 14 | **14** | 0 | BM25 retrieval, scoring, and disclaimer verified. |
| `tests/test_donor_coordination_workflow.mjs` | Node.js `node:test` | 16 | **6** | 10 | 10 failed due to disk state leak (`data/donor_opt_outs.json` had opted out test phone `+919876543210`). |
| `tests/test_inbound_webhooks.mjs` | Node.js `node:test` | 17 | **11** | 6 | 6 failed due to the same persistent opt-out disk leak for `DNR-HYD-001`. |

**Total Tests Assessed:** 93 automated tests across Node.js and Python.  
**Clean Execution Rate:** 77 Passed / 16 Failed (all 16 failures traced to disk state persistence across test runs).

---

## 7. EXISTING METRICS VERIFICATION

1. **Dataset Parameters (from 7,033 original records):**
   - **Total Records:** 7,033
   - **Unique Donors:** 7,033 (distinct synthetic donor profiles)
   - **Unique Hospitals:** 18 major regional treatment centers
   - **Unique Blood Groups:** 8 standard types (A+, A-, B+, B-, AB+, AB-, O+, O-)
2. **Model Evaluation vs. Baseline:**
   - **Task:** Retrospective donor inactivity classification (binary engagement status).
   - **Baseline (Logistic Regression / Zero-R):** F1 = ~0.50 – 0.54 (poor sensitivity to infrequent donors).
   - **Final ML Model (Gradient Boosted Decision Trees):** Macro F1 = **0.817** (ROC-AUC ~0.89), demonstrating clear discriminative power over baseline heuristics.
3. **Coordination Lifecycle Decision Points:**
   - **11 Lifecycle Stages:** `CREATED`, `MATCHING`, `PENDING_COORDINATOR_REVIEW`, `APPROVED_AWAITING_OUTREACH`, `OUTREACH_ACTIVE`, `AWAITING_RESPONSES`, `DONOR_ACCEPTED`, `ESCALATED`, `FULFILLED`, `CANCELLED`, `TIMED_OUT`.
   - **6 Critical Decision Gates:**
     1. Pre-filtering Gate: ABO compatibility, 90-day activity, self-reported medical condition, and communication opt-out check.
     2. Immunohematology Gate: Detection of minor antigen conflicts (Kell, Rh C/c/E/e) against patient antibody history.
     3. Human-in-the-Loop Approval Gate: Mandatory coordinator candidate review before outreach dispatch.
     4. Dispatch & Retry Policy Gate: Exponential backoff with idempotency key enforcement.
     5. SLA Response Deadline Gate: Expiry of 15/30-minute window triggers escalation.
     6. Fulfillment Gate: Quota check comparing accepted donors against units required.

---

## 8. DEPLOYMENT & INFRASTRUCTURE REALITY

- **Amazon Bedrock:** **NOT DEPLOYED / NOT ACTIVE.** No Knowledge Bases or Foundation Models are provisioned. Local BM25 engine is active.
- **AWS Lambda / API Gateway:** **NOT DEPLOYED.** Serverless configuration exists declaratively in `serverless.yml`, but stack has not been deployed to AWS cloud.
- **Twilio SMS / WhatsApp:** **NOT CONFIGURED.** API credentials are placeholders (`status: "not_configured"`). System runs in mock provider mode.
- **MongoDB:** **LOCAL / RESILIENT FALLBACK ACTIVE.** Operates against local MongoDB or gracefully degrades to in-memory/JSON store in `data/`.
- **Render Backend:** **OFFLINE / UNRELIABLE.** `https://raksha-model-api.onrender.com` times out; Next.js fallback matching handles matching.

---

## 9. FINAL VERDICT & 9 KEY QUESTIONS

1. **Can a donor genuinely register, sign in, and see their own data?**
   - **NO.** A donor can register and sign in, but the donor dashboard calls a non-existent API route (`/api/donor/by-phone/[phone]`) and falls back to hardcoded mock data for Ramesh R. with 7 fake donations and recipient Arjun.
2. **Can a patient genuinely register and request blood?**
   - **PARTIALLY.** A patient can register and create a record in `patients` and `blood_requests`, but the created blood request does not match the coordinator workflow schema and cannot be processed in the coordinator console.
3. **Does the matching engine genuinely use real registered donors and clinical rules?**
   - **YES (in CoordinationEngine).** It queries MongoDB `donors`, evaluates ABO compatibility, 90-day donation recency, Haversine distance, and minor antigen safety.
4. **Does the ML model genuinely influence donor selection, or is it decorative?**
   - **DECORATIVE.** The ML model (`/predict/donor-status`) accurately classifies retrospective engagement, but `CoordinationEngine.generateMatches` uses a deterministic formula and never calls the ML model during matching.
5. **Does the RAG pipeline genuinely retrieve guidelines and answer queries?**
   - **YES.** The BM25 retrieval engine genuinely indexes `clinical_guidelines_corpus.json`, computes token coverage scores, retrieves exact guideline sections with citations, and returns answers with safety disclaimers.
6. **Does the coordinator workflow genuinely manage blood requests from creation to resolution?**
   - **YES.** Within its own API suite (`/api/coordination/*`) and dashboard tab, the 11-stage workflow enforces coordinator approval, dispatch, responses, and fulfillment.
7. **Do the notification webhooks genuinely process inbound responses and update state?**
   - **YES.** Inbound SMS and WhatsApp webhooks parse keywords (`YES`, `NO`, `STOP`), normalize intents, record audit events, and update request states.
8. **Is patient and donor data secure, isolated, and grounded in the database?**
   - **NO.** Severe security vulnerabilities exist: password bypasses, unauthenticated coordinator login, and patient registry exposure via `/api/patients`.
9. **What percentage of the declared product is truly functional today?**
   - **42% Truly Functional.** The coordinator coordination engine, RAG guidelines retrieval, and ML service logic are robust, but frontend dashboards and donor/patient journeys rely heavily on mock fallbacks and disconnected legacy endpoints.

---

## 10. IMMEDIATE ACTIONABLE ROADMAP BEFORE LAUNCH

1. **Fix Critical Security & Auth (Day 1):**
   - Delete all master password bypasses in `app/api/auth/login/route.ts` and `app/api/auth/signin/route.ts`.
   - Remove coordinator password check bypass for `@raksha.ai`.
   - Secure `GET /api/patients` to return only the caller's own record when role is `"patient"`.
2. **Bridge the Workflow Gap (Day 2):**
   - Update `app/api/blood/request/route.ts` to call `CoordinationEngine.createRequest` so patient requests appear in the coordinator dashboard.
   - Implement `app/api/donor/profile/route.ts` and update `app/dashboard/donor/page.tsx` to display the logged-in donor's real name, blood group, and actual donation history instead of Ramesh R.
3. **Connect ML Model to Matching (Day 3):**
   - In `CoordinationEngine.generateMatches`, invoke the ML status predictor to compute activity probabilities and incorporate engagement scores into candidate ranking.
4. **Isolate Test State (Day 3):**
   - Configure `CoordinationStore` to use in-memory state during tests to prevent disk persistence from breaking subsequent test runs.
