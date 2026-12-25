import { getPersistentDb, DatabasePersistenceUnavailableError } from "../../../../lib/mongodb.ts";
import {
  provisionSyntheticSandbox,
  verifySandboxProvisionSecret,
} from "../../../../lib/sandbox/provision.ts";

export async function POST(req: Request) {
  if (process.env.ENABLE_SYNTHETIC_SANDBOX !== "true") {
    return Response.json(
      {
        success: false,
        error:
          "Forbidden: synthetic sandbox provisioning is disabled (requires ENABLE_SYNTHETIC_SANDBOX=true).",
      },
      { status: 403 }
    );
  }

  const providedSecret =
    req.headers.get("x-sandbox-provision-secret") ||
    req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ||
    "";
  const configuredSecret = process.env.SANDBOX_PROVISION_SECRET;

  if (!verifySandboxProvisionSecret(providedSecret, configuredSecret)) {
    return Response.json(
      {
        success: false,
        error:
          "Unauthorized: valid SANDBOX_PROVISION_SECRET (>= 24 chars) is required in x-sandbox-provision-secret.",
      },
      { status: 401 }
    );
  }

  let body: any = {};
  try {
    body = await req.json();
  } catch {
    body = {};
  }

  try {
    const db = await getPersistentDb();
    const result = await provisionSyntheticSandbox(db, {
      accountPassword:
        typeof body?.accountPassword === "string" && body.accountPassword.trim()
          ? body.accountPassword.trim()
          : undefined,
    });
    return Response.json(result, { status: 200 });
  } catch (err: any) {
    const message = err?.message || "Failed to provision synthetic sandbox";
    const status =
      err instanceof DatabasePersistenceUnavailableError
        ? 503
        : message.startsWith("Conflict:")
        ? 409
        : 400;
    return Response.json({ success: false, error: message }, { status });
  }
}
