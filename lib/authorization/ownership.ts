import type { AuthSession } from "../auth.ts";

export interface ResourceScope {
  orgId: string | null;
  siteId: string | null;
}

export function extractNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

export function extractScope(record: any): ResourceScope {
  return {
    orgId: extractNonEmptyString(record?.organizationId) || extractNonEmptyString(record?.orgId),
    siteId: extractNonEmptyString(record?.siteId),
  };
}

export function isCoordinatorScopeAuthorized(
  coordinator: ResourceScope,
  resource: ResourceScope
): boolean {
  if (!coordinator.orgId && !coordinator.siteId) return false;
  if (!resource.orgId && !resource.siteId) return false;

  if (coordinator.siteId) {
    if (!resource.siteId || coordinator.siteId !== resource.siteId) return false;
    if (coordinator.orgId && resource.orgId && coordinator.orgId !== resource.orgId) return false;
    return true;
  }

  if (coordinator.orgId) {
    return !!resource.orgId && coordinator.orgId === resource.orgId;
  }

  return false;
}

/**
 * Resolve coordinator organization/site scope from the verified session and,
 * when present in MongoDB, the persisted `coordinators` record.
 */
export async function resolveCoordinatorScope(authUser: AuthSession, db: any): Promise<ResourceScope> {
  const sessionScope = extractScope(authUser);
  if (!authUser?.userId || !db || typeof db.collection !== "function") {
    return sessionScope;
  }
  try {
    const coordinatorDoc = await db.collection("coordinators").findOne({ coordinatorId: authUser.userId });
    if (!coordinatorDoc) return sessionScope;
    const dbScope = extractScope(coordinatorDoc);
    return {
      orgId: dbScope.orgId || sessionScope.orgId,
      siteId: dbScope.siteId || sessionScope.siteId,
    };
  } catch {
    return sessionScope;
  }
}

/**
 * Strictly enforce organization/site boundaries: missing scope on either the
 * coordinator or the target record always fails closed.
 */
export function isCoordinatorAuthorizedForRecord(
  coordinatorScope: ResourceScope,
  record: any
): boolean {
  return isCoordinatorScopeAuthorized(coordinatorScope, extractScope(record));
}

/** Remove internal database and credential fields before returning a patient record. */
export function sanitizePatientRecord<T extends Record<string, any>>(patient: T): Omit<T, "_id" | "passwordHash" | "password"> {
  const { _id, passwordHash, password, ...clean } = patient;
  return clean;
}
