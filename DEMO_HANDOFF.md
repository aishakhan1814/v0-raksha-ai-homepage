# RakshAI Local Demo Handoff

Concise guide to run, walk through, and verify the isolated local **RakshAI Phase 2A + Original Patient/Donor UI** demonstration against `raksha_demo`.

> **Safety & Isolation Notice:** Use local MongoDB (`127.0.0.1:27017/raksha_demo`) and synthetic demo accounts only. Never run demo seeding or demo sessions against MongoDB Atlas or production databases, and never expose or commit local passwords or JWT secrets.

---

## 1. Local Startup Instructions

1. Ensure local `mongod` is listening on `127.0.0.1:27017` with `raksha_demo` already seeded (do **not** reseed if preserving existing demo records).
2. Set shell-only environment variables (leave `.env.local` unchanged) and start the local Next.js server:

```powershell
$bytes = New-Object byte[] 48
[System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$env:JWT_SECRET = [Convert]::ToBase64String($bytes)
$env:MONGODB_URI = "mongodb://127.0.0.1:27017/raksha_demo"
$env:MONGODB_DB_NAME = "raksha_demo"
$env:ENABLE_DEMO_MODE = "true"
$env:NEXT_PUBLIC_DEMO_MODE = "true"
npx next dev -H 127.0.0.1 -p 3000
```

3. Open the demo entry point at `http://127.0.0.1:3000/demo` (or sign in directly at the role URLs below).

---

## 2. Role Login Routes & Demo Accounts

Use the local password configured via `DEMO_ACCOUNT_PASSWORD` when the `raksha_demo` accounts were seeded (never store or display passwords in docs or screenshots):

| Role | Entry Route | Seeded Demo Account | Target Portal |
|---|---|---|---|
| **Patient** | `/signin` (select **PATIENT / FAMILY**) | `demo.patient@demo.rakshai.local` (`PAT-DEMO-001`) | `/dashboard/patient` |
| **Coordinator** | `/demo/coordinator` | `demo.coordinator@demo.rakshai.local` (`COORD-DEMO-01`) | `/demo/coordinator` |
| **Shortlisted Donor** | `/signin?accountType=donor` (select **DONOR**) | `demo.donor103@demo.rakshai.local` (`DNR-DEMO-103`, `101`–`107` are login-enabled) | `/dashboard/donor` |
| **Lab** | `/demo/lab` | `demo.lab@demo.rakshai.local` (`LAB-DEMO-01`) | `/demo/lab` |
| **Blood Centre** *(optional C2)* | `/demo/blood-centre` | `demo.bloodcentre@demo.rakshai.local` (`BC-DEMO-01`) | `/demo/blood-centre` |

> **Browser Session Note:** In a single browser profile, signing into multiple roles sequentially requires clicking **Sign Out** before switching accounts (shared cookie jar on `127.0.0.1:3000`). For concurrent multi-tab polling without sign-out, use separate browser profiles.

---

## 3. Verified Click-by-Click Demo Sequence (`REQ-1798106792971-7ED403`)

1. **Patient Request Submission (`/signin` → `/dashboard/patient`)**
   - Sign in as `PAT-DEMO-001` (`PATIENT / FAMILY`).
   - Click **`+ Create Blood Request`** to open `PatientBloodRequestForm`.
   - Select **Required Blood Group**: `B+`, **Units Required**: `1`, **Urgency**: `URGENT`, **Care Location Preset**: `Kukatpally, Hyderabad` (populates `Kukatpally, Hyderabad`, `Apollo Clinic Kukatpally`, `17.4948`, `78.3996`).
   - Click **`Submit Blood Request`** once. Confirm banner `Request ID: REQ-1798106792971-7ED403 · Status: CREATED` and timeline entry (`Request Submitted`).

2. **Coordinator Claim, Gate 2 Review, Match & Outreach (`Sign Out` → `/demo/coordinator`)**
   - Sign in as `COORD-DEMO-01`.
   - Open **`New / Unclaimed`** → click **`Open Request`** on `REQ-1798106792971-7ED403`.
   - Click **`C1: Claim Request`** and accept the confirmation prompt (`Assigned Coordinator: COORD-DEMO-01`).
   - Click **`Run Top-5 Matching`** to verify fail-closed **`Gate 2 Clinical Review Required (Unverified Antibody History)`** (`PENDING_COORDINATOR_REVIEW`).
   - Click **`Verify Negative Antibody Screen & Run Top-5 Matching`** and confirm to generate **Canonical Top-5 Shortlist & Responses (5)**.
   - Ensure **only** one login-enabled donor in `DNR-DEMO-101`–`DNR-DEMO-107` is checked (`#1 DNR-DEMO-103 · Rohan Verma (B+) · 0.9 km · P=99`).
   - Click **`Approve Selected (1)`**, then **`Send Outreach`** (`AWAITING_RESPONSES`, `DNR-DEMO-103` → `PENDING`).

3. **Donor Outreach Acceptance (`Sign Out` → `/signin?accountType=donor` → `/dashboard/donor`)**
   - Sign in as `DNR-DEMO-103` (`demo.donor103@demo.rakshai.local`).
   - Locate `REQ-1798106792971-7ED403` under **Action required** (`1 pending`) and **Donor Notification Center**.
   - Click **`Accept Outreach`** (`ACCEPTED_FULFILLED`; `Action required` clears to `0 pending`).
   - Sign out and sign back into `/demo/coordinator` as `COORD-DEMO-01` → verify unread `Donor Accepted` notification and **`ACCEPTED`** status on `DNR-DEMO-103`.

4. **Appointment, Pre-Lab PDF & Coordinator Review (`/demo/coordinator` ↔ `/demo/lab`)**
   - On `REQ-1798106792971-7ED403`, open the **`Appointment & Prep`** tab and click **`Send Appointment & Preparation Instructions`** (`Scheduled · Notified Donor`).
   - Sign out → open `/demo/lab` as `LAB-DEMO-01`. Under **`1. Pre-Lab Result & Synthetic PDF Submission`**, locate `REQ-1798106792971-7ED403` (`DNR-DEMO-103`, assigned to `COORD-DEMO-01`) and click **`Submit Pre-Lab Result & Synthetic PDF`** (`LABRPT-1798115741084-B8F64D` created; `CLEARED`, `NEGATIVE`, `COMPATIBLE`).
   - Sign out → return to `/demo/coordinator` as `COORD-DEMO-01`. Verify `Pre-Lab Report Ready` notification, open **`Pre-Lab & Decision (1)`**, verify **`Open Synthetic PDF`** (`application/pdf`, `1654` bytes), and click **`Decision: PROCEED`**.

5. **Final Patient Timeline & Role Isolation (`Sign Out` → `/signin` → `/dashboard/patient`)**
   - Sign back in as `PAT-DEMO-001` on `/dashboard/patient`.
   - Confirm `REQ-1798106792971-7ED403` shows `ACCEPTED_FULFILLED` with patient-safe milestones (`Request Submitted`, `Coordinator Assigned`, `Compatibility Check`, `Donors Invited`, `Donor Accepted`) and **no** lab reports or donor PII.

---

## 4. Verification Screenshots (`artifacts/demo-verification/`)

All 16 screenshots below are local-only verification captures stored in `artifacts/demo-verification/` (excluded from Git commits):

1. `01-patient-dashboard-fixed.png` — Clean `/dashboard/patient` icons, KPIs, countdown, and `+ Create Blood Request`
2. `02-patient-create-request-form-open.png` — `PatientBloodRequestForm` expanded inside `/dashboard/patient`
3. `03-patient-create-request-filled.png` — Form filled (`B+`, `1` unit, `URGENT`, `Kukatpally, Hyderabad`)
4. `04-patient-request-submitted-timeline.png` — Submission toast/banner for `REQ-1798106792971-7ED403`
5. `05-patient-timeline-top.png` — Top timeline card (`REQ-1798106792971-7ED403 · CREATED`)
6. `06-coordinator-new-unclaimed-queue.png` — Coordinator `New / Unclaimed (1)` queue entry
7. `07-coordinator-gate2-review.png` — Fail-closed Gate 2 antibody review card
8. `08-coordinator-shortlist-ranked.png` — Canonical Top-5 shortlist (`#1 DNR-DEMO-103` at `0.9 km`, `P=99`)
9. `09-coordinator-shortlist-outreach.png` — Selected donor approved and outreach dispatched (`AWAITING_RESPONSES`)
10. `10-donor-outreach-pending.png` — `/dashboard/donor` `Action required` card (`DNR-DEMO-103`)
11. `11-donor-outreach-accepted.png` — Confirmation after clicking `Accept Outreach`
12. `12-coordinator-donor-accepted.png` — Coordinator shortlist showing `DNR-DEMO-103` as `ACCEPTED`
13. `13-coordinator-appointment-scheduled.png` — Appointment & hospital-approved prep instructions saved
14. `14-lab-prelab-submitted.png` — `/demo/lab` pre-lab report `LABRPT-1798115741084-B8F64D` submitted
15. `15-coordinator-prelab-decision-proceed.png` — Coordinator read-only report + `Decision: PROCEED` recorded
16. `16-patient-final-timeline.png` — Final `/dashboard/patient` timeline (`ACCEPTED_FULFILLED`, no lab/donor leakage)

---

## 5. Verification Status & Known Limitations

- **Verified via Live Browser (`REQ-1798106792971-7ED403`):**
  - Original `/dashboard/patient` UI fixes, `Create Blood Request`, coordinator claim (`C1`), fail-closed Gate 2 antibody review, Top-5 deterministic shortlist, login-enabled donor outreach (`DNR-DEMO-103`), original `/dashboard/donor` acceptance, coordinator confirmation, appointment/prep scheduling, lab pre-lab PDF submission, coordinator PDF download (`HTTP 200`, `application/pdf`) + `PROCEED` decision, and final `/dashboard/patient` privacy/isolation (`GET .../pre-lab` returned `HTTP 403` as `PAT-DEMO-001`).
- **Verified via Automated Tests / Build (Not Exercised End-to-End in Live Browser):**
  - **12 targeted Node test suites (`87/87` passed, `0` failed, `0` skipped)**, **`npx tsc --noEmit` (exit `0`)**, and **`npm run build` (exit `0`)**.
  - **Unverified in live browser clicks:** Emergency **SOS** modal (`POST /api/request-donor` scope/deferral fallback tested automatically), **Blood Centre C2** unit collection (`/demo/blood-centre`), **Lab C3** crossmatch & unit release, and the final **`Complete Request` → `COMPLETED`** transition.
- **Known Limitations:**
  - Single-profile Chromium verification shares one session cookie jar on `127.0.0.1:3000`, so roles were tested sequentially via Sign Out / Sign In.
  - Electron webview renders the inline PDF `<iframe>` blank visually; opening the PDF endpoint directly (`Open Synthetic PDF`) serves valid `application/pdf`.
  - Notifications and outreach are local database + in-app polling only (mock email/SMS providers; no live Twilio/WhatsApp or production deployment changes).
