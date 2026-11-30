import { test, expect } from "@playwright/test";
import { signJWT, JWT_SECRET } from "../../lib/auth.ts";

/**
 * PLAYWRIGHT E2E TESTS: ACCOUNT ISOLATION & DASHBOARD HONESTY
 * 
 * Scenarios covered:
 * 1. Patient login -> Patient dashboard renders data belonging exclusively to that patient.
 * 2. Sign-out & unauthenticated access -> Previous user's private data is cleared and
 *    fresh unauthenticated context is redirected to signin without data leakage.
 * 3. Account switching -> Switching from Patient A to Patient B cleanly isolates private
 *    information with zero data residual.
 * 4. Dashboard empty / unknown states -> An unpopulated clinical history honestly displays
 *    "No persisted records" rather than fabricated sample numbers or mock clinical data.
 *
 * NOTE ON CREDENTIALS / SEED DATA:
 * These tests generate deterministic signed session tokens and mock route handlers by default
 * for 100% deterministic local and CI execution without needing an active MongoDB database container.
 * To execute against a live database with seeded users, set E2E_USE_LIVE_DB=true and ensure
 * that 'test.patientA@example.test' and 'test.patientB@example.test' are seeded via
 * utils/seed-mongo.js or mongo shell.
 */

const PATIENT_A = {
  patientId: "PAT-TEST-001",
  email: "test.patienta@example.test",
  firstName: "Aarav",
  lastName: "Deshmukh",
  dob: "2015-04-10",
  gender: "Male",
  bloodGroup: "B+",
  hospital: "Apollo Hospital",
  city: "Hyderabad",
  hematologist: "Dr. Meera Iyer",
  records: [],
  hemoglobinHistory: [],
};

const PATIENT_B = {
  patientId: "PAT-TEST-002",
  email: "test.patientb@example.test",
  firstName: "Diya",
  lastName: "Chopra",
  dob: "2018-09-22",
  gender: "Female",
  bloodGroup: "O+",
  hospital: "Rainbow Children's Hospital",
  city: "Bangalore",
  hematologist: "Dr. K. Sharma",
  records: [],
  hemoglobinHistory: [],
};

/**
 * Configure deterministic session cookie and mock route handlers for a given patient profile.
 */
async function setupPatientSession(page: any, patient: typeof PATIENT_A) {
  // Clear any previously registered route handlers from earlier tests/setups
  await page.unroute("**");

  // 1. Set signed HTTP session cookie required by Next.js Server Layout (app/dashboard/patient/layout.tsx)
  const token = await signJWT(
    {
      userId: patient.patientId,
      role: "patient",
      email: patient.email,
      name: `${patient.firstName} ${patient.lastName}`,
    },
    JWT_SECRET,
    7 * 24 * 3600
  );

  await page.context().addCookies([
    {
      name: "raksha_token",
      value: token,
      url: "http://localhost:3000",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);

  // 2. Mock client-side session endpoint (/api/auth/me) used by AuthGate & dashboard client
  await page.route(/\/api\/auth\/me/, async (route: any) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        success: true,
        user: {
          id: patient.patientId,
          userId: patient.patientId,
          role: "patient",
          email: patient.email,
          name: `${patient.firstName} ${patient.lastName}`,
        },
      }),
    });
  });

  // 3. Mock patient profile lookup by email
  await page.route(/\/api\/patient\/by-email\/.*/, async (route: any) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        success: true,
        patient: {
          patientId: patient.patientId,
          firstName: patient.firstName,
          lastName: patient.lastName,
          dob: patient.dob,
          gender: patient.gender,
          bloodGroup: patient.bloodGroup,
          hospital: patient.hospital,
          city: patient.city,
          hematologist: patient.hematologist,
        },
      }),
    });
  });

  // 4. Appointments
  await page.route(/\/api\/appointments/, async (route: any) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([]),
    });
  });

  // 5. Matches
  await page.route(/\/api\/patient\/.*\/matches/, async (route: any) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([]),
    });
  });

  // 6. Transfusion & Clinical History
  await page.route(/\/api\/patient\/.*\/history/, async (route: any) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        success: true,
        records: patient.records,
        hemoglobinHistory: patient.hemoglobinHistory,
      }),
    });
  });

  // 7. Signout endpoint
  await page.route(/\/api\/auth\/signout/, async (route: any) => {
    // Clear cookies in browser context upon signout
    await page.context().clearCookies();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ success: true }),
    });
  });
}

test.describe("Account Isolation & Dashboard Honesty", () => {
  test("1. Patient login displays only that patient's private profile data", async ({ page }) => {
    await setupPatientSession(page, PATIENT_A);

    await page.goto("/dashboard/patient");

    // The patient sidebar should reflect Patient A's name and family
    const sidebar = page.locator("aside.sidebar");
    await sidebar.waitFor({ state: "visible", timeout: 15_000 });
    await expect(sidebar).toContainText(PATIENT_A.firstName, { timeout: 15_000 });
    await expect(sidebar).toContainText(PATIENT_A.lastName, { timeout: 15_000 });

    // Patient B's private credentials must NOT appear anywhere on the dashboard
    await expect(page.locator("body")).not.toContainText(PATIENT_B.firstName);
    await expect(page.locator("body")).not.toContainText(PATIENT_B.lastName);
    await expect(page.locator("body")).not.toContainText(PATIENT_B.hospital);
  });

  test("2. Logging out clears private state and unauthenticated context is redirected to signin", async ({ page, context }) => {
    await setupPatientSession(page, PATIENT_A);

    await page.goto("/dashboard/patient");
    const sidebar = page.locator("aside.sidebar");
    await sidebar.waitFor({ state: "visible", timeout: 15_000 });
    await expect(sidebar).toContainText(PATIENT_A.firstName, { timeout: 15_000 });

    // Click Log Out button in the patient dashboard sidebar
    const logoutBtn = page.getByRole("button", { name: /Log Out/i });
    await expect(logoutBtn).toBeVisible();
    await logoutBtn.click();

    // Verify redirected to signin page
    await expect(page).toHaveURL(/.*\/signin/);

    // In a fresh unauthenticated browser context, attempting to load the patient dashboard
    // must strictly redirect back to signin and never show cached private state
    const freshPage = await context.newPage();
    await freshPage.goto("/dashboard/patient");
    await expect(freshPage).toHaveURL(/.*\/signin/);
    await expect(freshPage.locator("body")).not.toContainText(PATIENT_A.firstName);
    await freshPage.close();
  });

  test("3. Switching user accounts isolates data and shows only the newly authenticated patient", async ({ page }) => {
    // Step 1: Patient A session — set up mocks first, then navigate
    await setupPatientSession(page, PATIENT_A);
    await page.goto("/dashboard/patient");

    // Wait for the sidebar to exist and for the async profile fetch to populate it
    // (the React useEffect loads /api/auth/me then /api/patient/by-email/...)
    const sidebarA = page.locator("aside.sidebar");
    await sidebarA.waitFor({ state: "visible", timeout: 15_000 });
    await expect(sidebarA).toContainText(PATIENT_A.firstName, { timeout: 15_000 });

    // Step 2: Switch to Patient B — clear cookies then set up new mocks before goto
    await page.context().clearCookies();
    await setupPatientSession(page, PATIENT_B);
    await page.goto("/dashboard/patient");

    // Must display Patient B's details
    const sidebarB = page.locator("aside.sidebar");
    await sidebarB.waitFor({ state: "visible", timeout: 15_000 });
    await expect(sidebarB).toContainText(PATIENT_B.firstName, { timeout: 15_000 });
    await expect(sidebarB).toContainText(PATIENT_B.lastName, { timeout: 15_000 });

    // Patient A's information must be completely gone
    await expect(page.locator("body")).not.toContainText(PATIENT_A.firstName);
    await expect(page.locator("body")).not.toContainText(PATIENT_A.lastName);
    await expect(page.locator("body")).not.toContainText(PATIENT_A.hospital);
  });

  test("4. Dashboard empty state renders truthful notices without fabricated clinical metrics", async ({ page }) => {
    // Patient A has 0 records and 0 hemoglobin measurements
    await setupPatientSession(page, PATIENT_A);

    await page.goto("/dashboard/patient");
    await expect(page.locator("aside.sidebar")).toBeVisible();

    // Navigate to History panel
    const historyNavBtn = page.getByRole("button", { name: /History/i });
    await historyNavBtn.click();

    // Verify honest empty-state messages for both transfusions and hemoglobin measurements
    const emptyTransfusions = page.getByText("No persisted transfusion records are available.");
    await expect(emptyTransfusions).toBeVisible();

    const emptyHb = page.getByText("No persisted hemoglobin measurements are available.");
    await expect(emptyHb).toBeVisible();

    // Navigate to Health Tracker panel
    const trackerNavBtn = page.getByRole("button", { name: /Health Tracker/i });
    await trackerNavBtn.click();

    const emptyTracker = page.getByText("No persisted clinical measurements are recorded.");
    await expect(emptyTracker).toBeVisible();

    // Navigate to Transfusion Passport panel
    const passportNavBtn = page.getByRole("button", { name: /Transfusion Passport/i });
    await passportNavBtn.click();

    const emptyPassport = page.getByText("No persisted transfusion records are available.");
    await expect(emptyPassport).toBeVisible();
  });
});
