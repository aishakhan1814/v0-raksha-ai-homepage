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

/**
 * Resolve organization/site scope for any staff role (`coordinator`, `blood_centre`, `lab`).
 * Non-staff or invalid roles fail closed with an empty scope.
 */
export async function resolveStaffScope(authUser: AuthSession, db?: any): Promise<ResourceScope> {
  if (!authUser) return { orgId: null, siteId: null };

  if (authUser.role === "coordinator") {
    return resolveCoordinatorScope(authUser, db);
  }

  if (authUser.role !== "blood_centre" && authUser.role !== "lab") {
    return { orgId: null, siteId: null };
  }

  const sessionScope = extractScope(authUser);
  if (!authUser.userId || !db || typeof db.collection !== "function") {
    return sessionScope;
  }

  try {
    const staffDoc = await db.collection("staff_users").findOne({
      $or: [{ staffId: authUser.userId }, { userId: authUser.userId }],
      role: authUser.role,
    });
    if (!staffDoc) return sessionScope;
    const dbScope = extractScope(staffDoc);
    return {
      orgId: dbScope.orgId || sessionScope.orgId,
      siteId: dbScope.siteId || sessionScope.siteId,
    };
  } catch {
    return sessionScope;
  }
}

/**
 * Strictly enforce organization/site boundaries for staff roles (`coordinator`, `blood_centre`, `lab`).
 */
export function isStaffAuthorizedForRecord(
  staffScope: ResourceScope,
  record: any
): boolean {
  return isCoordinatorScopeAuthorized(staffScope, extractScope(record));
}

/** Remove internal database and credential fields before returning a patient record. */
export function sanitizePatientRecord<T extends Record<string, any>>(patient: T): Omit<T, "_id" | "passwordHash" | "password"> {
  const { _id, passwordHash, password, ...clean } = patient;
  return clean;
}
