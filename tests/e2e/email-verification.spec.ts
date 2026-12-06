import { test, expect } from "@playwright/test";
import { signJWT, JWT_SECRET } from "../../lib/auth.ts";

async function setAuthCookie(page: any, baseURL: string | undefined, payload: {
  userId: string;
  role: "patient" | "donor";
  email: string;
  name: string;
}) {
  const token = await signJWT(payload, JWT_SECRET, 7 * 24 * 3600);
  await page.context().addCookies([
    {
      name: "raksha_token",
      value: token,
      url: baseURL || "http://127.0.0.1:3105",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
}

async function setupPatientMocks(page: any, options: { initialVerified: boolean }) {
  let verified = options.initialVerified;
  const email = "e2e.patient.verif@example.test";

  await page.route(/\/api\/auth\/me/, async (route: any) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        success: true,
        user: {
          id: "PAT-E2E-VERIF-1",
          userId: "PAT-E2E-VERIF-1",
          role: "patient",
          email,
          name: "Aarav Deshmukh",
          emailVerified: verified,
        },
      }),
    });
  });

  await page.route(/\/api\/patient\/by-email\/.*/, async (route: any) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        success: true,
        patient: {
          patientId: "PAT-E2E-VERIF-1",
          email,
          firstName: "Aarav",
          lastName: "Deshmukh",
          bloodGroup: "B+",
          hospital: "Apollo Hospital",
          city: "Hyderabad",
          records: [],
          hemoglobinHistory: [],
        },
      }),
    });
  });

  await page.route(/\/api\/blood\/request/, async (route: any) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ success: true, requests: [] }),
    });
  });

  await page.route(/\/api\/auth\/resend-verification/, async (route: any) => {
    await new Promise((r) => setTimeout(r, 150));
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        success: true,
        sent: true,
        emailVerified: false,
        email,
      }),
    });
  });

  await page.route(/\/api\/auth\/verify-email/, async (route: any) => {
    const reqBody = route.request().postDataJSON() as { code?: string };
    if (reqBody?.code === "123456") {
      verified = true;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          success: true,
          emailVerified: true,
          email,
          userId: "PAT-E2E-VERIF-1",
          role: "patient",
          verifiedAt: new Date().toISOString(),
        }),
      });
      return;
    }

    await route.fulfill({
      status: 400,
      contentType: "application/json",
      body: JSON.stringify({
        success: false,
        error: "Invalid verification code.",
        attemptsRemaining: 4,
      }),
    });
  });
}

async function setupDonorMocks(page: any, options: { initialVerified: boolean }) {
  const email = "e2e.donor.verif@example.test";

  await page.route(/\/api\/auth\/me/, async (route: any) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        success: true,
        user: {
          id: "DNR-E2E-VERIF-1",
          userId: "DNR-E2E-VERIF-1",
          role: "donor",
          email,
          name: "Rohan Verma",
          emailVerified: options.initialVerified,
        },
      }),
    });
  });

  await page.route(/\/api\/donor\/profile/, async (route: any) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        success: true,
        donor: {
          donorId: "DNR-E2E-VERIF-1",
          name: "Rohan Verma",
          email,
          bloodGroup: "O+",
          city: "Hyderabad",
          totalDonations: 0,
          missedAppointments: 0,
          streakMonths: 0,
        },
        appointment: null,
        notifications: [],
        transfusions: [],
      }),
    });
  });
}

test.describe("D2 Email Verification Dashboard Banner & Modal", () => {
  test("Unverified patient sees banner on desktop & mobile, handles invalid code, resend cooldown, and verifies cleanly", async ({
    page,
    baseURL,
  }) => {
    await setAuthCookie(page, baseURL, {
      userId: "PAT-E2E-VERIF-1",
      role: "patient",
      email: "e2e.patient.verif@example.test",
      name: "Aarav Deshmukh",
    });
    await setupPatientMocks(page, { initialVerified: false });

    await page.goto("/dashboard/patient");
    const banner = page.getByRole("region", { name: "Email verification required" });
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("Verify your email address");

    // Verify mobile viewport visibility as well
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(banner).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 800 });

    // Open modal
    await banner.getByRole("button", { name: "Verify Email" }).click();
    const modal = page.getByRole("dialog");
    await expect(modal).toBeVisible();
    await expect(modal.locator("#verify-email-modal-title")).toContainText("Verify your email");

    // Invalid code shows clear server error and keeps banner visible
    const codeInput = modal.locator("#raksha-email-verif-code");
    await codeInput.fill("999999");
    await modal.getByRole("button", { name: "Verify Code" }).click();
    await expect(modal.getByRole("alert")).toContainText("Invalid verification code. (4 attempts remaining)");
    await expect(banner).toBeVisible();

    // Resend button enters cooldown after sending
    const resendBtn = modal.getByRole("button", { name: "Resend Code" });
    await resendBtn.click();
    await expect(modal.getByRole("status")).toContainText("A new 6-digit verification code has been sent");
    await expect(modal.getByRole("button", { name: /Resend \(\d+s\)/ })).toBeDisabled();

    // Valid code verifies, refreshes /api/auth/me, and hides banner without reload
    await codeInput.fill("123456");
    await modal.getByRole("button", { name: "Verify Code" }).click();
    await expect(modal).toBeHidden();
    await expect(banner).toBeHidden();
  });

  test("Verified patient does not see the verification banner", async ({ page, baseURL }) => {
    await setAuthCookie(page, baseURL, {
      userId: "PAT-E2E-VERIF-1",
      role: "patient",
      email: "e2e.patient.verif@example.test",
      name: "Aarav Deshmukh",
    });
    await setupPatientMocks(page, { initialVerified: true });

    await page.goto("/dashboard/patient");
    await expect(page.getByText("Patient: Aarav,")).toBeVisible();
    await expect(page.getByRole("region", { name: "Email verification required" })).toBeHidden();
  });

  test("Unverified donor sees the verification banner and verified donor does not", async ({
    page,
    baseURL,
  }) => {
    await setAuthCookie(page, baseURL, {
      userId: "DNR-E2E-VERIF-1",
      role: "donor",
      email: "e2e.donor.verif@example.test",
      name: "Rohan Verma",
    });

    await setupDonorMocks(page, { initialVerified: false });
    await page.goto("/dashboard/donor");
    await expect(page.getByRole("region", { name: "Email verification required" })).toBeVisible();

    await page.unroute("**");
    await setupDonorMocks(page, { initialVerified: true });
    await page.goto("/dashboard/donor");
    await expect(page.getByText("Rohan Verma")).toBeVisible();
    await expect(page.getByRole("region", { name: "Email verification required" })).toBeHidden();
  });
});
