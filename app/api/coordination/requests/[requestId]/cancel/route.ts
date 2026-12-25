import { authorizeRequest } from "../../../../../../lib/auth.ts";
import { getCoordinationEngine } from "../../../../../../lib/coordination/engine.ts";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ requestId: string }> }
) {
  const auth = await authorizeRequest(req, ["coordinator", "patient"]);
  if (auth.errorResponse) {
    return auth.errorResponse;
  }

  const { requestId } = await params;
  let body: any = {};
  try {
    body = await req.json();
  } catch {}

  try {
    const engine = getCoordinationEngine();
    const updated = await engine.cancelRequest(
      requestId,
      {
        userId: auth.user.userId,
        role: auth.user.role as any,
        email: auth.user.email,
        organizationId: auth.user.organizationId,
        orgId: auth.user.orgId,
        siteId: auth.user.siteId,
        ...(auth.user.isDemo === true ? { isDemo: true } : {}),
        ...(auth.user.isSynthetic === true ? { isSynthetic: true } : {}),
      },
      body.reason || "Cancelled by user"
    );

    return Response.json({
      success: true,
      message: "Blood request cancelled",
      request: updated
    });
  } catch (err: any) {
    return Response.json(
      { success: false, error: err.message || "Failed to cancel request" },
      { status: 400 }
    );
  }
}
