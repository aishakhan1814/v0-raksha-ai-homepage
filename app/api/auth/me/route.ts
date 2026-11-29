import { clearAuthCookie, getRequestAuthToken, verifyAuth } from "../../../../lib/auth.ts";

export async function GET(request: Request) {
  const auth = await verifyAuth(request);
  const response = auth.authenticated && auth.user
    ? Response.json({ success: true, user: { id: auth.user.userId, userId: auth.user.userId, email: auth.user.email, phone: auth.user.phone, role: auth.user.role, name: auth.user.name } })
    : Response.json({ success: false, error: "Not authenticated" }, { status: 401 });
  response.headers.set("Cache-Control", "private, no-store, max-age=0, must-revalidate");
  response.headers.set("Pragma", "no-cache");
  response.headers.set("Vary", "Cookie");
  if (!auth.authenticated && getRequestAuthToken(request)) clearAuthCookie(response);
  return response;
}
