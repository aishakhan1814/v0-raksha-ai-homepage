# RakshAI 30-Donor Synthetic Demonstration Dataset

## Overview

- **Institution scope:** Apollo Hospitals, Hyderabad (single-institution Hyderabad deployment; all 30 donors are located in Hyderabad localities, `Telangana`).
- **Dataset file:** `data/demo/rakshai_30_donors.json`
- **Seed script:** `scripts/demo/seed-rakshai-30-donors.mjs`
- **Target database:** Local MongoDB `raksha_demo` (`donors` collection)
- **Isolation tags on all 30 records:**
  - `isDemo: true`
  - `demoLabel: "SIMULATED_ACADEMIC_DEMO"`
  - `organizationId: "ORG-DEMO-LOCAL"` (`orgId: "ORG-DEMO-LOCAL"`)
  - `siteId: "SITE-DEMO-01"`

All names, emails (`@demo.rakshai.local`), phone numbers (`+919000010101`–`+919000010130`), and clinical histories are strictly synthetic.

## Hyderabad Geographic Distribution

All 30 records use `city: "<Locality>, Hyderabad"`, `locality: "<Locality>"`, `state: "Telangana"`, and verified coordinates compatible with `resolveMatchCoordinates()` (`lib/coordination/engine.ts`). Ambiguous locality names (`Rachabowli`, `Ambedkar Nagar`) were excluded in favor of verified Hyderabad localities (`Gachibowli`, `Jubilee Hills`, etc.):

- **Jubilee Hills** (`17.4165, 78.4382`): `DNR-DEMO-101`, `DNR-DEMO-123` (2)
- **Banjara Hills** (`17.4150, 78.4400`): `DNR-DEMO-102`, `DNR-DEMO-124` (2)
- **Kukatpally** (`17.4865, 78.3994`): `DNR-DEMO-103`, `DNR-DEMO-118` (2)
- **Kokapet** (`17.3956, 78.3347`): `DNR-DEMO-104`, `DNR-DEMO-120` (2)
- **Gachibowli** (`17.4372, 78.3444`): `DNR-DEMO-105`, `DNR-DEMO-119` (2)
- **Madhapur** (`17.4417, 78.3917`): `DNR-DEMO-106`, `DNR-DEMO-121` (2)
- **Kondapur** (`17.4670, 78.3670`): `DNR-DEMO-107`, `DNR-DEMO-122` (2)
- **Ameerpet** (`17.4348, 78.4480`): `DNR-DEMO-108`, `DNR-DEMO-125` (2)
- **Begumpet** (`17.4449, 78.4694`): `DNR-DEMO-109`, `DNR-DEMO-126` (2)
- **Somajiguda** (`17.4289, 78.4553`): `DNR-DEMO-110`, `DNR-DEMO-127` (2)
- **Manikonda** (`17.4069, 78.3701`): `DNR-DEMO-111`, `DNR-DEMO-128` (2)
- **Tolichowki** (`17.3744, 78.4417`): `DNR-DEMO-112`, `DNR-DEMO-129` (2)
- **Mehdipatnam** (`17.3959, 78.4312`): `DNR-DEMO-113`, `DNR-DEMO-130` (2)
- **Miyapur** (`17.4981, 78.3567`): `DNR-DEMO-114` (1)
- **Uppal** (`17.3800, 78.5500`): `DNR-DEMO-115` (1)
- **LB Nagar** (`17.3484, 78.5509`): `DNR-DEMO-116` (1)
- **Dilsukhnagar** (`17.3688, 78.5246`): `DNR-DEMO-117` (1)

## Dataset Composition

- **Total records:** 30 (`DNR-DEMO-101` through `DNR-DEMO-130`)
- **Login-enabled donor accounts:** 7 (`DNR-DEMO-101` through `DNR-DEMO-107`)
  - Passwords are **not** stored in `data/demo/rakshai_30_donors.json`.
  - During seeding, `seed-rakshai-30-donors.mjs` requires `DEMO_ACCOUNT_PASSWORD` (minimum 12 characters), hashes it with `hashPasswordSync()` (`lib/auth.ts`), stores only `passwordHash` in MongoDB, and prints the 7 credentials to the local terminal only after successful seeding.
- **Matching-only donor records:** 23 (`DNR-DEMO-108` through `DNR-DEMO-130`, `loginEnabled: false`, no `passwordHash`).

## Blood Group Coverage

All eight ABO/RhD blood groups are represented:

- `O+` (7): `DNR-DEMO-101`, `109`, `111`, `116`, `119`, `122`, `128`
- `A+` (4): `DNR-DEMO-102`, `112`, `117`, `124`
- `B+` (6): `DNR-DEMO-103`, `110`, `113`, `118`, `125`, `129`
- `AB+` (3): `DNR-DEMO-104`, `115`, `127`
- `O-` (3): `DNR-DEMO-105`, `114`, `126`
- `B-` (2): `DNR-DEMO-106`, `121`
- `AB-` (2): `DNR-DEMO-107`, `123`
- `A-` (3): `DNR-DEMO-108`, `120`, `130`

## Clinical & Operational Scenarios Covered

| Scenario | Donor IDs | Expected Engine Behaviour |
|---|---|---|
| Explicit `FIRST_TIME` (valid, no `lastDonated`) | `103`, `107`, `115`, `123`, `129` | `PASS` (subject to consent/distance/antigen) |
| Valid `PREVIOUS_DONOR` (> 90 days ago) | `101`, `102`, `104`, `105`, `108`, `120`, `121`, `122`, `124`, `125`, `126`, `128`, `130` | `PASS` (subject to consent/distance/antigen) |
| Too-recent `PREVIOUS_DONOR` (< 90 days) | `106`, `113` | `EXCLUDE` (`inactive`) |
| Missing `donationHistoryType` | `116` | `REVIEW` (`MISSING_DONATION_HISTORY`) |
| `PREVIOUS_DONOR` missing `lastDonated` | `118` | `REVIEW` (`MISSING_DONATION_HISTORY`) |
| `FIRST_TIME` with unexpected `lastDonated` | `117` | `REVIEW` (`INCONSISTENT_DONATION_HISTORY`) |
| Varied `hasConditions` (`"no"`, `"No"`, `"NO"`, `"yes"`, `"Yes"`) | `"yes"` (`114`), `"Yes"` (`119`); others `"no"`/`"No"`/`"NO"` | `"yes"`/`"Yes"` excluded (`conditions`); others pass |
| `consentNotify: false` | `106`, `109`, `114`, `119`, `123` | `EXCLUDE` (`consent_blocked`) |
| Known negative antigens (`K-`, `E-`, etc.) | `101`, `105`, `108`, `124`, `125`, `128`, `130`, etc. | `PASS` when compatible with patient antibodies |
| Conflicting antigen markers (`K+`, `E+`, `C+`) | `110` (`K+`, `E+`), `127` (`C+`) | `EXCLUDE` (`antigen_fail`) for matching patient antibody |
| Missing/empty extended antigens (`null` / `[]`) | `111` (`null`), `129` (`[]`) | `REVIEW` (`UNKNOWN_DONOR_ANTIGENS`) when patient has recorded antibodies |
| Partial/unknown antigen marker coverage | `112` (`["K-"]` only) | `REVIEW` (`UNKNOWN_DONOR_ANTIGENS`) for non-K patient antibodies |
| XGBoost 8-feature completeness vs missing | Repeat donors carry all 8 fields; first-time/incomplete (`103`, `107`, `115`, `116`, `117`, `123`, `129`) omit `cycle_of_donations`/`frequency_in_days` | ML is skipped when features are missing and never alters operational ranking (`ML_RANKING_WEIGHT = 0`) |

## Usage

### Dry-Run Validation (No MongoDB Connection)

```powershell
node --experimental-strip-types scripts/demo/seed-rakshai-30-donors.mjs --dry-run
```

### Local Demo Seeding (Requires `raksha_demo` on localhost)

```powershell
$env:ENABLE_DEMO_MODE="true"
$env:MONGODB_URI="mongodb://127.0.0.1:27017/raksha_demo"
$env:DEMO_ACCOUNT_PASSWORD="<local-demo-password-min-12-chars>"
node --experimental-strip-types scripts/demo/seed-rakshai-30-donors.mjs
```

The script refuses production, Vercel, `mongodb+srv://`, remote hosts, and any database other than `raksha_demo`.
