import crypto from "node:crypto";
import { authorizeCoordinator } from "../../../../lib/auth.ts";
import { getPersistentDb } from "../../../../lib/mongodb.ts";
import { getCoordinationEngine } from "../../../../lib/coordination/engine.ts";
import { isLiveNotificationsEnabled } from "../../../../lib/coordination/notifications/provider-factory.ts";

function normalizePhone(rawPhone: unknown): string | null {
  if (typeof rawPhone !== "string") return null;
  const cleaned = rawPhone.replace(/[\s\-()]/g, "").trim();
  if (!cleaned) return null;
  if (/^\+[1-9]\d{6,14}$/.test(cleaned)) return cleaned;
  if (/^\d{10}$/.test(cleaned)) return `+91${cleaned}`;
  return null;
}

function resolveCanonicalName(record: any): string {
  const fullName = `${record?.firstName || ""} ${record?.lastName || ""}`.trim();
  if (fullName) return fullName;
  if (typeof record?.name === "string" && record.name.trim()) return record.name.trim();
  if (typeof record?.patientName === "string" && record.patientName.trim()) return record.patientName.trim();
  return "";
}

function extractNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function resolveScope(record: any): { orgId: string | null; siteId: string | null } {
  return {
    orgId: extractNonEmptyString(record?.organizationId) || extractNonEmptyString(record?.orgId),
    siteId: extractNonEmptyString(record?.siteId),
  };
}

function isCoordinatorScopeAuthorized(
  coordinator: { orgId: string | null; siteId: string | null },
  recipient: { orgId: string | null; siteId: string | null }
): boolean {
  // Missing scope on either side always fails closed.
  if (!coordinator.orgId && !coordinator.siteId) return false;
  if (!recipient.orgId && !recipient.siteId) return false;

  // Site-scoped coordinator: must match recipient siteId exactly (orgId match alone is insufficient).
  if (coordinator.siteId) {
    if (!recipient.siteId || coordinator.siteId !== recipient.siteId) return false;
    if (coordinator.orgId && recipient.orgId && coordinator.orgId !== recipient.orgId) return false;
    return true;
  }

  // Organization-scoped coordinator (no siteId): requires matching orgId.
  // Because RakshAI has no separate sites->organizations lookup collection,
  // a site-only recipient without orgId cannot be verified as belonging to the organization and fails closed.
  if (coordinator.orgId) {
    return !!recipient.orgId && coordinator.orgId === recipient.orgId;
  }

  return false;
}

async function verifyRecipientConsent(
  role: "donor" | "patient",
  recipientRecord: any,
  recipientId: string,
  targetPhone: string,
  store: { isDonorOptedOut: (donorId?: string, phone?: string) => Promise<boolean> }
): Promise<{ allowed: boolean; error?: string }> {
  if (role === "donor") {
    // Donor registration stores consentNotify; reject if explicitly false.
    if (recipientRecord.consentNotify === false) {
      return { allowed: false, error: "Outreach blocked: donor has not consented to notifications." };
    }
    const isOptedOut = await store.isDonorOptedOut(recipientId, targetPhone);
    if (isOptedOut) {
      return { allowed: false, error: "Outreach blocked: donor has opted out of notifications." };
    }
    return { allowed: true };
  }

  // Patient records only store consent1/consent2 and have no explicit outreach consent or opt-out schema.
  // Fail closed until explicit patient outreach consent & revocation are implemented.
  return {
    allowed: false,
    error: "Outreach blocked: patient outreach consent and opt-out are not implemented.",
  };
}

const DEFAULT_REASON = "Follow-up coordination";
const MAX_REASON_LENGTH = 160;
const CONTROL_CHAR_REGEX = /[\x00-\x1F\x7F]/;

function validateOutreachReason(rawReason: unknown): { valid: true; value: string } | { valid: false; error: string } {
  if (rawReason === undefined) {
    return { valid: true, value: DEFAULT_REASON };
  }
  if (typeof rawReason !== "string") {
    return { valid: false, error: "Invalid outreach reason: must be a plain-text string." };
  }
  if (CONTROL_CHAR_REGEX.test(rawReason)) {
    return { valid: false, error: "Invalid outreach reason: control characters and newlines are not permitted." };
  }
  const trimmed = rawReason.trim();
  if (!trimmed) {
    return { valid: false, error: "Invalid outreach reason: cannot be empty." };
  }
  if (trimmed.length > MAX_REASON_LENGTH) {
    return { valid: false, error: `Invalid outreach reason: must be at most ${MAX_REASON_LENGTH} characters.` };
  }
  return { valid: true, value: trimmed };
}

export async function POST(req: Request) {
  const auth = await authorizeCoordinator(req);
  if (auth.errorResponse) {
    return auth.errorResponse;
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return Response.json({ success: false, error: "Invalid JSON payload" }, { status: 400 });
  }

  const nameInput = typeof body?.name === "string" ? body.name.trim() : "";
  const role = typeof body?.role === "string" ? body.role.trim().toLowerCase() : "";
  const reasonCheck = validateOutreachReason(body?.reason);
  if (!reasonCheck.valid) {
    return Response.json({ success: false, error: reasonCheck.error }, { status: 400 });
  }
  const reason = reasonCheck.value;
  const donorIdInput = typeof body?.donorId === "string" ? body.donorId.trim() : "";
  const patientIdInput = typeof body?.patientId === "string" ? body.patientId.trim() : "";

  if ((role !== "donor" && role !== "patient") || (!donorIdInput && !patientIdInput && !nameInput)) {
    return Response.json(
      { success: false, error: "Valid recipient identifier and role ('donor' or 'patient') are required." },
      { status: 400 }
    );
  }

  try {
    const db = await getPersistentDb();

    // 1. Resolve persisted recipient record; prefer stable ID over request-body name
    let recipientRecord: any = null;
    let recipientId = "";

    if (role === "donor") {
      recipientRecord = await db.collection("donors").findOne(
        donorIdInput
          ? { $or: [{ donorId: donorIdInput }, { donor_id: donorIdInput }] }
          : { $or: [{ name: nameInput }, { donorId: nameInput }] }
      );
      recipientId = recipientRecord?.donorId || recipientRecord?.donor_id || "";
    } else {
      recipientRecord = await db.collection("patients").findOne(
        patientIdInput
          ? { patientId: patientIdInput }
          : { $or: [{ patientName: nameInput }, { patientId: nameInput }] }
      );
      recipientId = recipientRecord?.patientId || "";
    }

    if (!recipientRecord || !recipientId) {
      return Response.json(
        { success: false, error: "Persisted recipient record was not found." },
        { status: 404 }
      );
    }

    // 2. Fail-closed coordinator identity binding + organization/site scope verification
    const authUserId = extractNonEmptyString(auth.user.userId);
    if (!authUserId) {
      return Response.json(
        { success: false, error: "Forbidden: verifiable coordinator identity is required." },
        { status: 403 }
      );
    }

    const coordinatorMatches = await db
      .collection("coordinators")
      .find({ coordinatorId: authUserId })
      .toArray();
    const matchingCoordinators = coordinatorMatches.filter(
      (doc: any) => doc?.coordinatorId === authUserId
    );
    if (matchingCoordinators.length !== 1) {
      return Response.json(
        { success: false, error: "Forbidden: unique verifiable coordinator record is required." },
        { status: 403 }
      );
    }
    const coordinatorDoc = matchingCoordinators[0];

    if (coordinatorDoc?.role && coordinatorDoc.role !== "coordinator") {
      return Response.json(
        { success: false, error: "Forbidden: invalid coordinator role binding." },
        { status: 403 }
      );
    }

    const sessionEmail = extractNonEmptyString(auth.user.email)?.toLowerCase() || null;
    const docEmail = extractNonEmptyString(coordinatorDoc?.email)?.toLowerCase() || null;
    if ((sessionEmail || docEmail) && sessionEmail !== docEmail) {
      return Response.json(
        { success: false, error: "Forbidden: coordinator session email does not match coordinator record." },
        { status: 403 }
      );
    }

    const recipientScope = resolveScope(recipientRecord);
    const coordinatorScope = resolveScope(coordinatorDoc);
    if (!isCoordinatorScopeAuthorized(coordinatorScope, recipientScope)) {
      return Response.json(
        {
          success: false,
          error: "Forbidden: verifiable matching organization/site scope is required for coordinator outreach.",
        },
        { status: 403 }
      );
    }

    // 3. Require canonical persisted name and valid persisted phone (no fallbacks)
    const canonicalName = resolveCanonicalName(recipientRecord);
    if (!canonicalName) {
      return Response.json(
        { success: false, error: "Persisted recipient record lacks a canonical name." },
        { status: 422 }
      );
    }

    const targetPhone = normalizePhone(
      recipientRecord.phone || recipientRecord.mobile || recipientRecord.phoneNumber
    );
    if (!targetPhone) {
      return Response.json(
        { success: false, error: "Recipient has no valid persisted phone number for outreach." },
        { status: 422 }
      );
    }

    const engine = getCoordinationEngine();
    const store = engine.getStore();

    // 4. Initial recipient-type-specific consent / opt-out check
    const initialConsent = await verifyRecipientConsent(role, recipientRecord, recipientId, targetPhone, store);
    if (!initialConsent.allowed) {
      return Response.json({ success: false, error: initialConsent.error }, { status: 403 });
    }

    const message =
      `[Raksha AI Outreach] Hello ${canonicalName}, we noticed your profile requires attention (${reason}). ` +
      `Please check your Raksha dashboard or reply STOP to opt out.`;

    // 5. Idempotency key: validate caller-provided key and scope to operation + recipient
    const hasHeaderKey = req.headers.has("x-idempotency-key");
    const hasBodyKey = body?.idempotencyKey !== undefined;
    const rawCallerKey = hasHeaderKey
      ? req.headers.get("x-idempotency-key")
      : hasBodyKey
      ? body.idempotencyKey
      : undefined;

    let idempotencyKey: string;
    if (rawCallerKey !== undefined) {
      if (typeof rawCallerKey !== "string" || !/^[A-Za-z0-9_.:-]{1,128}$/.test(rawCallerKey.trim())) {
        return Response.json(
          {
            success: false,
            error: "Invalid idempotency key: must be 1-128 alphanumeric, '.', '_', ':', or '-' characters.",
          },
          { status: 400 }
        );
      }
      idempotencyKey = `REENGAGE:${recipientId}:${rawCallerKey.trim()}`;
    } else {
      idempotencyKey = `REENGAGE:${recipientId}:${crypto.randomUUID()}`;
    }

    // 6. Recheck consent/opt-out as close to dispatch as architecture allows (non-atomic across stores)
    const preDispatchConsent = await verifyRecipientConsent(role, recipientRecord, recipientId, targetPhone, store);
    if (!preDispatchConsent.allowed) {
      return Response.json({ success: false, error: preDispatchConsent.error }, { status: 403 });
    }

    const dispatcher = engine.getDispatcher();
    const dispatchRecord = await dispatcher.dispatch({
      notificationId: `NTF-REENGAGE-${Date.now()}`,
      idempotencyKey,
      requestId: `REENGAGE-${recipientId}`,
      donorId: recipientId,
      donorPhone: targetPhone,
      channel: "SMS",
      message,
      metadata: {
        actorId: auth.user.userId,
        recipientRole: role,
        reason,
        liveEnabled: isLiveNotificationsEnabled(),
      },
    });

    if (dispatchRecord.deliveryStatus === "IN_PROGRESS") {
      return Response.json(
        {
          success: false,
          error: dispatchRecord.error || "Outreach request with this idempotencyKey is already in progress.",
          idempotencyKey,
          deliveryStatus: dispatchRecord.deliveryStatus,
        },
        { status: 409 }
      );
    }

    if (dispatchRecord.deliveryStatus === "AMBIGUOUS") {
      return Response.json(
        {
          success: false,
          error:
            dispatchRecord.error ||
            "Notification delivery outcome is ambiguous; automatic re-submission is blocked to prevent duplicate messages.",
          provider: dispatchRecord.provider,
          deliveryStatus: dispatchRecord.deliveryStatus,
          idempotencyKey,
        },
        { status: 502 }
      );
    }

    if (dispatchRecord.deliveryStatus === "FAILED") {
      return Response.json(
        {
          success: false,
          error: dispatchRecord.error || "Notification delivery failed.",
          provider: dispatchRecord.provider,
          deliveryStatus: dispatchRecord.deliveryStatus,
          idempotencyKey,
        },
        { status: 502 }
      );
    }

    // 7. Idempotently persist masked audit record referencing dispatcher's durable record.
    // Delivery and outreach_logs persistence are not atomic across provider + MongoDB;
    // on audit failure, return 503 with the idempotencyKey so safe retries complete logging without duplicate sends.
    try {
      await db.collection("outreach_logs").updateOne(
        { idempotencyKey },
        {
          $setOnInsert: {
            notificationId: dispatchRecord.notificationId,
            recipientId,
            recipientName: canonicalName,
            role,
            reason,
            idempotencyKey,
            phoneMasked: dispatchRecord.destinationMasked,
            provider: dispatchRecord.provider,
            deliveryStatus: dispatchRecord.deliveryStatus,
            liveNotificationsEnabled: isLiveNotificationsEnabled(),
            dispatchedBy: auth.user.userId,
            createdAt: new Date().toISOString(),
          },
        },
        { upsert: true }
      );
    } catch {
      return Response.json(
        {
          success: false,
          dispatched: true,
          auditPersisted: false,
          idempotencyKey,
          notificationId: dispatchRecord.notificationId,
          deliveryStatus: dispatchRecord.deliveryStatus,
          error:
            "Notification dispatched and recorded by dispatcher, but outreach audit log persistence failed. Retry with the same idempotencyKey to complete audit logging without duplicate delivery.",
        },
        { status: 503 }
      );
    }

    return Response.json({
      success: true,
      channel: isLiveNotificationsEnabled()
        ? `Live (${dispatchRecord.provider})`
        : "Mock Provider (Live Notifications Disabled)",
      liveNotificationsEnabled: isLiveNotificationsEnabled(),
      provider: dispatchRecord.provider,
      deliveryStatus: dispatchRecord.deliveryStatus,
      notificationId: dispatchRecord.notificationId,
      idempotencyKey,
      message,
      recipient: canonicalName,
      phone: dispatchRecord.destinationMasked,
    });
  } catch (err: any) {
    const isDbError =
      err?.name === "DatabasePersistenceUnavailableError" ||
      err?.name === "CoordinationPersistenceUnavailableError";
    console.error("Re-engagement outreach failed safely.");
    return Response.json(
      {
        success: false,
        error: isDbError
          ? "Persistent storage unavailable; outreach could not be completed."
          : "Unable to process re-engagement request.",
      },
      { status: isDbError ? 503 : 500 }
    );
  }
}
