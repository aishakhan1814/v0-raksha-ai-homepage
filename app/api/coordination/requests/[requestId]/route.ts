import { authorizeRequest } from "../../../../../lib/auth.ts";
import { getCoordinationEngine } from "../../../../../lib/coordination/engine.ts";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ requestId: string }> }
) {
  const auth = await authorizeRequest(req, ["coordinator", "patient"]);
  if (auth.errorResponse) {
    return auth.errorResponse;
  }

  const { requestId } = await params;
  const engine = getCoordinationEngine();
  const request = await engine.getStore().getRequest(requestId);

  if (!request) {
    return Response.json(
      { success: false, error: `Blood request '${requestId}' not found` },
      { status: 404 }
    );
  }

  // Patients can only view their own requests
  if (auth.user.role === "patient" && request.input.patientId !== auth.user.userId) {
    return Response.json(
      { success: false, error: "Access denied to this blood request" },
      { status: 403 }
    );
  }

  // Sanitize candidates: mask phone numbers unless coordinator
  const sanitizeCandidate = (c: any) => {
    const { rawPhone, ...rest } = c;
    return {
      ...rest,
      phoneMasked: c.rawPhone ? (auth.user.role === "coordinator" ? c.rawPhone : "***") : undefined
    };
  };

  const sanitizedCandidates = (request.candidates || []).map(sanitizeCandidate);

  if (auth.user.role !== "coordinator") {
    const { backupCandidates: _omittedBackups, ...patientSafeRequest } = request;
    return Response.json({
      success: true,
      request: {
        ...patientSafeRequest,
        candidates: sanitizedCandidates
      }
    });
  }

  const sanitizedBackupCandidates = (request.backupCandidates || []).map(sanitizeCandidate);

  return Response.json({
    success: true,
    request: {
      ...request,
      candidates: sanitizedCandidates,
      backupCandidates: sanitizedBackupCandidates,
      backupCandidatesCount: sanitizedBackupCandidates.length
    }
  });
}
