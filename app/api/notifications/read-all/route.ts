import { getPersistentDb } from "../../../../lib/mongodb.ts";
import { authorizeRequest } from "../../../../lib/auth.ts";
import { markAllInAppNotificationsRead } from "../../../../lib/notifications/in-app.ts";

export async function POST(request: Request) {
  const auth = await authorizeRequest(request, ["patient", "donor", "coordinator", "blood_centre", "lab"]);
  if (auth.errorResponse) return auth.errorResponse;

  try {
    let body: any = {};
    const raw = await request.text();
    if (raw.trim()) {
      try {
        body = JSON.parse(raw);
      } catch {
        return Response.json(
          { success: false, error: "Invalid JSON body" },
          { status: 400 }
        );
      }
    }

    if (body?.userId && body.userId !== auth.user.userId) {
      return Response.json(
        { success: false, error: "Forbidden: cannot modify another user's notifications" },
        { status: 403 }
      );
    }

    const db = await getPersistentDb();
    const { modifiedCount } = await markAllInAppNotificationsRead(db, auth.user);

    return Response.json({
      success: true,
      message: "All notifications marked as read",
      modifiedCount,
      unreadCount: 0,
    });
  } catch (err: any) {
    const isDbError =
      err?.name === "DatabasePersistenceUnavailableError" ||
      err?.name === "DatabaseConfigurationError";
    return Response.json(
      { success: false, error: isDbError ? err.message : "Failed to mark notifications as read" },
      { status: isDbError ? 503 : 500 }
    );
  }
}
