# RakshAI — Limitations & Operational Constraints

In accordance with engineering rigor and scientific integrity, this document provides an explicit, transparent accounting of current system limitations, simulated boundaries, and operational assumptions.

---

## 1. Cloud vs. Local Implementations

### AWS Infrastructure (Simulated / Local Mode)
- **Current State**: The repository is engineered to run locally with zero cloud spending ($0.00).
- **Bedrock Knowledge Bases / OpenSearch Serverless**: While infrastructure code (`serverless.yml`, Lambda templates) exists, active retrieval in the application is currently powered by a **local BM25 retrieval engine** (`backend/app/guidelines_engine.py`). No AWS Bedrock API calls or vector databases are billed.
- **Amazon SNS**: Outbound SMS messaging uses a pluggable adapter. In development and automated tests, `MockNotificationProvider` is the active provider. `AwsSnsNotificationProvider` is implemented and verified for E.164 payload structure, but live AWS SMS sending is deactivated.

### Twilio & Meta WhatsApp Messaging (Mock Adapters)
- **Current State**: Inbound webhook processing, signature verification, and intent normalization are fully implemented and cryptographically tested.
- **Paid Subscriptions**: No active paid Twilio phone numbers or Meta WhatsApp Business Cloud API numbers are bound. Tests and local demonstrations use simulated cryptographic payloads. Real-world activation requires providing live API credentials in `.env.local`.

### Database & Persistence (Fail-Closed in Production)
- **Current State**: `CoordinationStore` and auth/signup routes persist state in MongoDB Atlas (`blood_requests`, `donor_opt_outs`, `webhook_dedup`, `coordination_idempotency`, `patients`, `donors`, `revoked_sessions`, `email_verifications`). In production and normal local development, persistence is **fail-closed**: if MongoDB is unreachable, requests return HTTP `503` (`CoordinationPersistenceUnavailableError` / `DatabasePersistenceUnavailableError`) rather than falling back to local files. In-memory/JSON backing stores (`data/`) are restricted strictly to automated tests (`NODE_TEST_CONTEXT`).

---

## 2. Machine Learning Model Boundaries

- **Dataset Specificity**: The XGBoost classifier was trained exclusively on the **Blood Warriors dataset** (7,033 records), which reflects donor demographics, donation intervals, and contact patterns primarily in Hyderabad and Telangana, India.
- **Geographic Generalization**: Performance in other geographic regions (with different blood donation cultures, public transit dynamics, or telecommunications habits) has not been clinically evaluated and would require localized re-calibration.
- **Decision Support Role & Ranking Policy**:
  - **Hard Clinical Filters First:** Opt-out status, ABO compatibility, medical eligibility, distance, 90-day donation interval, and minor antigen matching (`isAntigenCompatible`) are enforced before the ML service is ever called. Incompatible donors are never scored or promoted.
  - **Assistive Weight (`0.15`):** For compatible candidates, the model provides a small assistive score (`finalScore = Math.round(clinicalScore + mlDonorStatusScore * 0.15)`).
  - **Graceful Degradation:** Match requests never fail when the ML service is unavailable or times out; ranking automatically falls back to deterministic `clinicalScore`.
  - **It does not make clinical decisions, does not determine donor health, and never replaces donor blood screening.**

---

## 3. Clinical & Medical Disclaimer

- **Decision Support Only**: RakshAI is a care-coordination and clinical decision-support tool. It is **not** a diagnostic device, laboratory information management system (LIMS), or autonomous transfusion device.
- **Immunohematology Verification**: Automated minor antigen screening (e.g., Kell, C, c, E, e) is intended to highlight potential alloimmunization risks. Hospital blood bank cross-matching and Coombs tests remain mandatory clinical prerequisites prior to any blood transfusion.
- **Human Oversight**: The software strictly prevents autonomous donor outreach. A licensed care coordinator or physician must approve any outreach or transfusion arrangement.
