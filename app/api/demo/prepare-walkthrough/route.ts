import { authorizeCoordinator } from "../../../../lib/auth.ts";
import { assertIsolatedDemoDatabaseTarget, DEMO_REQUEST_ID } from "../../../../lib/demo/seed.ts";
import { getPersistentDb } from "../../../../lib/mongodb.ts";

export async function POST(req: Request) {
  const auth = await authorizeCoordinator(req);
  if (auth.errorResponse) {
    return auth.errorResponse;
  }

  if (auth.user.isDemo !== true) {
    return Response.json(
      { success: false, error: "Forbidden: demo walkthrough reset requires a demo coordinator" },
      { status: 403 }
    );
  }

  try {
    assertIsolatedDemoDatabaseTarget({
      uri: process.env.MONGODB_URI,
      databaseName: process.env.MONGODB_DB_NAME,
    });

    const db = await getPersistentDb();
    const existing = await db
      .collection("blood_requests")
      .findOne({ requestId: DEMO_REQUEST_ID, isDemo: true });

    if (!existing) {
      return Response.json(
        { success: false, error: "Demo request REQ-DEMO-C1C4-001 is not seeded in raksha_demo" },
        { status: 404 }
      );
    }

    if (existing.status !== "COMPLETED" && existing.status !== "CANCELLED") {
      return Response.json({
        success: true,
        reset: false,
        requestId: DEMO_REQUEST_ID,
        status: existing.status,
      });
    }

    const nowIso = new Date().toISOString();

    await db.collection("donors").updateOne(
      { donorId: "DNR-DEMO-001", isDemo: true },
      { $set: { lastDonated: "2024-01-01", consentNotify: false } }
    );

    await db.collection("blood_requests").updateOne(
      { requestId: DEMO_REQUEST_ID, isDemo: true },
      {
        $set: {
          status: "ACCEPTED_FULFILLED",
          clinicalEvents: [],
          demoRunId: `DEMO-RUN-${Date.now()}`,
          demoRunStartedAt: nowIso,
          updatedAt: nowIso,
        },
        $unset: {
          assignedCoordinatorId: "",
          assignedCoordinatorName: "",
          assignedAt: "",
          completedAt: "",
        },
      }
    );

    return Response.json({
      success: true,
      reset: true,
      requestId: DEMO_REQUEST_ID,
      status: "ACCEPTED_FULFILLED",
    });
  } catch (err: any) {
    const status = err?.name === "DemoIsolationError" ? 403 : 500;
    return Response.json(
      { success: false, error: err?.message || "Failed to prepare demo walkthrough" },
      { status }
    );
  }
}
