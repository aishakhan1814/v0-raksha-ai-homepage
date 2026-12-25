import { authorizeCoordinator } from "../../../../../../lib/auth.ts";
import { getCoordinationEngine } from "../../../../../../lib/coordination/engine.ts";
import type { CandidateTerminalReason } from "../../../../../../lib/coordination/types.ts";

const VALID_TERMINAL_REASONS: CandidateTerminalReason[] = [
  "DECLINED",
  "DEFERRED",
  "TIMED_OUT",
  "SCREENING_FAILED",
];

export async function POST(
  req: Request,
  { params }: { params: Promise<{ requestId: string }> }
) {
  const auth = await authorizeCoordinator(req);
  if (auth.errorResponse) {
    return auth.errorResponse;
  }

  const { requestId } = await params;
  let body: any = {};
  try {
    body = await req.json();
  } catch {
    return Response.json(
      { success: false, error: "Invalid JSON body" },
      { status: 400 }
    );
  }

  const failedDonorId = typeof body.failedDonorId === "string" ? body.failedDonorId.trim() : "";
  const reason = body.reason as CandidateTerminalReason;

  if (!failedDonorId) {
    return Response.json(
      { success: false, error: "Missing required field: failedDonorId" },
      { status: 400 }
    );
  }

  if (!VALID_TERMINAL_REASONS.includes(reason)) {
    return Response.json(
      {
        success: false,
        error: `Invalid terminal reason. Must be one of: ${VALID_TERMINAL_REASONS.join(", ")}`,
      },
      { status: 400 }
    );
  }

  try {
    const engine = getCoordinationEngine();
    const updated = await engine.promoteBackupDonor(
      requestId,
      failedDonorId,
      {
        userId: auth.user.userId,
        role: "coordinator",
        email: auth.user.email,
        organizationId: auth.user.organizationId,
        orgId: auth.user.orgId,
        siteId: auth.user.siteId,
        ...(auth.user.isDemo === true ? { isDemo: true } : {}),
        ...(auth.user.isSynthetic === true ? { isSynthetic: true } : {}),
      },
      reason
    );

    const sanitizeCandidate = (c: any) => {
      const { rawPhone, ...rest } = c;
      return {
        ...rest,
        phoneMasked: c.rawPhone || undefined,
      };
    };

    const sanitizedCandidates = (updated.candidates || []).map(sanitizeCandidate);
    const sanitizedBackupCandidates = (updated.backupCandidates || []).map(sanitizeCandidate);

    return Response.json({
      success: true,
      request: {
        ...updated,
        candidates: sanitizedCandidates,
        backupCandidates: sanitizedBackupCandidates,
        backupCandidatesCount: sanitizedBackupCandidates.length,
      },
    });
  } catch (err: any) {
    const message = err?.message || "Failed to promote backup donor";
    const status = message.includes("not found") ? 404 : message.startsWith("Unauthorized") ? 403 : 400;
    return Response.json({ success: false, error: message }, { status });
  }
}
