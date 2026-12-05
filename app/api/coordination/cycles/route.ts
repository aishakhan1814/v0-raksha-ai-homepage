import { authorizeCoordinator, authorizeRequest } from "../../../../lib/auth.ts";
import {
  CycleConflictError,
  CycleNotFoundError,
  getTransfusionCycleService,
} from "../../../../lib/coordination/cycles.ts";
import type { TransfusionCycleStatus } from "../../../../lib/coordination/types.ts";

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

export async function POST(req: Request) {
  const auth = await authorizeCoordinator(req);
  if (auth.errorResponse) {
    return auth.errorResponse;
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

  // Explicitly whitelist allowed input fields (never accept scope/audit fields from body)
  const input = {
    patientId: body.patientId,
    frequencyDays: body.frequencyDays,
    unitsRequired: body.unitsRequired,
    nextTransfusionDate: body.nextTransfusionDate,
    hospitalId: body.hospitalId,
    hospitalName: body.hospitalName,
    urgency: body.urgency,
    notes: body.notes,
  };

  try {
    const service = getTransfusionCycleService();
    const cycle = await service.createCycle(input, buildActor(auth.user), {
      requireCanonicalPatient: true,
    });

    return Response.json(
      {
        success: true,
        cycle,
      },
      { status: 201 }
    );
  } catch (err: any) {
    const message = err?.message || "Failed to create transfusion cycle";
    const status =
      err instanceof CycleConflictError
        ? 409
        : err instanceof CycleNotFoundError || message.includes("not found")
          ? 404
          : message.startsWith("Unauthorized")
            ? 403
            : 400;
    return Response.json({ success: false, error: message }, { status });
  }
}

export async function GET(req: Request) {
  const auth = await authorizeRequest(req, ["coordinator", "patient"]);
  if (auth.errorResponse) {
    return auth.errorResponse;
  }

  try {
    const url = new URL(req.url);
    const statusParam = url.searchParams.get("status");
    let statusFilter: TransfusionCycleStatus | undefined;
    if (statusParam !== null && statusParam !== "") {
      if (statusParam !== "ACTIVE" && statusParam !== "PAUSED") {
        return Response.json(
          { success: false, error: "Invalid status filter. Must be 'ACTIVE' or 'PAUSED'" },
          { status: 400 }
        );
      }
      statusFilter = statusParam;
    }

    const limitParam = url.searchParams.get("limit");
    const offsetParam = url.searchParams.get("offset");
    const limit = limitParam !== null ? Number(limitParam) : undefined;
    const offset = offsetParam !== null ? Number(offsetParam) : undefined;

    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 100)) {
      return Response.json(
        { success: false, error: "Invalid limit parameter. Must be an integer between 1 and 100" },
        { status: 400 }
      );
    }
    if (offset !== undefined && (!Number.isInteger(offset) || offset < 0)) {
      return Response.json(
        { success: false, error: "Invalid offset parameter. Must be a non-negative integer" },
        { status: 400 }
      );
    }

    const service = getTransfusionCycleService();
    const { cycles, total } = await service.listCyclesForActor(buildActor(auth.user), {
      status: statusFilter,
      limit,
      offset,
    });

    return Response.json({
      success: true,
      count: cycles.length,
      total,
      cycles,
    });
  } catch (err: any) {
    const message = err?.message || "Failed to list transfusion cycles";
    const status = message.startsWith("Unauthorized") ? 403 : 500;
    return Response.json({ success: false, error: message }, { status });
  }
}
