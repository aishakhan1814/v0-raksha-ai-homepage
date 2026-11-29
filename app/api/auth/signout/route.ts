import { clearAuthCookie, getRequestAuthToken, getSessionCookieToken, revokeSessionToken } from "../../../../lib/auth.ts";

export async function POST(request: Request) {
  const tokens = [...new Set([getSessionCookieToken(request), getRequestAuthToken(request)].filter((token): token is string => Boolean(token)))];
  const revocationResults = await Promise.all(tokens.map((token) => revokeSessionToken(token)));
  const revoked = revocationResults.every(Boolean);
  const response = Response.json(
    revoked
      ? { success: true, message: "Logged out successfully" }
      : { success: false, error: "Session invalidation could not be confirmed" },
    { status: revoked ? 200 : 503 }
  );
  return clearAuthCookie(response);
}

export async function GET(request: Request) {
  return POST(request);
}

export async function DELETE(request: Request) {
  return POST(request);
}
