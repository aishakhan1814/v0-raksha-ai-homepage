import { getPersistentDb } from "../../../lib/mongodb.ts";
import { authorizeRequest } from "../../../lib/auth.ts";
import { listUserInAppNotifications } from "../../../lib/notifications/in-app.ts";

export async function GET(req: Request) {
  const auth = await authorizeRequest(req, ["patient", "donor", "coordinator", "blood_centre", "lab"]);
  if (auth.errorResponse) return auth.errorResponse;

  try {
    const requestedId = new URL(req.url).searchParams.get("userId");
    if (requestedId && requestedId !== auth.user.userId) {
      return Response.json(
        { success: false, error: "Forbidden: cannot read another user's notifications" },
        { status: 403 }
      );
    }

    const db = await getPersistentDb();
    const { notifications, unreadCount } = await listUserInAppNotifications(db, auth.user);

    return Response.json({
      success: true,
      notifications,
      unreadCount,
    });
  } catch (err: any) {
    const isDbError =
      err?.name === "DatabasePersistenceUnavailableError" ||
      err?.name === "DatabaseConfigurationError";
    return Response.json(
      { success: false, error: isDbError ? err.message : "Failed to fetch notifications" },
      { status: isDbError ? 503 : 500 }
    );
  }
}
