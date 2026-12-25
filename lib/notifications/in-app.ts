import crypto from "crypto";
import type { AuthSession } from "../auth.ts";
import { extractNonEmptyString, extractScope, isCoordinatorScopeAuthorized } from "../authorization/ownership.ts";

export type InAppNotificationType =
  | "DONOR_OUTREACH"
  | "DONOR_RESPONSE"
  | "APPOINTMENT_DETAILS"
  | "PRE_LAB_REPORT"
  | "COORDINATOR_DECISION";

export interface InAppNotificationRecord {
  notificationId: string;
  dedupKey: string;
  userId: string;
  recipientRole: "donor" | "coordinator" | "patient";
  organizationId?: string;
  orgId?: string;
  siteId?: string;
  isDemo: boolean;
  isSynthetic?: boolean;
  type: InAppNotificationType;
  title: string;
  message: string;
  requestId: string;
  relatedEntityId?: string;
  metadata?: Record<string, any>;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateInAppNotificationInput {
  dedupKey: string;
  userId: string;
  recipientRole: "donor" | "coordinator" | "patient";
  organizationId?: string;
  orgId?: string;
  siteId?: string;
  isDemo?: boolean;
  isSynthetic?: boolean;
  type: InAppNotificationType;
  title: string;
  message: string;
  requestId: string;
  relatedEntityId?: string;
  metadata?: Record<string, any>;
}

const indexedCollections = new WeakSet<object>();

export async function ensureInAppNotificationIndexes(db: any): Promise<void> {
  if (!db || typeof db.collection !== "function") return;
  const col = db.collection("notifications");
  if (!col || typeof col.createIndex !== "function" || indexedCollections.has(col)) return;
  try {
    await col.createIndex({ dedupKey: 1 }, { unique: true, sparse: true });
    await col.createIndex({ userId: 1, createdAt: -1 });
    await col.createIndex({ notificationId: 1 }, { unique: true, sparse: true });
    indexedCollections.add(col);
  } catch {
    // Best-effort index initialization; atomic updateOne on dedupKey remains authoritative.
  }
}

export async function createInAppNotificationIdempotent(
  db: any,
  input: CreateInAppNotificationInput
): Promise<{ created: boolean; notification: InAppNotificationRecord }> {
  const userId = extractNonEmptyString(input.userId);
  const dedupKey = extractNonEmptyString(input.dedupKey);
  const requestId = extractNonEmptyString(input.requestId);
  const title = extractNonEmptyString(input.title);
  const message = extractNonEmptyString(input.message);
  if (!userId || !dedupKey || !requestId || !title || !message) {
    throw new Error("Invalid in-app notification payload: userId, dedupKey, requestId, title, and message are required");
  }

  await ensureInAppNotificationIndexes(db);
  const col = db.collection("notifications");

  const existing = await col.findOne({ dedupKey });
  if (existing) {
    const { _id, ...rest } = existing;
    return { created: false, notification: rest as InAppNotificationRecord };
  }

  const nowIso = new Date().toISOString();
  const orgId = extractNonEmptyString(input.organizationId) || extractNonEmptyString(input.orgId) || undefined;
  const siteId = extractNonEmptyString(input.siteId) || undefined;

  const doc: InAppNotificationRecord = {
    notificationId: `NTF-${Date.now()}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`,
    dedupKey,
    userId,
    recipientRole: input.recipientRole,
    ...(orgId ? { organizationId: orgId, orgId } : {}),
    ...(siteId ? { siteId } : {}),
    isDemo: Boolean(input.isDemo),
    ...(input.isSynthetic === true ? { isSynthetic: true } : {}),
    type: input.type,
    title,
    message,
    requestId,
    ...(input.relatedEntityId ? { relatedEntityId: input.relatedEntityId } : {}),
    ...(input.metadata ? { metadata: input.metadata } : {}),
    isRead: false,
    readAt: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  try {
    const res = await col.updateOne(
      { dedupKey },
      { $setOnInsert: doc },
      { upsert: true }
    );
    const created = Boolean((res?.upsertedCount ?? 0) === 1 || res?.upsertedId !== undefined);
    const saved = await col.findOne({ dedupKey });
    if (saved) {
      const { _id, ...rest } = saved;
      return { created, notification: rest as InAppNotificationRecord };
    }
    return { created, notification: doc };
  } catch (err: any) {
    if (err?.code === 11000) {
      const winner = await col.findOne({ dedupKey });
      if (winner) {
        const { _id, ...rest } = winner;
        return { created: false, notification: rest as InAppNotificationRecord };
      }
    }
    throw err;
  }
}

function isNotificationVisibleToCaller(doc: any, authUser: AuthSession): boolean {
  if (!doc || doc.userId !== authUser.userId) return false;
  if (Boolean(doc.isDemo) !== Boolean(authUser.isDemo)) return false;
  if (Boolean(doc.isSynthetic) !== Boolean(authUser.isSynthetic)) return false;

  const docScope = extractScope(doc);
  const callerScope = extractScope(authUser);
  if ((docScope.orgId || docScope.siteId) && (callerScope.orgId || callerScope.siteId)) {
    return isCoordinatorScopeAuthorized(
      { ...callerScope, isDemo: Boolean(authUser.isDemo), isSynthetic: Boolean(authUser.isSynthetic) },
      { ...docScope, isDemo: Boolean(doc.isDemo), isSynthetic: Boolean(doc.isSynthetic) }
    );
  }
  return true;
}

export async function listUserInAppNotifications(
  db: any,
  authUser: AuthSession
): Promise<{ notifications: InAppNotificationRecord[]; unreadCount: number }> {
  await ensureInAppNotificationIndexes(db);
  const docs = await db
    .collection("notifications")
    .find({ userId: authUser.userId })
    .sort({ createdAt: -1 })
    .toArray();

  const visible = docs
    .filter((doc: any) => isNotificationVisibleToCaller(doc, authUser))
    .map(({ _id, ...rest }: any) => rest as InAppNotificationRecord)
    .sort((a: InAppNotificationRecord, b: InAppNotificationRecord) =>
      String(b.createdAt || "").localeCompare(String(a.createdAt || ""))
    );

  const unreadCount = visible.filter((n: InAppNotificationRecord) => n.isRead !== true).length;
  return { notifications: visible, unreadCount };
}

export async function markInAppNotificationRead(
  db: any,
  authUser: AuthSession,
  notificationId: string
): Promise<{ status: 200; notification: InAppNotificationRecord } | { status: 403 | 404; error: string }> {
  const cleanId = extractNonEmptyString(notificationId);
  if (!cleanId) {
    return { status: 404, error: "Notification not found" };
  }

  const col = db.collection("notifications");
  const existing = await col.findOne({ notificationId: cleanId });
  if (!existing) {
    return { status: 404, error: "Notification not found" };
  }

  if (!isNotificationVisibleToCaller(existing, authUser)) {
    return { status: 403, error: "Forbidden: cannot modify another user's notification" };
  }

  const nowIso = new Date().toISOString();
  const readAt = typeof existing.readAt === "string" && existing.readAt ? existing.readAt : nowIso;
  if (existing.isRead !== true) {
    await col.updateOne(
      { notificationId: cleanId, userId: authUser.userId },
      { $set: { isRead: true, readAt, updatedAt: nowIso } }
    );
  }

  const updated = await col.findOne({ notificationId: cleanId });
  const { _id, ...rest } = updated || existing;
  return { status: 200, notification: { ...rest, isRead: true, readAt } as InAppNotificationRecord };
}

export async function markAllInAppNotificationsRead(
  db: any,
  authUser: AuthSession
): Promise<{ modifiedCount: number }> {
  const col = db.collection("notifications");
  const { notifications } = await listUserInAppNotifications(db, authUser);
  const unreadIds = notifications.filter((n) => n.isRead !== true).map((n) => n.notificationId);
  if (unreadIds.length === 0) {
    return { modifiedCount: 0 };
  }

  const nowIso = new Date().toISOString();
  let modifiedCount = 0;
  for (const id of unreadIds) {
    const res = await col.updateOne(
      { notificationId: id, userId: authUser.userId },
      { $set: { isRead: true, readAt: nowIso, updatedAt: nowIso } }
    );
    if ((res?.modifiedCount ?? 0) > 0) {
      modifiedCount += res.modifiedCount;
    }
  }
  return { modifiedCount };
}
