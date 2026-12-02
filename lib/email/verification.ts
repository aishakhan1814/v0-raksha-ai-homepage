import crypto from "node:crypto";
import { JWT_SECRET } from "../auth.ts";
import { buildEmailProvider, type IEmailProvider } from "./provider.ts";

export const EMAIL_VERIFICATION_COLLECTION = "email_verifications";
export const VERIFICATION_CODE_TTL_MS = 15 * 60 * 1000; // 15 minutes
export const MAX_VERIFICATION_ATTEMPTS = 5;

export interface EmailVerificationRecord {
  email: string;
  userId: string;
  role: "patient" | "donor" | string;
  codeHash: string;
  expiresAt: string;
  attempts: number;
  maxAttempts: number;
  verifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function generateVerificationCode(): string {
  return crypto.randomInt(100000, 1000000).toString();
}

export function hashVerificationCode(email: string, code: string): string {
  return crypto
    .createHmac("sha256", JWT_SECRET)
    .update(`${normalizeEmail(email)}|${code.trim()}`)
    .digest("hex");
}

function constantTimeHashMatch(expectedHex: string, actualHex: string): boolean {
  const expectedBuf = Buffer.from(expectedHex, "utf8");
  const actualBuf = Buffer.from(actualHex, "utf8");
  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

export interface CreateVerificationResult {
  sent: boolean;
  provider: string;
  expiresAt: string;
  devCode?: string;
  error?: string;
}

/**
 * Generates a short-lived 6-digit verification code, stores its hash durably
 * in `email_verifications`, and dispatches it via the configured email provider.
 *
 * In non-production environments, `devCode` is returned for local development
 * and automated test verification. In production, `devCode` is never exposed.
 */
export async function createAndSendVerification(
  db: any,
  params: {
    email: string;
    userId: string;
    role: "patient" | "donor" | string;
    name?: string;
    ttlMs?: number;
    maxAttempts?: number;
    provider?: IEmailProvider;
  }
): Promise<CreateVerificationResult> {
  const email = normalizeEmail(params.email);
  const code = generateVerificationCode();
  const codeHash = hashVerificationCode(email, code);
  const now = new Date().toISOString();
  const ttlMs = params.ttlMs ?? VERIFICATION_CODE_TTL_MS;
  const expiresAt = new Date(Date.now() + ttlMs).toISOString();
  const maxAttempts = params.maxAttempts ?? MAX_VERIFICATION_ATTEMPTS;

  const existing = await db.collection(EMAIL_VERIFICATION_COLLECTION).findOne({ email });
  const record: EmailVerificationRecord = {
    email,
    userId: params.userId,
    role: params.role,
    codeHash,
    expiresAt,
    attempts: 0,
    maxAttempts,
    verifiedAt: null,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };

  const writeRes = await db.collection(EMAIL_VERIFICATION_COLLECTION).updateOne(
    { email },
    { $set: record },
    { upsert: true }
  );
  if (writeRes?.acknowledged === false) {
    throw new Error("Email verification record could not be persisted.");
  }

  const provider = params.provider || buildEmailProvider();
  const sendResult = await provider.sendVerificationCode({
    email,
    code,
    expiresAt,
    name: params.name,
  });

  const isProduction = process.env.NODE_ENV === "production";
  return {
    sent: sendResult.success,
    provider: sendResult.provider,
    expiresAt,
    ...(isProduction ? {} : { devCode: code }),
    ...(sendResult.error ? { error: sendResult.error } : {}),
  };
}

export interface VerifyEmailResult {
  success: boolean;
  status: number;
  email: string;
  userId?: string;
  role?: string;
  verifiedAt?: string;
  alreadyVerified?: boolean;
  attemptsRemaining?: number;
  error?: string;
}

/**
 * Verifies a submitted code against the stored `email_verifications` record.
 * Enforces expiry and maximum attempt limits, then marks the user account
 * (`patients` or `donors`) as verified on success.
 */
export async function verifyEmailCode(
  db: any,
  params: { email: string; code: string }
): Promise<VerifyEmailResult> {
  const email = normalizeEmail(params.email);
  const code = typeof params.code === "string" ? params.code.trim() : "";

  if (!email || !code) {
    return {
      success: false,
      status: 400,
      email,
      error: "Email and verification code are required.",
    };
  }

  const record: EmailVerificationRecord | null = await db
    .collection(EMAIL_VERIFICATION_COLLECTION)
    .findOne({ email });

  if (!record) {
    return {
      success: false,
      status: 404,
      email,
      error: "No pending email verification found for this email.",
    };
  }

  if (record.verifiedAt) {
    return {
      success: true,
      status: 200,
      email,
      userId: record.userId,
      role: record.role,
      verifiedAt: record.verifiedAt,
      alreadyVerified: true,
    };
  }

  const expiresMs = Date.parse(record.expiresAt);
  if (!Number.isFinite(expiresMs) || Date.now() > expiresMs) {
    return {
      success: false,
      status: 400,
      email,
      error: "Verification code has expired. Please request a new code.",
    };
  }

  const attempts = Number.isFinite(record.attempts) ? record.attempts : 0;
  const maxAttempts = Number.isFinite(record.maxAttempts) ? record.maxAttempts : MAX_VERIFICATION_ATTEMPTS;

  if (attempts >= maxAttempts) {
    return {
      success: false,
      status: 429,
      email,
      attemptsRemaining: 0,
      error: "Maximum verification attempts exceeded. Please request a new code.",
    };
  }

  const submittedHash = hashVerificationCode(email, code);
  const isMatch = constantTimeHashMatch(record.codeHash, submittedHash);
  const now = new Date().toISOString();

  if (!isMatch) {
    const nextAttempts = attempts + 1;
    await db.collection(EMAIL_VERIFICATION_COLLECTION).updateOne(
      { email },
      { $set: { attempts: nextAttempts, updatedAt: now } }
    );
    const remaining = Math.max(0, maxAttempts - nextAttempts);
    return {
      success: false,
      status: remaining === 0 ? 429 : 400,
      email,
      attemptsRemaining: remaining,
      error:
        remaining === 0
          ? "Maximum verification attempts exceeded. Please request a new code."
          : "Invalid verification code.",
    };
  }

  const verifyUpdate = await db.collection(EMAIL_VERIFICATION_COLLECTION).updateOne(
    { email },
    { $set: { verifiedAt: now, updatedAt: now } }
  );
  if (verifyUpdate?.acknowledged === false) {
    throw new Error("Email verification completion could not be persisted.");
  }

  const targetCollection =
    record.role === "donor"
      ? "donors"
      : record.role === "coordinator"
      ? "coordinators"
      : "patients";

  await db.collection(targetCollection).updateOne(
    { email },
    { $set: { emailVerified: true, emailVerifiedAt: now, updatedAt: now } }
  );

  return {
    success: true,
    status: 200,
    email,
    userId: record.userId,
    role: record.role,
    verifiedAt: now,
  };
}

/**
 * Resolves the authoritative email verification status for a user account.
 */
export async function resolveUserEmailVerified(
  db: any,
  params: { userId?: string; email?: string; role?: string }
): Promise<boolean> {
  const email = params.email ? normalizeEmail(params.email) : "";
  if (params.role === "coordinator") {
    return true;
  }
  const collectionName = params.role === "donor" ? "donors" : "patients";
  const query = params.userId
    ? { $or: [{ [params.role === "donor" ? "donorId" : "patientId"]: params.userId }, ...(email ? [{ email }] : [])] }
    : email
    ? { email }
    : null;

  if (!query) return false;
  const userDoc = await db.collection(collectionName).findOne(query);
  if (!userDoc) return false;
  return userDoc.emailVerified === true;
}
