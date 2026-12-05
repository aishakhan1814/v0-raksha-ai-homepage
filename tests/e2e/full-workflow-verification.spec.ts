import { test, expect } from "@playwright/test";
import { signJWT, JWT_SECRET } from "../../lib/auth.ts";

const SCREENSHOT_DIR = "test-results/e2e-screenshots";

function attachErrorListeners(page: any) {
  const consoleErrors: string[] = [];
  const serverErrors: string[] = [];
  page.on("console", (msg: any) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("response", (res: any) => {
    if (res.status() >= 500) serverErrors.push(`${res.status()} ${res.url()}`);
  });
  return { consoleErrors, serverErrors };
}

test.describe("RakshAI Full Browser E2E Workflow Verification", () => {
  test("1. Patient registration, dashboard, clinical history empty state, cross-patient denial, signout & signin (Desktop + Mobile)", async ({ page }) => {
    const suffix = Date.now();
    const email = `e2e.patient.${suffix}@example.test`;
    const phone = `+91911${String(suffix).slice(-7)}`;
    const password = "E2EPatientPass2026!";
    const { consoleErrors, serverErrors } = attachErrorListeners(page);

    // Register via real /register/patient 3-step form
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/register/patient", { waitUntil: "load" });
    await expect(page.getByRole("heading", { name: /Tell us about the patient/i })).toBeVisible();
    await page.waitForTimeout(300);

    await page.getByPlaceholder("e.g. Ananya").fill("Kavya");
    await expect(page.getByPlaceholder("e.g. Ananya")).toHaveValue("Kavya");
    await page.getByPlaceholder("e.g. Sharma").fill("Nair");
    await page.locator('input[type="date"]').first().fill("2016-05-14");
    await page.locator("select").first().selectOption({ index: 1 });
    await page.getByPlaceholder("Street, City, State — PIN code").fill("14 Jubilee Hills, Hyderabad");
    await page.getByPlaceholder("+91 98765 43210").fill(phone);
    await page.getByPlaceholder("for sign-in and reports").fill(email);
    await page.locator('input[type="password"]').first().fill(password);
    await page.getByPlaceholder("Primary caregiver").fill("Meena Nair");
    await page.getByPlaceholder("+91 …").first().fill(phone);
    await page.getByRole("button", { name: /Continue/i }).click();
    await expect(page.getByRole("heading", { name: /Medical profile/i })).toBeVisible();

    // Step 2: Clinical details
    await page.locator("select").nth(0).selectOption({ index: 1 });
    await page.locator("select").nth(1).selectOption("B+");
    await page.locator("select").nth(2).selectOption({ index: 1 });
    await page.getByPlaceholder("e.g. Nizam's Institute, Hyderabad").fill("Rainbow Children's Hospital");
    await page.getByRole("button", { name: /Continue/i }).click();
    await expect(page.getByRole("heading", { name: /Build your care network/i })).toBeVisible();

    // Step 3: Emergency & consent
    await page.getByPlaceholder("Full name").fill("Meena Nair");
    await page.getByPlaceholder("+91 …").last().fill(phone);
    await page.locator("select").first().selectOption({ index: 1 });
    await page.getByText(/I consent to Raksha AI/i).click();
    await page.getByText(/I am the patient, parent/i).click();
    await page.getByRole("button", { name: /Register Patient/i }).click();

    // Wait for registration success confirmation
    await expect(page.locator("text=/RKSH-/i").first()).toBeVisible({ timeout: 15000 });
    await page.screenshot({ path: `${SCREENSHOT_DIR}/patient-registration-success.png`, fullPage: false });

    // Navigate to Patient Dashboard (authenticated via session cookie set by registration)
    await page.goto("/dashboard/patient", { waitUntil: "domcontentloaded" });
    await expect(page.locator("body")).toContainText("Kavya");
    await expect(page.locator("body")).toContainText("Rainbow Children's Hospital");
    // Empty clinical history must be honest (no fabricated sample numbers)
    await expect(page.locator("body")).toContainText(/No persisted|Unavailable|No records/i);
    await page.getByRole("button", { name: /Transfusion Passport/i }).first().click();
    await expect(page.locator("body")).toContainText("B+");
    await page.getByRole("button", { name: /Overview/i }).first().click();
    await page.screenshot({ path: `${SCREENSHOT_DIR}/patient-dashboard-desktop.png`, fullPage: false });

    // Mobile viewport check
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.locator("body")).toContainText("Kavya");
    await page.screenshot({ path: `${SCREENSHOT_DIR}/patient-dashboard-mobile.png`, fullPage: false });

    // Cross-patient ownership rejection via authenticated browser context
    const crossRes = await page.request.get("/api/patient/PAT-OTHER-NONEXISTENT");
    expect(crossRes.status()).toBe(403);
    const crossApptRes = await page.request.get("/api/appointments?patientId=PAT-OTHER-NONEXISTENT");
    expect(crossApptRes.status()).toBe(403);

    // Blood request read returns only own initial request
    const myReqsRes = await page.request.get("/api/blood/request");
    expect(myReqsRes.status()).toBe(200);
    const myReqsJson = await myReqsRes.json();
    expect(myReqsJson.count).toBe(1);
    expect(myReqsJson.requests[0].requestId).toMatch(/^REQ-INITIAL-/);

    // Sign out -> dashboard redirects to /signin
    await page.request.post("/api/auth/signout");
    await page.goto("/dashboard/patient", { waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL(/\/signin/);

    // Log back in via /signin UI
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByRole("button", { name: /PATIENT/i }).click();
    await page.getByPlaceholder("you@example.com or +91 98765 43210").fill(email);
    await page.getByPlaceholder("Enter your password").fill(password);
    await page.getByRole("button", { name: /Sign In|Log In/i }).first().click();
    await expect(page).toHaveURL(/\/dashboard\/patient/, { timeout: 15000 });
    await expect(page.locator("body")).toContainText("Kavya");

    expect(serverErrors).toEqual([]);
    expect(consoleErrors.filter((e) => !e.includes("401") && !e.includes("403") && !e.includes("409"))).toEqual([]);
  });

  test("2. Donor registration, login, dashboard honesty, and cross-donor appointment denial (Desktop + Mobile)", async ({ page }) => {
    const suffix = Date.now();
    const email = `e2e.donor.${suffix}@example.test`;
    const phone = `+91922${String(suffix).slice(-7)}`;
    const password = "E2EDonorPass2026!";
    const { consoleErrors, serverErrors } = attachErrorListeners(page);

    // Register donor via real /api/donor/register
    const regRes = await page.request.post("/api/donor/register", {
      data: {
        firstName: "Rohan",
        lastName: "Verma",
        phone,
        email,
        password,
        age: 28,
        gender: "Male",
        bloodType: "O+",
        city: "Hyderabad",
        weight: 68,
        hasConditions: "No",
        consentShare: true,
        consentNotify: false,
        consentData: true,
        consentAge: true,
      },
    });
    expect(regRes.status()).toBe(200);

    // Sign in via /signin UI as Donor
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/signin", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: /DONOR/i }).click();
    await page.getByPlaceholder("you@example.com or +91 98765 43210").fill(email);
    await page.getByPlaceholder("Enter your password").fill(password);
    await page.getByRole("button", { name: /Sign In|Log In/i }).first().click();
    await expect(page).toHaveURL(/\/dashboard\/donor/, { timeout: 15000 });
    await expect(page.locator("body")).toContainText("Rohan");
    await expect(page.locator("body")).toContainText("No upcoming transfusion appointment scheduled.");
    // Must not show hardcoded Mumbai or 2026-06-15 fake date
    await expect(page.locator("body")).not.toContainText("Raksha Donors — Mumbai");
    await page.screenshot({ path: `${SCREENSHOT_DIR}/donor-dashboard-desktop.png`, fullPage: false });

    // Mobile viewport
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.locator("body")).toContainText("Rohan");
    await page.screenshot({ path: `${SCREENSHOT_DIR}/donor-dashboard-mobile.png`, fullPage: false });

    // Cross-donor appointment access & confirmation denied
    const crossAppt = await page.request.get("/api/appointments?donorId=DON-OTHER-NONEXISTENT");
    expect(crossAppt.status()).toBe(403);
    const crossConfirm = await page.request.put("/api/appointments/APPT-OTHER-NONEXISTENT/confirm");
    expect(crossConfirm.status()).toBe(404);

    expect(serverErrors).toEqual([]);
    expect(consoleErrors.filter((e) => !e.includes("401") && !e.includes("403") && !e.includes("404"))).toEqual([]);
  });

  test("3. Coordinator / Admin portal, donor & patient registration, deletion auth, disabled outreach, and Coordination Console", async ({ page }) => {
    const suffix = Date.now();
    const { consoleErrors, serverErrors } = attachErrorListeners(page);

    const coordToken = signJWT(
      {
        userId: `COORD-E2E-${suffix}`,
        role: "coordinator",
        email: `coord.e2e.${suffix}@example.test`,
        name: "E2E Coordinator",
        orgId: "ORG-E2E",
        organizationId: "ORG-E2E",
        siteId: "SITE-E2E",
      },
      JWT_SECRET,
      7 * 24 * 3600
    );

    await page.context().addCookies([
      {
        name: "raksha_token",
        value: coordToken,
        url: "http://localhost:3105",
        httpOnly: true,
        sameSite: "Lax",
      },
    ]);

    // 3a. Admin Portal
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/admin", { waitUntil: "domcontentloaded" });
    await expect(page.locator("body")).toContainText(`coord.e2e.${suffix}@example.test`);
    await expect(page.locator("body")).not.toContainText("Dr. Meera Iyer");
    await expect(page.locator("body")).not.toContainText("7.6 g/dL");
    await page.screenshot({ path: `${SCREENSHOT_DIR}/admin-portal-desktop.png`, fullPage: false });

    // Verify disabled bulk outreach tab
    await page.getByRole("button", { name: /Outreach Broadcaster/i }).click();
    await expect(page.getByRole("button", { name: /Bulk Outreach Disabled/i })).toBeDisabled();
    await page.screenshot({ path: `${SCREENSHOT_DIR}/admin-outreach-disabled.png`, fullPage: false });

    // Register disposable patient via POST /api/patients (verify it creates patient, not blood_request)
    const disposablePhone = `+91933${String(suffix).slice(-7)}`;
    const patRegRes = await page.request.post("/api/patients", {
      data: {
        firstName: "Disposable",
        lastName: "TestPatient",
        phone: disposablePhone,
        email: `disp.${suffix}@example.test`,
        address: "10 Banjara Hills, Hyderabad",
        bloodGroup: "A+",
        hospital: "E2E Test Hospital",
      },
    });
    expect(patRegRes.status()).toBe(201);
    const patRegJson = await patRegRes.json();
    expect(patRegJson.patientId).toMatch(/^RKSH-/);

    // Duplicate phone rejected with 409
    const dupRes = await page.request.post("/api/patients", {
      data: {
        firstName: "Duplicate",
        lastName: "TestPatient",
        phone: disposablePhone,
        address: "10 Banjara Hills, Hyderabad",
        bloodGroup: "A+",
      },
    });
    expect(dupRes.status()).toBe(409);

    // Delete disposable patient via DELETE /api/patient/[patientId]
    const delRes = await page.request.delete(`/api/patient/${encodeURIComponent(patRegJson.patientId)}`);
    expect(delRes.status()).toBe(200);

    // 3b. Verify /api/console/data fails closed (403) when coordinator record is absent in DB
    const unseededConsole = await page.request.get("/api/console/data");
    expect(unseededConsole.status()).toBe(403);

    // Verify Coordinator Console UI & empty honest states (using scoped empty console payload)
    await page.route("**/api/console/data", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          success: true,
          stats: { activeMatchEvents: "0", criticalPatients: "0", activeDonorBridgePool: "0", avgBridgeResponse: "—" },
          donors: [],
          bridges: [],
          eligibleDonors: [],
          inactiveUsers: [],
          demandCities: [],
          bloodRequests: [],
        }),
      });
    });

    await page.goto("/console", { waitUntil: "domcontentloaded" });
    await expect(page.locator("body")).toContainText("Operations Console");
    await expect(page.locator("body")).not.toContainText("Arjun Sharma");
    await expect(page.locator("body")).not.toContainText("SF-9872");
    await expect(page.locator("body")).not.toContainText("+919999999999");
    await page.screenshot({ path: `${SCREENSHOT_DIR}/console-overview-desktop.png`, fullPage: false });

    await page.getByRole("button", { name: /Blood Requests & Outreach/i }).click();
    await expect(page.locator("body")).toContainText(/Blood Requests|Coordination/i);
    await page.screenshot({ path: `${SCREENSHOT_DIR}/console-coordination-desktop.png`, fullPage: false });

    // Mobile console check
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.locator("body")).toContainText("Operations Console");
    await page.screenshot({ path: `${SCREENSHOT_DIR}/console-mobile.png`, fullPage: false });

    // B2 Cron unauthenticated check (must reject 401 without running processor)
    const unauthCron = await page.request.get("/api/cron/transfusion-cycles", {
      headers: { Cookie: "" },
    });
    expect(unauthCron.status()).toBe(401);

    expect(serverErrors).toEqual([]);
    expect(consoleErrors.filter((e) => !e.includes("401") && !e.includes("409"))).toEqual([]);
  });
});
