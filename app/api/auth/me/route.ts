import { clearAuthCookie, getRequestAuthToken, isStaffRole, verifyAuth } from "../../../../lib/auth.ts";
import { getDb } from "../../../../lib/mongodb.ts";
import { resolveUserEmailVerified } from "../../../../lib/email/verification.ts";

export async function GET(request: Request) {
  const auth = await verifyAuth(request);
  let emailVerified = false;
  if (auth.authenticated && auth.user) {
    if (isStaffRole(auth.user.role)) {
      emailVerified = true;
    } else {
      try {
        const db = await getDb();
        emailVerified = await resolveUserEmailVerified(db, {
          userId: auth.user.userId,
          email: auth.user.email,
          role: auth.user.role,
        });
      } catch {
        emailVerified = false;
      }
    }
  }

  const response = auth.authenticated && auth.user
    ? Response.json({
        success: true,
        user: {
          id: auth.user.userId,
          userId: auth.user.userId,
          email: auth.user.email,
          phone: auth.user.phone,
          role: auth.user.role,
          name: auth.user.name,
          emailVerified,
          ...(auth.user.organizationId ? { organizationId: auth.user.organizationId } : {}),
          ...(auth.user.orgId ? { orgId: auth.user.orgId } : {}),
          ...(auth.user.siteId ? { siteId: auth.user.siteId } : {}),
          ...(auth.user.isDemo === true ? { isDemo: true } : {}),
          ...(auth.user.isSynthetic === true ? { isSynthetic: true } : {}),
        },
      })
    : Response.json({ success: false, error: "Not authenticated" }, { status: 401 });
  response.headers.set("Cache-Control", "private, no-store, max-age=0, must-revalidate");
  response.headers.set("Pragma", "no-cache");
  response.headers.set("Vary", "Cookie");
  if (!auth.authenticated && getRequestAuthToken(request)) clearAuthCookie(response);
  return response;
}
