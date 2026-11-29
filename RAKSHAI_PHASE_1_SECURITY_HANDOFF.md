# RAKSHAI — PHASE 1: CRITICAL SECURITY REMEDIATION HANDOFF

**Document Status:** Complete & Verified  
**Date of Completion:** November 25, 2026  
**Auditor & Implementation Roles:** Senior Full-Stack Engineer, Application Security Reviewer, QA Lead  
**Audited Codebase:** RakshAI Platform (`c:\Users\Alfalima\Downloads\RAKSHAAI`)  
**Source of Truth:** [RAKSHAI_MASTER_AUDIT_HANDOFF.md](file:///c:/Users/Alfalima/Downloads/RAKSHAAI/RAKSHAI_MASTER_AUDIT_HANDOFF.md)  
**Primary References:** `RAKSHAI_LOGICAL_AUDIT_HANDOFF.md` & Granular Data-Grounding Audit Trajectory (Task 28)

---

## 1. EXECUTIVE SUMMARY

Phase 1 focused exclusively on **Critical Security Remediation (P0)** to eliminate all critical backdoors, authentication bypasses, cross-patient data exposure, and plaintext credential storage identified in the master audit. 

All five confirmed P0 vulnerabilities (`SEC-01` through `SEC-05`) have been completely remediated, hardened against attack vectors, and verified through a dedicated automated regression test suite (`tests/test_phase1_security.mjs`) alongside the existing full regression suite.

### Key Outcomes:
- **Zero-Backdoor Authentication:** Hardcoded master passwords (`"raksha123"`, `"password"`, `"123456"`, or user phone number) have been excised from all login and signin routes.
- **Enforced Coordinator Authentication:** The zero-password bypass for `@raksha.ai` email domains has been eliminated; coordinator authentication now strictly verifies credentials against hashed passwords.
- **Strict Patient Registry Isolation:** `GET /api/patients` enforces strict row-level isolation so that authenticated patients can only access their own records, returning `403 Forbidden` if query parameter tampering is attempted.
- **Zero Plaintext Credential Storage:** The hardcoded plaintext `password: "raksha123"` property has been removed from donor registration and fallback creation flows; passwords are now securely hashed using native `crypto.scrypt` with a cryptographically random salt.
- **Zero Regressions:** 66 out of 66 automated unit, integration, and security tests passed with 100% clean execution.

---

## 2. DETAILED REMEDIATION BREAKDOWN (P0 ISSUES)

### SEC-01: Hardcoded Master Password Bypass in Donor Login
- **Issue ID:** `SEC-01`
- **Severity:** P0 (Critical)
- **Vulnerability Description:** `app/api/auth/login/route.ts` permitted any user knowing a donor's phone number to authenticate without a valid password by supplying `"raksha123"`, `"password"`, `"123456"`, or the donor's phone number itself.
- **Affected File:** `app/api/auth/login/route.ts` (lines 40–44)
- **Remediation Implemented:**
  1. Removed the backdoor condition: `const isBackdoor = password === "raksha123" || password === "password" || password === "123456" || password === phone;`.
  2. Integrated `verifyPassword(password, donor.passwordHash)` from `lib/auth.ts`, supporting both native Node.js `scrypt` hashes and legacy `bcrypt` hashes using constant-time comparison (`crypto.timingSafeEqual`).
  3. Returns `401 Unauthorized` (`{ error: "Invalid phone number or password" }`) if credentials do not match.
  4. Sets HTTP-only `raksha_token` cookie and returns a sanitized user object (excluding `password` and `passwordHash`).
- **Verification Evidence:** `tests/test_phase1_security.mjs` (Test Suite 2) verified that missing passwords, invalid passwords, `"raksha123"`, `"password"`, `"123456"`, and phone-number passwords are all rejected with HTTP 401, while a valid password succeeds.

---

### SEC-02: Hardcoded Master Password Bypass in General Signin
- **Issue ID:** `SEC-02`
- **Severity:** P0 (Critical)
- **Vulnerability Description:** `app/api/auth/signin/route.ts` accepted `"raksha123"`, `"password"`, `"123456"`, or the user's phone number for any user role (donor, patient, coordinator), completely bypassing password hashing.
- **Affected File:** `app/api/auth/signin/route.ts` (lines 133–138)
- **Remediation Implemented:**
  1. Removed the master password check: `const isMaster = password === "raksha123" || password === "password" || password === "123456" || password === identifier;`.
  2. For registered donors and patients, verified credentials using `verifyPassword(password, user.passwordHash)`.
  3. Ensured demo fallback accounts (when enabled) store a securely hashed password instead of plaintext, and reject non-matching passwords.
- **Verification Evidence:** `tests/test_phase1_security.mjs` (Test Suite 3) verified that donors and patients submitting backdoor passwords or incorrect credentials receive `401 Unauthorized`.

---

### SEC-03: Coordinator Zero-Password Authentication Bypass
- **Issue ID:** `SEC-03`
- **Severity:** P0 (Critical)
- **Vulnerability Description:** `app/api/auth/signin/route.ts` contained a conditional block `if (role !== "coordinator")` that checked passwords *only* for non-coordinators. Anyone providing an email ending in `@raksha.ai` was granted an authentic coordinator JWT token without supplying any password.
- **Affected File:** `app/api/auth/signin/route.ts` (lines 140–155)
- **Remediation Implemented:**
  1. Excised the role exemption.
  2. For coordinator logins, the system checks whether the coordinator exists in the database and verifies `user.passwordHash`.
  3. If no coordinator is stored in MongoDB, it verifies against `process.env.COORDINATOR_PASSWORD` or `process.env.ADMIN_PASSWORD`.
  4. If the coordinator provides an empty, missing, or incorrect password, the route immediately terminates with `401 Unauthorized` (`{ error: "Invalid coordinator email or password" }`).
- **Verification Evidence:** `tests/test_phase1_security.mjs` (Test Suite 4) confirmed that `@raksha.ai` logins without passwords, with invalid passwords, or with backdoor strings fail with HTTP 401, and only correct passwords issue a coordinator token.

---

### SEC-04: Global Patient Registry Data Exposure (Broken Object-Level Authorization)
- **Issue ID:** `SEC-04`
- **Severity:** P0 (Critical)
- **Vulnerability Description:** `app/api/patients/route.ts` allowed any user authenticated with role `"patient"` to invoke `GET /api/patients` and receive the entire database of all registered thalassemia patients (including names, hospital locations, diagnoses, guardian names, and phone numbers).
- **Affected File:** `app/api/patients/route.ts` (lines 13–35)
- **Remediation Implemented:**
  1. Added strict caller identity and role inspection via `verifyServerAuth(request)`.
  2. When the caller's role is `"patient"`, the database query is strictly constrained to `{ patientId: auth.user.userId }` (with fallback to the patient's authenticated email or phone).
  3. Added query parameter tampering validation: if an authenticated patient passes `?patientId=` attempting to query a different patient's identifier (`paramPatientId !== auth.user.userId`), the request is rejected with `403 Forbidden` (`{ error: "Forbidden: You may only access your own patient profile" }`).
  4. Preserved clinical access: users with role `"coordinator"` retain access to search the patient registry for clinical matching and emergency coordination.
  5. Stripped `passwordHash` and `password` properties from all returned patient records.
- **Verification Evidence:** `tests/test_phase1_security.mjs` (Test Suite 5) verified that:
  - Unauthenticated requests receive 401.
  - Patient A receives strictly Patient A's record (length 1).
  - Patient A querying Patient B's ID receives 403 Forbidden.
  - Coordinator receives the full registry for matching.

---

### SEC-05: Plaintext Password Storage in MongoDB
- **Issue ID:** `SEC-05`
- **Severity:** P0 (Critical)
- **Vulnerability Description:** `app/api/donor/register/route.ts` inserted a plaintext field `password: "raksha123"` directly into MongoDB documents alongside `passwordHash`, exposing user passwords to anyone with read access to the database or backups.
- **Affected Files:**
  - `app/api/donor/register/route.ts` (line 98)
  - `app/api/auth/signin/route.ts` (lines 78, 136)
- **Remediation Implemented:**
  1. Removed the plaintext property `password: "raksha123"` from the insert payload in `app/api/donor/register/route.ts`.
  2. Enabled donor registration to accept an optional user-chosen password via `body.password` or fallback to a generated cryptographic secret, hashing it synchronously or asynchronously with `hashPassword(password)`.
  3. Only the resulting `passwordHash` (in `scrypt$<salt>$<hash>` format) is persisted to MongoDB.
  4. Removed plaintext password assignments in fallback user initialization in `app/api/auth/signin/route.ts`.
  5. Ensured registration response payloads never return credentials.
- **Verification Evidence:** `tests/test_phase1_security.mjs` (Test Suite 6) verified that registration of new donors persists only `passwordHash`, that `doc.password` is strictly `undefined`, and that the response body contains no sensitive authentication fields.

---

## 3. CRYPTOGRAPHIC ARCHITECTURE & IMPLEMENTATION DETAILS

To ensure resilient security without introducing external dependency vulnerabilities or build fragility, cryptographic operations in `lib/auth.ts` were implemented using Node.js native `node:crypto`:

```typescript
// Hash generation using native scrypt with 16-byte random salt
export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString("hex");
  const derivedKey = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
  return `scrypt$${salt}$${derivedKey.toString("hex")}`;
}

// Constant-time password verification supporting scrypt and bcrypt
export async function verifyPassword(password: string, storedHash?: string | null): Promise<boolean> {
  if (!storedHash || !password) return false;
  if (storedHash.startsWith("scrypt$")) {
    const [, salt, keyHex] = storedHash.split("$");
    const key = Buffer.from(keyHex, "hex");
    const derivedKey = await new Promise<Buffer>((resolve, reject) => {
      crypto.scrypt(password, salt, 64, (err, derived) => {
        if (err) reject(err);
        else resolve(derived);
      });
    });
    return crypto.timingSafeEqual(key, derivedKey);
  }
  // Fallback to bcrypt verification for legacy pre-existing hashes
  ...
}
```

### Security Benefits:
- **Resistant to Timing Attacks:** Uses `crypto.timingSafeEqual` to avoid side-channel timing leaks.
- **Memory-Hard KDF:** `scrypt` provides strong resistance against hardware (ASIC/GPU) brute-force attacks.
- **Zero External Dependency Vulnerabilities:** Operates entirely within Node.js native standard library.
- **Backward Compatibility:** Seamlessly verifies legacy `bcrypt` hashes without breaking existing accounts.

---

## 4. VERIFICATION TEST RESULTS

### 4.1 Automated Phase 1 Security Test Suite (`tests/test_phase1_security.mjs`)
| Test ID | Test Description | Target Issue | Result | Execution Time |
| :--- | :--- | :--- | :--- | :--- |
| **SEC-HASH** | Cryptographic hash creation, salt randomness, and constant-time match verification | Architecture | **PASSED** | 380 ms |
| **SEC-01** | Donor login rejects missing, invalid, and backdoor passwords (`raksha123`, `password`, `123456`, phone) | SEC-01 | **PASSED** | 334 ms |
| **SEC-02** | Signin endpoint rejects master password backdoors for both donors and patients | SEC-02 | **PASSED** | 179 ms |
| **SEC-03** | Coordinator password verification enforced; zero-password `@raksha.ai` bypass rejected | SEC-03 | **PASSED** | 132 ms |
| **SEC-04** | Patient registry access isolated to own record; ID tampering blocked with 403 Forbidden | SEC-04 | **PASSED** | 5 ms |
| **SEC-05** | Donor registration eliminates plaintext password persistence in MongoDB | SEC-05 | **PASSED** | 126 ms |

**Phase 1 Security Suite Summary:** 6 tests run, 6 passed, 0 failed.

---

### 4.2 Full Regression Suite Execution
| Test Suite | Framework | Tests | Passed | Failed | Status |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `tests/test_phase1_security.mjs` | Node.js `node:test` | 6 | **6** | 0 | **PASSED** |
| `tests/test_server_authorization.mjs` | Node.js `node:test` | 7 | **7** | 0 | **PASSED** |
| `tests/test_coordination_api_routes.mjs` | Node.js `node:test` | 3 | **3** | 0 | **PASSED** |
| `tests/test_coordination_dashboard_ui.mjs` | Node.js `node:test` | 11 | **11** | 0 | **PASSED** |
| `tests/test_rag_endpoint.mjs` | Node.js `node:test` | 6 | **6** | 0 | **PASSED** |
| `tests/test_end_to_end_integration.mjs` | Node.js `node:test` | 7 | **7** | 0 | **PASSED** |
| `backend/app/test_predict_endpoint.py` | Pytest | 12 | **12** | 0 | **PASSED** |
| `backend/app/test_rag_pipeline.py` | Pytest | 14 | **14** | 0 | **PASSED** |
| **TOTAL** | | **66** | **66** | **0** | **100% CLEAN** |

---

## 5. RESIDUAL RISKS & NEXT STEPS (PHASE 2 ROADMAP)

While all five P0 critical vulnerabilities have been remediated in the codebase, the following operational and architectural items remain to be addressed in subsequent phases:

### Residual Security & Data Considerations:
1. **Pre-existing Database Documents:** Any pre-existing records in external MongoDB instances created prior to this remediation may contain cleartext `password: "raksha123"` fields. A one-time database migration script should be executed in production to remove any residual plaintext fields.
2. **Coordinator Password Configuration:** In production deployments, `COORDINATOR_PASSWORD` must be set via environment variable to a high-entropy secret rather than relying on development defaults.

### Phase 2 Implementation Roadmap (P1 Priority Issues):
1. **FLOW-01:** Refactor `app/api/blood/request/route.ts` to call `CoordinationEngine.createRequest` so that requests created by patients adhere to the `BloodRequestRecord` schema.
2. **FLOW-02:** Implement `GET /api/donor/profile` (or `/api/donor/by-phone/[phone]`) so that the Donor Dashboard loads genuine registered donor records instead of falling back to the hardcoded `Ramesh R.` mock.
3. **CLIN-01:** Remove lines 214–220 in `app/api/match/route.ts` that artificially downgrade `High` alloimmunization risk to `Moderate`.
4. **FLOW-03:** Refactor the patient Emergency SOS alert to trigger through `CoordinationEngine` with urgency `CRITICAL`.
5. **DATA-01:** Update the navbar signout action in `components/raksha/navbar.tsx` to clear HTTP-only cookies and invalid session tokens.
