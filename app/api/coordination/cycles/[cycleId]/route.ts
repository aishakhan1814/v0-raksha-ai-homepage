import { authorizeCoordinator, authorizeRequest } from "../../../../../lib/auth.ts";
import {
  CycleConflictError,
  CycleNotFoundError,
  getTransfusionCycleService,
} from "../../../../../lib/coordination/cycles.ts";

const IMMUTABLE_CYCLE_FIELDS = new Set([
  "cycleId",
  "patientId",
  "organizationId",
  "orgId",
  "siteId",
  "createdBy",
  "createdAt",
  "lastDraftedDueDate",
  "lastDraftRequestId",
  "lastDraftedAt",
]);

const MUTABLE_CYCLE_FIELDS = [
  "status",
  "frequencyDays",
  "unitsRequired",
  "nextTransfusionDate",
  "hospitalId",
  "hospitalName",
  "urgency",
  "notes",
] as const;

function buildActor(user: {
  userId: string;
  role: string;
  email?: string;
  organizationId?: string;
  orgId?: string;
  siteId?: string;
}) {
  return {
    userId: user.userId,
    role: user.role as any,
    email: user.email,
    organizationId: user.organizationId,
    orgId: user.orgId,
    siteId: user.siteId,
  };
}

export async function GET(
  req: Request,
  { params }: { params: Promise<{ cycleId: string }> }
) {
  const auth = await authorizeRequest(req, ["coordinator", "patient"]);
  if (auth.errorResponse) {
    return auth.errorResponse;
  }

  const { cycleId } = await params;
  if (!cycleId || !cycleId.trim()) {
    return Response.json(
      { success: false, error: "Missing cycleId" },
      { status: 400 }
    );
  }

  try {
    const service = getTransfusionCycleService();
    const cycle = await service.getCycleForActor(cycleId.trim(), buildActor(auth.user));
    return Response.json({ success: true, cycle });
  } catch (err: any) {
    const message = err?.message || "Failed to retrieve transfusion cycle";
    const status =
      err instanceof CycleNotFoundError
        ? 404
        : message.startsWith("Unauthorized")
          ? 403
          : 400;
    return Response.json({ success: false, error: message }, { status });
  }
}

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ cycleId: string }> }
) {
  const auth = await authorizeCoordinator(req);
  if (auth.errorResponse) {
    return auth.errorResponse;
  }

  const { cycleId } = await params;
  if (!cycleId || !cycleId.trim()) {
    return Response.json(
      { success: false, error: "Missing cycleId" },
      { status: 400 }
    );
  }

  let body: any = {};
  try {
    body = await req.json();
  } catch {
    return Response.json(
      { success: false, error: "Invalid JSON body" },
      { status: 400 }
    );
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return Response.json(
      { success: false, error: "Request body must be a JSON object" },
      { status: 400 }
    );
  }

  for (const key of Object.keys(body)) {
    if (IMMUTABLE_CYCLE_FIELDS.has(key)) {
      return Response.json(
        { success: false, error: `Field '${key}' is immutable and cannot be modified` },
        { status: 400 }
      );
    }
  }

  const patch: Record<string, any> = {};
  let hasMutableField = false;
  for (const field of MUTABLE_CYCLE_FIELDS) {
    if (body[field] !== undefined) {
      patch[field] = body[field];
      hasMutableField = true;
    }
  }
  if (!hasMutableField) {
    return Response.json(
      { success: false, error: "No valid mutable cycle fields provided" },
      { status: 400 }
    );
  }

  if (body.expectedUpdatedAt !== undefined) {
    if (typeof body.expectedUpdatedAt !== "string" || !body.expectedUpdatedAt.trim()) {
      return Response.json(
        { success: false, error: "Invalid expectedUpdatedAt" },
        { status: 400 }
      );
    }
    patch.expectedUpdatedAt = body.expectedUpdatedAt.trim();
  }

  try {
    const service = getTransfusionCycleService();
    const updated = await service.updateCycle(cycleId.trim(), patch, buildActor(auth.user));
    return Response.json({ success: true, cycle: updated });
  } catch (err: any) {
    const message = err?.message || "Failed to update transfusion cycle";
    const status =
      err instanceof CycleNotFoundError
        ? 404
        : err instanceof CycleConflictError
          ? 409
          : message.startsWith("Unauthorized")
            ? 403
            : 400;
    return Response.json({ success: false, error: message }, { status });
  }
}
