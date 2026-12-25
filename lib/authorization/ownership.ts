import type { AuthSession } from "../auth.ts";

export interface ResourceScope {
  orgId: string | null;
  siteId: string | null;
  isDemo?: boolean;
  isSynthetic?: boolean;
}

export function extractNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

export function extractScope(record: any): ResourceScope {
  return {
    orgId: extractNonEmptyString(record?.organizationId) || extractNonEmptyString(record?.orgId),
    siteId: extractNonEmptyString(record?.siteId),
    ...(record?.isDemo === true ? { isDemo: true } : {}),
    ...(record?.isSynthetic === true ? { isSynthetic: true } : {}),
  };
}

export function isCoordinatorScopeAuthorized(
  coordinator: ResourceScope,
  resource: ResourceScope
): boolean {
  if (Boolean(coordinator.isDemo) !== Boolean(resource.isDemo)) return false;
  if (Boolean(coordinator.isSynthetic) !== Boolean(resource.isSynthetic)) return false;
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
      ...(coordinatorDoc?.isDemo === true || sessionScope.isDemo === true ? { isDemo: true } : {}),
      ...(coordinatorDoc?.isSynthetic === true || sessionScope.isSynthetic === true ? { isSynthetic: true } : {}),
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
      ...(staffDoc?.isDemo === true || sessionScope.isDemo === true ? { isDemo: true } : {}),
      ...(staffDoc?.isSynthetic === true || sessionScope.isSynthetic === true ? { isSynthetic: true } : {}),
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

/**
 * Strictly verifies a staff user's persisted directory record and resolves their
 * authoritative organization/site scope. Never swallows database errors.
 */
export async function verifyAndResolvePersistedStaffScope(
  authUser: AuthSession,
  db: any,
  options: { requirePersistedScope?: boolean } = {}
): Promise<{ scope: ResourceScope } | { status: 403; error: string }> {
  const authUserId = extractNonEmptyString(authUser?.userId);
  if (!authUserId) {
    return { status: 403, error: "Forbidden: verifiable staff identity is required." };
  }

  if (!db || typeof db.collection !== "function") {
    throw new Error("Authorization directory database handle is unavailable.");
  }

  const sessionScope = extractScope(authUser);
  const sessionEmail = extractNonEmptyString(authUser.email)?.toLowerCase() || null;

  if (authUser.role === "coordinator") {
    const matches = await db.collection("coordinators").find({ coordinatorId: authUserId }).toArray();
    const exact = matches.filter((doc: any) => doc?.coordinatorId === authUserId);
    if (exact.length !== 1) {
      return { status: 403, error: "Forbidden: unique verifiable coordinator record is required." };
    }
    const doc = exact[0];
    if (doc?.role && doc.role !== "coordinator") {
      return { status: 403, error: "Forbidden: invalid coordinator role binding." };
    }
    const docEmail = extractNonEmptyString(doc?.email)?.toLowerCase() || null;
    if ((sessionEmail || docEmail) && sessionEmail !== docEmail) {
      return { status: 403, error: "Forbidden: coordinator session email does not match coordinator record." };
    }
    if (Boolean(authUser.isDemo) !== Boolean(doc?.isDemo)) {
      return { status: 403, error: "Forbidden: demo/production identity mismatch." };
    }
    if (Boolean(authUser.isSynthetic) !== Boolean(doc?.isSynthetic)) {
      return { status: 403, error: "Forbidden: synthetic/clinical identity mismatch." };
    }
    const dbScope = extractScope(doc);
    if (options.requirePersistedScope) {
      if (!dbScope.orgId) {
        return {
          status: 403,
          error: "Forbidden: persisted organization scope is required on coordinator record.",
        };
      }
      if (sessionScope.orgId && sessionScope.orgId !== dbScope.orgId) {
        return {
          status: 403,
          error: "Forbidden: coordinator session organization does not match persisted record.",
        };
      }
      if (sessionScope.siteId && (!dbScope.siteId || sessionScope.siteId !== dbScope.siteId)) {
        return {
          status: 403,
          error: "Forbidden: coordinator session site does not match persisted record.",
        };
      }
      return {
        scope: {
          orgId: dbScope.orgId,
          siteId: dbScope.siteId,
          ...(doc?.isDemo === true ? { isDemo: true } : {}),
          ...(doc?.isSynthetic === true ? { isSynthetic: true } : {}),
        },
      };
    }
    return {
      scope: {
        orgId: dbScope.orgId || sessionScope.orgId,
        siteId: dbScope.siteId || sessionScope.siteId,
        ...(doc?.isDemo === true ? { isDemo: true } : {}),
        ...(doc?.isSynthetic === true ? { isSynthetic: true } : {}),
      },
    };
  }

  if (authUser.role === "blood_centre" || authUser.role === "lab") {
    const matches = await db
      .collection("staff_users")
      .find({ $or: [{ staffId: authUserId }, { userId: authUserId }], role: authUser.role })
      .toArray();
    const exact = matches.filter(
      (doc: any) =>
        (doc?.staffId === authUserId || doc?.userId === authUserId) && doc?.role === authUser.role
    );
    if (exact.length !== 1) {
      return { status: 403, error: "Forbidden: unique verifiable staff record is required." };
    }
    const doc = exact[0];
    const docEmail = extractNonEmptyString(doc?.email)?.toLowerCase() || null;
    if (sessionEmail && docEmail && sessionEmail !== docEmail) {
      return { status: 403, error: "Forbidden: staff session email does not match staff record." };
    }
    if (Boolean(authUser.isDemo) !== Boolean(doc?.isDemo)) {
      return { status: 403, error: "Forbidden: demo/production identity mismatch." };
    }
    if (Boolean(authUser.isSynthetic) !== Boolean(doc?.isSynthetic)) {
      return { status: 403, error: "Forbidden: synthetic/clinical identity mismatch." };
    }
    const dbScope = extractScope(doc);
    if (options.requirePersistedScope) {
      if (!dbScope.orgId) {
        return {
          status: 403,
          error: "Forbidden: persisted organization scope is required on coordinator record.",
        };
      }
      if (sessionScope.orgId && sessionScope.orgId !== dbScope.orgId) {
        return {
          status: 403,
          error: "Forbidden: coordinator session organization does not match persisted record.",
        };
      }
      if (sessionScope.siteId && (!dbScope.siteId || sessionScope.siteId !== dbScope.siteId)) {
        return {
          status: 403,
          error: "Forbidden: coordinator session site does not match persisted record.",
        };
      }
      return {
        scope: {
          orgId: dbScope.orgId,
          siteId: dbScope.siteId,
          ...(doc?.isDemo === true ? { isDemo: true } : {}),
          ...(doc?.isSynthetic === true ? { isSynthetic: true } : {}),
        },
      };
    }
    return {
      scope: {
        orgId: dbScope.orgId || sessionScope.orgId,
        siteId: dbScope.siteId || sessionScope.siteId,
        ...(doc?.isDemo === true ? { isDemo: true } : {}),
        ...(doc?.isSynthetic === true ? { isSynthetic: true } : {}),
      },
    };
  }

  return { status: 403, error: "Forbidden: unsupported staff role." };
}

/** Remove internal database and credential fields before returning a patient record. */
export function sanitizePatientRecord<T extends Record<string, any>>(patient: T): Omit<T, "_id" | "passwordHash" | "password"> {
  const { _id, passwordHash, password, ...clean } = patient;
  return clean;
}
