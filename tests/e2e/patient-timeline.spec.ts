import { test, expect } from "@playwright/test";
import { signJWT, JWT_SECRET } from "../../lib/auth.ts";

async function setPatientCookie(
  page: any,
  baseURL: string | undefined,
  patient: { patientId: string; email: string; name: string }
) {
  const token = await signJWT(
    {
      userId: patient.patientId,
      role: "patient",
      email: patient.email,
      name: patient.name,
    },
    JWT_SECRET,
    3600
  );
  await page.context().addCookies([
    {
      name: "raksha_token",
      value: token,
      url: baseURL || "http://localhost:3106",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
}

async function mockPatientBase(
  page: any,
  patient: { patientId: string; email: string; firstName: string; lastName: string }
) {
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
          emailVerified: true,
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
          patientId: patient.patientId,
          email: patient.email,
          firstName: patient.firstName,
          lastName: patient.lastName,
          bloodGroup: "B+",
          hospital: "Apollo Hospital",
          city: "Hyderabad",
          records: [],
          hemoglobinHistory: [],
        },
      }),
    });
  });

  await page.route(/\/api\/appointments.*/, async (route: any) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([]) });
  });

  await page.route(/\/api\/patient\/[^/]+\/matches/, async (route: any) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([]) });
  });

  await page.route(/\/api\/patient\/[^/]+\/history/, async (route: any) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ success: true, records: [], hemoglobinHistory: [] }),
    });
  });
}

test.describe("C4 Patient Progress Timeline UI Verification", () => {
  test("Renders loading, populated milestones on desktop & mobile, and isolates account switching", async ({
    page,
    baseURL,
  }) => {
    const patientA = {
      patientId: "PAT-UI-A",
      email: "ui.pata@example.test",
      firstName: "Aarav",
      lastName: "Sharma",
    };
    const patientB = {
      patientId: "PAT-UI-B",
      email: "ui.patb@example.test",
      firstName: "Diya",
      lastName: "Rao",
    };

    const requestedTimelineUrls: string[] = [];
    await setPatientCookie(page, baseURL, {
      patientId: patientA.patientId,
      email: patientA.email,
      name: "Aarav Sharma",
    });
    await mockPatientBase(page, patientA);

    await page.route(/\/api\/patient\/[^/]+\/timeline/, async (route: any) => {
      requestedTimelineUrls.push(route.request().url());
      await new Promise((r) => setTimeout(r, 250));
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          success: true,
          patientId: patientA.patientId,
          requests: [
            {
              requestId: "REQ-UI-A-1",
              bloodGroup: "B+",
              hospital: "Apollo Hospital",
              urgency: "URGENT",
              status: "COMPLETED",
              createdAt: "2026-12-06T08:00:00.000Z",
              updatedAt: "2026-12-06T08:15:00.000Z",
              events: [
                {
                  eventId: "EVT-1",
                  milestone: "REQUEST_CREATED",
                  label: "Request Submitted",
                  description: "Your blood request was submitted to the care coordination queue.",
                  timestamp: "2026-12-06T08:00:00.000Z",
                },
                {
                  eventId: "EVT-2",
                  milestone: "UNIT_AUTHORIZED",
                  label: "Unit Authorized",
                  description: "A compatible blood unit has been authorized for transfusion.",
                  timestamp: "2026-12-06T08:15:00.000Z",
                },
              ],
            },
          ],
        }),
      });
    });

    await page.goto("/dashboard/patient");
    const section = page.getByRole("region", { name: "Blood request progress timeline" });
    await expect(section).toBeVisible();
    await expect(section).toContainText("REQ-UI-A-1");
    await expect(section).toContainText("Request Submitted");
    await expect(section).toContainText("Unit Authorized");

    // Verify fetch used authenticated persisted patientId
    expect(requestedTimelineUrls.some((u) => u.endsWith(`/api/patient/${patientA.patientId}/timeline`))).toBe(true);

    // Verify mobile viewport readability
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(section).toBeVisible();
    await expect(section).toContainText("Unit Authorized");
    await page.setViewportSize({ width: 1280, height: 800 });

    // Switch to Patient B (empty timeline) -> Patient A's timeline must not leak
    await page.unroute("**");
    await page.context().clearCookies();
    await setPatientCookie(page, baseURL, {
      patientId: patientB.patientId,
      email: patientB.email,
      name: "Diya Rao",
    });
    await mockPatientBase(page, patientB);
    await page.route(/\/api\/patient\/[^/]+\/timeline/, async (route: any) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          success: true,
          patientId: patientB.patientId,
          requests: [],
        }),
      });
    });

    await page.goto("/dashboard/patient");
    await expect(section).toBeVisible();
    await expect(section).toContainText("No persisted blood request timeline records found yet.");
    await expect(section).not.toContainText("REQ-UI-A-1");
  });

  test("Renders honest error state when timeline API fails", async ({ page, baseURL }) => {
    const patient = {
      patientId: "PAT-UI-ERR",
      email: "ui.err@example.test",
      firstName: "Neha",
      lastName: "Verma",
    };

    await setPatientCookie(page, baseURL, {
      patientId: patient.patientId,
      email: patient.email,
      name: "Neha Verma",
    });
    await mockPatientBase(page, patient);
    await page.route(/\/api\/patient\/[^/]+\/timeline/, async (route: any) => {
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ success: false, error: "Patient timeline unavailable" }),
      });
    });

    await page.goto("/dashboard/patient");
    const section = page.getByRole("region", { name: "Blood request progress timeline" });
    await expect(section).toBeVisible();
    await expect(section.getByRole("alert")).toContainText("Unable to load request timeline.");
  });
});
