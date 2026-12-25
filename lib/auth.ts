import crypto from "crypto";
import { getPersistentDb } from "./mongodb.ts";
import { isStaffAuthorizedForRecord, resolveStaffScope } from "./authorization/ownership.ts";
import { isLiveDemoSessionActive } from "./demo/live-gate.ts";

export type StaffRole = "coordinator" | "blood_centre" | "lab";
export type UserRole = StaffRole | "donor" | "patient";

export const STAFF_ROLES: readonly StaffRole[] = ["coordinator", "blood_centre", "lab"] as const;
export const VALID_USER_ROLES: readonly UserRole[] = [
  "coordinator",
  "blood_centre",
  "lab",
  "donor",
  "patient",
] as const;

export function isValidUserRole(role: unknown): role is UserRole {
  return typeof role === "string" && (VALID_USER_ROLES as readonly string[]).includes(role);
}

export function isStaffRole(role: unknown): role is StaffRole {
  return typeof role === "string" && (STAFF_ROLES as readonly string[]).includes(role);
}

const DEVELOPMENT_JWT_SECRET = "super_secret_rakshaai_jwt_key";
const configuredJwtSecret = process.env.JWT_SECRET?.trim();

if (
  process.env.NODE_ENV === "production" &&
  (!configuredJwtSecret || configuredJwtSecret === DEVELOPMENT_JWT_SECRET || configuredJwtSecret.length < 32)
) {
  throw new Error("JWT_SECRET must be set to a non-default value of at least 32 characters in production.");
}

export const JWT_SECRET = configuredJwtSecret || DEVELOPMENT_JWT_SECRET;

export interface AuthSession {
  userId: string;
  email: string;
  phone?: string;
  role: UserRole;
  name?: string;
  organizationId?: string;
  orgId?: string;
  siteId?: string;
  isDemo?: boolean;
  isSynthetic?: boolean;
  exp?: number;
  jti?: string;
}

export interface AuthVerificationResult {
  authenticated: boolean;
  user: AuthSession | null;
  error?: "missing_token" | "invalid_token" | "expired_token";
}

/**
 * Verifies HS256 JWT signature using constant-time comparison.
 * Extracts verified payload and checks expiration.
 */
function parseAndVerifyJwt(
  token: string,
  secret: string,
  allowLiveDemoBypass: boolean
): AuthSession {
  if (!token || typeof token !== "string") {
    throw new Error("missing_token");
  }
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new Error("invalid_token");
  }
  const [header, body, signature] = parts;
  const expectedSignature = crypto
    .createHmac("sha256", secret)
    .update(`${header}.${body}`)
    .digest("base64url");

  if (
    expectedSignature.length !== signature.length ||
    !crypto.timingSafeEqual(Buffer.from(expectedSignature), Buffer.from(signature))
  ) {
    throw new Error("invalid_token");
  }

  let payload: any;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    throw new Error("invalid_token");
  }

  if (payload.exp && Math.floor(Date.now() / 1000) >= payload.exp) {
    throw new Error("expired_token");
  }

  if (!isValidUserRole(payload.role)) {
    throw new Error("invalid_token");
  }

  if (
    payload.isDemo === true &&
    !allowLiveDemoBypass &&
    (process.env.NODE_ENV === "production" ||
      Boolean(process.env.VERCEL) ||
      process.env.VERCEL_ENV === "production" ||
      process.env.VERCEL_ENV === "preview" ||
      process.env.ENABLE_DEMO_MODE !== "true")
  ) {
    throw new Error("invalid_token");
  }

  return {
    userId: payload.userId || payload.sub || "",
    email: payload.email || "",
    phone: payload.phone || "",
    role: payload.role,
    name: payload.name || "",
    ...(typeof payload.organizationId === "string" && payload.organizationId.trim()
      ? { organizationId: payload.organizationId.trim() }
      : {}),
    ...(typeof payload.orgId === "string" && payload.orgId.trim()
      ? { orgId: payload.orgId.trim() }
      : {}),
    ...(typeof payload.siteId === "string" && payload.siteId.trim()
      ? { siteId: payload.siteId.trim() }
      : {}),
    ...(payload.isDemo === true ? { isDemo: true } : {}),
    ...(payload.isSynthetic === true ? { isSynthetic: true } : {}),
    exp: payload.exp,
    jti: payload.jti,
  };
}

export function verifyJWT(token: string, secret: string = JWT_SECRET): AuthSession {
  return parseAndVerifyJwt(token, secret, false);
}

/**
 * Signs an HS256 JWT for tests or session issuance.
 */
export function signJWT(
  payload: Record<string, any>,
  secret: string = JWT_SECRET,
  expiresInSeconds: number = 7 * 24 * 3600
): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const exp = Math.floor(Date.now() / 1000) + expiresInSeconds;
  const body = Buffer.from(JSON.stringify({ ...payload, iat: Math.floor(Date.now() / 1000), jti: payload.jti || crypto.randomUUID(), exp })).toString("base64url");
  const signature = crypto.createHmac("sha256", secret).update(`${header}.${body}`).digest("base64url");
  return `${header}.${body}.${signature}`;
}

/**
 * Extracts and verifies the raksha_token JWT from HTTP-only cookie or Authorization header.
 * Rejects missing, invalid, or expired tokens.
 * Never trusts client-supplied roles.
 */
export async function verifyAuth(req?: Request): Promise<AuthVerificationResult> {
  let token: string | undefined;

  // 1. Check Authorization Bearer header
  if (req) {
    const authHeader = req.headers.get("authorization");
    if (authHeader && authHeader.toLowerCase().startsWith("bearer ")) {
      token = authHeader.substring(7).trim();
    }
  }

  // 2. Check Cookie header from Request
  if (!token && req) {
    const cookieHeader = req.headers.get("cookie");
    if (cookieHeader) {
      const match = cookieHeader.match(/(?:^|;\s*)raksha_token=([^;]+)/);
      if (match) {
        token = match[1];
      }
    }
  }

  // 3. Fallback to next/headers cookies() store if available
  if (!token) {
    try {
      // Dynamic import to avoid hard dependency failure in standalone tests
      const { cookies } = await import("next/headers");
      const cookieStore = await cookies();
      token = cookieStore.get("raksha_token")?.value;
    } catch {
      // Outside Next.js SSR context
    }
  }

  if (!token) {
    return { authenticated: false, user: null, error: "missing_token" };
  }

  try {
    let user: AuthSession;
    try {
      user = verifyJWT(token, JWT_SECRET);
    } catch (firstErr: any) {
      if (firstErr?.message !== "invalid_token") {
        throw firstErr;
      }
      const candidateUser = parseAndVerifyJwt(token, JWT_SECRET, true);
      if (candidateUser.isDemo !== true) {
        throw firstErr;
      }
      const db = await getPersistentDb();
      const liveDemoActive = await isLiveDemoSessionActive(db);
      if (!liveDemoActive) {
        throw firstErr;
      }
      user = candidateUser;
    }
    if (await isSessionRevoked(token)) {
      return { authenticated: false, user: null, error: "invalid_token" };
    }
    return { authenticated: true, user };
  } catch (err: any) {
    const errorType = err.message === "expired_token" ? "expired_token" : "invalid_token";
    return { authenticated: false, user: null, error: errorType };
  }
}

async function isSessionRevoked(token: string): Promise<boolean> {
  // In the Node.js test runtime, skip the revocation check entirely so
  // Playwright tests don't hang on a MongoDB connection that is not running.
  if (process.env.NODE_TEST_CONTEXT === "1") return false;
  try {
    const db = await getPersistentDb();
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    return Boolean(await db.collection("revoked_sessions").findOne({ _id: tokenHash }));
  } catch {
    // Fail closed when a revocable session cannot be checked.
    return true;
  }
}

export async function revokeSessionToken(token?: string | null): Promise<boolean> {
  if (!token) return true;
  let session: AuthSession;
  try {
    session = verifyJWT(token, JWT_SECRET);
  } catch (error: any) {
    // An expired or malformed token cannot authenticate and needs only cookie clearing.
    if (error?.message === "expired_token" || error?.message === "invalid_token" || error?.message === "missing_token") return true;
    return false;
  }
  try {
    const db = await getPersistentDb();
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    const expiresAt = new Date((session.exp || Math.floor(Date.now() / 1000)) * 1000);
    await db.collection("revoked_sessions").updateOne(
      { _id: tokenHash },
      { $setOnInsert: { jti: session.jti, tokenHash, userId: session.userId, role: session.role, expiresAt, revokedAt: new Date() } },
      { upsert: true }
    );
    return true;
  } catch {
    return false;
  }
}

export function getRequestAuthToken(request: Request): string | null {
  const authorization = request.headers.get("authorization");
  if (authorization?.toLowerCase().startsWith("bearer ")) return authorization.substring(7).trim();
  const cookie = request.headers.get("cookie")?.match(/(?:^|;\s*)raksha_token=([^;]+)/);
  return cookie?.[1] || null;
}

export function getSessionCookieToken(request: Request): string | null {
  const cookie = request.headers.get("cookie")?.match(/(?:^|;\s*)raksha_token=([^;]+)/);
  return cookie?.[1] || null;
}

export function setAuthCookie(response: Response, token: string, maxAge = 7 * 24 * 60 * 60): Response {
  response.headers.set("Cache-Control", "private, no-store, max-age=0, must-revalidate");
  response.headers.set("Pragma", "no-cache");
  response.headers.set("Vary", "Cookie");
  response.headers.set("Set-Cookie", `raksha_token=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${process.env.NODE_ENV === "production" ? "; Secure" : ""}`);
  return response;
}

export function clearAuthCookie(response: Response): Response {
  response.headers.set("Cache-Control", "private, no-store, max-age=0, must-revalidate");
  response.headers.set("Pragma", "no-cache");
  response.headers.set("Vary", "Cookie");
  response.headers.append("Set-Cookie", `raksha_token=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0; HttpOnly; SameSite=Lax${process.env.NODE_ENV === "production" ? "; Secure" : ""}`);
  return response;
}

/**
 * Route Handler guard: enforces authentication and optional role-based authorization.
 * Returns null if authorized, or a Response (401/403) to return immediately.
 */
export async function authorizeRequest(
  req: Request,
  allowedRoles?: string[]
): Promise<{ user: AuthSession; errorResponse?: never } | { user?: never; errorResponse: Response }> {
  const result = await verifyAuth(req);

  if (!result.authenticated || !result.user) {
    return {
      errorResponse: Response.json(
        {
          success: false,
          error: "Authentication required",
          code: result.error || "unauthorized",
        },
        { status: 401 }
      ),
    };
  }

  if (allowedRoles && allowedRoles.length > 0 && !allowedRoles.includes(result.user.role)) {
    return {
      errorResponse: Response.json(
        {
          success: false,
          error: "Forbidden: insufficient permissions for this resource",
          code: "forbidden",
        },
        { status: 403 }
      ),
    };
  }

  return { user: result.user };
}

/**
 * Specialized guard: strictly enforces coordinator role.
 */
export async function authorizeCoordinator(req: Request) {
  return authorizeRequest(req, ["coordinator"]);
}

/**
 * Specialized guard: strictly enforces blood_centre staff role.
 */
export async function authorizeBloodCentre(req: Request) {
  return authorizeRequest(req, ["blood_centre"]);
}

/**
 * Specialized guard: strictly enforces lab staff role.
 */
export async function authorizeLab(req: Request) {
  return authorizeRequest(req, ["lab"]);
}

/**
 * Specialized guard: allows one of the specified staff roles (default: any staff role).
 */
export async function authorizeStaff(
  req: Request,
  allowedStaffRoles: StaffRole[] = [...STAFF_ROLES]
) {
  return authorizeRequest(req, allowedStaffRoles);
}

/**
 * Enforces both staff role authorization and fail-closed organization/site scope
 * against a target record.
 */
export async function authorizeScopedStaff(
  req: Request,
  allowedStaffRoles: StaffRole[],
  targetRecord: any,
  db?: any
): Promise<{ user: AuthSession; errorResponse?: never } | { user?: never; errorResponse: Response }> {
  const auth = await authorizeRequest(req, allowedStaffRoles);
  if (auth.errorResponse) {
    return auth;
  }

  const scope = await resolveStaffScope(auth.user, db);
  if (!isStaffAuthorizedForRecord(scope, targetRecord)) {
    return {
      errorResponse: Response.json(
        {
          success: false,
          error: "Forbidden: organization or site scope mismatch",
          code: "forbidden_scope",
        },
        { status: 403 }
      ),
    };
  }

  return { user: auth.user };
}

/**
 * Hashes a plaintext password using crypto.scrypt with a 16-byte random salt.
 * Formats as: scrypt$<salt_hex>$<hash_hex>
 */
export async function hashPassword(password: string): Promise<string> {
  if (!password || typeof password !== "string") {
    throw new Error("Password must be a non-empty string");
  }
  const salt = crypto.randomBytes(16).toString("hex");
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, derivedKey) => {
      if (err) return reject(err);
      resolve(`scrypt$${salt}$${derivedKey.toString("hex")}`);
    });
  });
}

/**
 * Synchronous version of hashPassword.
 */
export function hashPasswordSync(password: string): string {
  if (!password || typeof password !== "string") {
    throw new Error("Password must be a non-empty string");
  }
  const salt = crypto.randomBytes(16).toString("hex");
  const derivedKey = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt}$${derivedKey.toString("hex")}`;
}

/**
 * Verifies a plaintext password against a stored hash using constant-time comparison.
 * Supports:
 * - Scrypt hashes: scrypt$<salt>$<hash>
 * - Bcrypt hashes: $2a$, $2b$, $2y$ (via dynamic import if bcrypt is available)
 * NEVER accepts hardcoded bypasses or plaintext fallbacks.
 */
export async function verifyPassword(password: string, storedHash?: string | null): Promise<boolean> {
  if (!password || !storedHash || typeof storedHash !== "string") {
    return false;
  }

  // 1. Scrypt hash verification
  if (storedHash.startsWith("scrypt$")) {
    const parts = storedHash.split("$");
    if (parts.length !== 3) return false;
    const [, salt, expectedHashHex] = parts;
    try {
      const expectedBuffer = Buffer.from(expectedHashHex, "hex");
      const derivedKey = crypto.scryptSync(password, salt, 64);
      if (expectedBuffer.length !== derivedKey.length) {
        return false;
      }
      return crypto.timingSafeEqual(expectedBuffer, derivedKey);
    } catch {
      return false;
    }
  }

  // 2. Bcrypt hash verification (for legacy records)
  if (storedHash.startsWith("$2")) {
    try {
      const bcrypt = await import("bcrypt");
      return await bcrypt.compare(password, storedHash);
    } catch {
      return false;
    }
  }

  return false;
}

