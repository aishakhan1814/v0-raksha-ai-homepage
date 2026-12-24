import { getPersistentDb } from "../../../../../lib/mongodb.ts";
import { authorizeRequest } from "../../../../../lib/auth.ts";
import { markInAppNotificationRead } from "../../../../../lib/notifications/in-app.ts";

async function handleMarkRead(
  request: Request,
  context: { params: Promise<{ notificationId: string }> }
) {
  const auth = await authorizeRequest(request, ["patient", "donor", "coordinator", "blood_centre", "lab"]);
  if (auth.errorResponse) return auth.errorResponse;

  try {
    const { notificationId } = await context.params;
    const decodedId = decodeURIComponent(notificationId || "").trim();
    const db = await getPersistentDb();
    const result = await markInAppNotificationRead(db, auth.user, decodedId);

    if (result.status !== 200) {
      return Response.json({ success: false, error: result.error }, { status: result.status });
    }

    return Response.json({
      success: true,
      notification: result.notification,
    });
  } catch (err: any) {
    const isDbError =
      err?.name === "DatabasePersistenceUnavailableError" ||
      err?.name === "DatabaseConfigurationError";
    return Response.json(
      { success: false, error: isDbError ? err.message : "Failed to mark notification as read" },
      { status: isDbError ? 503 : 500 }
    );
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ notificationId: string }> }
) {
  return handleMarkRead(request, context);
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ notificationId: string }> }
) {
  return handleMarkRead(request, context);
}
