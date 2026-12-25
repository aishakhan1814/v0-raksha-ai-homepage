/**
 * RAKSHAI DONOR COORDINATION WORKFLOW ENGINE
 * 
 * Implements the 11-stage blood request lifecycle with:
 * - Deterministic ABO & antigen clinical compatibility rules
 * - Explicit coordinator-in-the-loop review guardrails (no automated outreach without approval)
 * - Notification dispatch through pluggable provider adapter
 * - Idempotency key protection and retry policies
 * - Real-time timeout checking and automatic escalation
 * - Complete audit trail and zero PII logging
 */

import crypto from "crypto";
import type {
  RequestStatus,
  BloodRequestInput,
  DonorCandidate,
  DonorReviewCandidate,
  ReviewReasonCode,
  CandidateTerminalReason,
  BloodRequestRecord,
  AuditEvent,
  HospitalClinicalEvent,
  CollectedUnitRecord,
  UrgencyLevel
} from "./types.ts";
import {
  VALID_TRANSITIONS,
  ABO_COMPATIBILITY_TABLE
} from "./types.ts";
import { CoordinationStore, getCoordinationStore } from "./store.ts";
import { NotificationDispatcher } from "./notifications/dispatcher.ts";
import { buildNotificationProvider } from "./notifications/provider-factory.ts";
import { maskPhoneNumber } from "./notifications/interface.ts";
import { buildDonorStatusFeatures, predictDonorStatus } from "../ml/donor-status.ts";
import { createInAppNotificationIdempotent } from "../notifications/in-app.ts";

/**
 * Configurable minimum whole-blood donation interval in days (default: 90).
 * This is an operational configuration parameter, NOT a universally approved
 * medical threshold; blood-bank medical officers confirm final donor eligibility.
 */
export const DEFAULT_MIN_DONATION_INTERVAL_DAYS = 90;

export function resolveMinDonationIntervalDays(override?: number): number {
  if (typeof override === "number" && Number.isFinite(override) && override > 0) {
    return Math.floor(override);
  }
  const envVal = Number(process.env.MIN_DONATION_INTERVAL_DAYS);
  if (Number.isFinite(envVal) && envVal > 0) {
    return Math.floor(envVal);
  }
  return DEFAULT_MIN_DONATION_INTERVAL_DAYS;
}

/**
 * Operational distance-based ranking separates deterministic eligibility and
 * distance priority from experimental XGBoost donor-activity predictions.
 * ML_RANKING_WEIGHT is 0 so ML never overrides eligibility or operational ranking.
 */
export const ML_RANKING_WEIGHT = 0;
const ML_MATCH_TIMEOUT_MS = 5000;

export interface ActorContext {
  userId: string;
  role: "coordinator" | "blood_centre" | "lab" | "patient" | "system" | "donor";
  email?: string;
  organizationId?: string;
  orgId?: string;
  siteId?: string;
  isDemo?: boolean;
  isSynthetic?: boolean;
}

function extractNonEmptyScopeString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function resolveScope(record: any): { orgId: string | null; siteId: string | null } {
  return {
    orgId:
      extractNonEmptyScopeString(record?.organizationId) ||
      extractNonEmptyScopeString(record?.orgId) ||
      extractNonEmptyScopeString(record?.input?.organizationId) ||
      extractNonEmptyScopeString(record?.input?.orgId),
    siteId:
      extractNonEmptyScopeString(record?.siteId) ||
      extractNonEmptyScopeString(record?.input?.siteId),
  };
}

function isScopeAuthorized(
  caller: { orgId: string | null; siteId: string | null },
  record: { orgId: string | null; siteId: string | null }
): boolean {
  if (!caller.orgId && !caller.siteId) return false;
  if (!record.orgId && !record.siteId) return false;

  if (caller.siteId) {
    if (!record.siteId || caller.siteId !== record.siteId) return false;
    if (caller.orgId && record.orgId && caller.orgId !== record.orgId) return false;
    return true;
  }

  if (caller.orgId) {
    return !!record.orgId && caller.orgId === record.orgId;
  }

  return false;
}

// City coordinate map for distance calculation
const CITY_COORDS: Record<string, { lat: number; lon: number }> = {
  hyderabad: { lat: 17.385, lon: 78.4867 },
  secunderabad: { lat: 17.4399, lon: 78.4983 },
  warangal: { lat: 17.9784, lon: 79.5941 },
  mumbai: { lat: 19.076, lon: 72.8777 },
  pune: { lat: 18.5204, lon: 73.8567 },
  bangalore: { lat: 12.9716, lon: 77.5946 },
  bengaluru: { lat: 12.9716, lon: 77.5946 },
  chennai: { lat: 13.0827, lon: 80.2707 },
  delhi: { lat: 28.7041, lon: 77.1025 },
  kolkata: { lat: 22.5726, lon: 88.3639 },
  ahmedabad: { lat: 23.0225, lon: 72.5714 },
  jaipur: { lat: 26.9124, lon: 75.7873 },
  lucknow: { lat: 26.8467, lon: 80.9462 },
  nagpur: { lat: 21.1458, lon: 79.0882 },
  visakhapatnam: { lat: 17.6868, lon: 83.2185 },
  vijayawada: { lat: 16.5062, lon: 80.648 }
};

function haversineDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371; // km
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return parseFloat((R * c).toFixed(1));
}

export interface ClinicalMatchInput {
  patientBlood: string;
  patientCity: string;
  patientLatitude?: number;
  patientLongitude?: number;
  antibodyHistory?: string[];
  antibodyHistoryStatus?: "recorded" | "negative" | "none" | "not_recorded" | "unknown" | "unresolved";
  antibodyHistorySource?: "coordinator_recorded" | "clinician_verified" | "patient_self_reported" | "not_recorded" | "unknown";
  maxDistanceKm?: number;
  minDonationIntervalDays?: number;
}

const UNRESOLVED_ANTIBODY_STATUSES = new Set(["not_recorded", "unknown", "unresolved"]);
const DOCUMENTED_NEGATIVE_ANTIBODY_STATUSES = new Set(["recorded", "negative", "none"]);
const VERIFIED_ANTIBODY_SOURCES = new Set(["coordinator_recorded", "clinician_verified"]);
const UNTRUSTED_ANTIBODY_SOURCES = new Set(["patient_self_reported", "not_recorded", "unknown"]);

/**
 * Strictly parses donation dates and rejects calendar rollover (e.g. 2026-02-31)
 * or malformed timestamps. Date-only YYYY-MM-DD strings are interpreted in UTC.
 */
export function parseDonationDateStrict(value: unknown): Date | null {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value : null;
  }
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  const dateOnlyMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (dateOnlyMatch) {
    const year = Number(dateOnlyMatch[1]);
    const month = Number(dateOnlyMatch[2]);
    const day = Number(dateOnlyMatch[3]);
    const utcDate = new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0));
    if (
      utcDate.getUTCFullYear() !== year ||
      utcDate.getUTCMonth() + 1 !== month ||
      utcDate.getUTCDate() !== day
    ) {
      return null;
    }
    return utcDate;
  }

  const parsed = new Date(trimmed);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

export interface ClinicalEvaluationResult {
  patientCoords: { lat: number; lon: number };
  eligibleEntries: Array<{ candidate: DonorCandidate; donor: any }>;
  reviewEntries: DonorReviewCandidate[];
  reviewRequired?: boolean;
  reviewReason?: ReviewReasonCode;
  unsupportedAntibodies?: string[];
  excluded: {
    opted_out: number;
    consent_blocked: number;
    abo_fail: number;
    conditions: number;
    inactive: number;
    distance: number;
    antigen_fail: number;
    incomplete: number;
    review: number;
  };
}

export interface AntibodyPhenotypeRule {
  canonicalName: string;
  requiredNegative: string;
  forbiddenExact: string[];
  forbiddenLower: string[];
}

/**
 * VALIDATION REQUIRED: Antibody-to-antigen specificity mappings below are
 * operational rules pending formal transfusion-medicine validation before
 * clinical deployment. Do not treat software rules as clinical clearance.
 */
export const SUPPORTED_ANTIBODY_RULES: Record<string, AntibodyPhenotypeRule> = {
  // Kell system (case-insensitive aliases normalized to K)
  "kell": { canonicalName: "Anti-K", requiredNegative: "K-", forbiddenExact: ["K+", "K"], forbiddenLower: ["kell", "anti-k", "k+", "k"] },
  "anti-k": { canonicalName: "Anti-K", requiredNegative: "K-", forbiddenExact: ["K+", "K"], forbiddenLower: ["kell", "anti-k", "k+", "k"] },
  "K": { canonicalName: "Anti-K", requiredNegative: "K-", forbiddenExact: ["K+", "K"], forbiddenLower: ["kell", "anti-k", "k+", "k"] },
  // RhD
  "anti-d": { canonicalName: "Anti-D", requiredNegative: "D-", forbiddenExact: ["D+", "D"], forbiddenLower: ["anti-d", "d+", "d"] },
  "D": { canonicalName: "Anti-D", requiredNegative: "D-", forbiddenExact: ["D+", "D"], forbiddenLower: ["anti-d", "d+", "d"] },
  // Rh C/c/E/e (case-sensitive because C vs c and E vs e are distinct antigens)
  "Anti-C": { canonicalName: "Anti-C", requiredNegative: "C-", forbiddenExact: ["C+", "C", "Anti-C"], forbiddenLower: [] },
  "C": { canonicalName: "Anti-C", requiredNegative: "C-", forbiddenExact: ["C+", "C", "Anti-C"], forbiddenLower: [] },
  "Anti-c": { canonicalName: "Anti-c", requiredNegative: "c-", forbiddenExact: ["c+", "c", "Anti-c"], forbiddenLower: [] },
  "c": { canonicalName: "Anti-c", requiredNegative: "c-", forbiddenExact: ["c+", "c", "Anti-c"], forbiddenLower: [] },
  "Anti-E": { canonicalName: "Anti-E", requiredNegative: "E-", forbiddenExact: ["E+", "E", "Anti-E"], forbiddenLower: [] },
  "E": { canonicalName: "Anti-E", requiredNegative: "E-", forbiddenExact: ["E+", "E", "Anti-E"], forbiddenLower: [] },
  "Anti-e": { canonicalName: "Anti-e", requiredNegative: "e-", forbiddenExact: ["e+", "e", "Anti-e"], forbiddenLower: [] },
  "e": { canonicalName: "Anti-e", requiredNegative: "e-", forbiddenExact: ["e+", "e", "Anti-e"], forbiddenLower: [] },
};

export function resolveAntibodyPhenotypeRule(rawAb: unknown): AntibodyPhenotypeRule | null {
  if (typeof rawAb !== "string") return null;
  const trimmed = rawAb.trim();
  if (!trimmed) return null;
  // Exact-case lookup first (preserves C vs c and E vs e distinction)
  if (SUPPORTED_ANTIBODY_RULES[trimmed]) {
    return SUPPORTED_ANTIBODY_RULES[trimmed];
  }
  // Case-insensitive lookup for non-case-sensitive systems (Kell/Anti-K/D)
  const lower = trimmed.toLowerCase();
  if (lower !== "c" && lower !== "anti-c" && lower !== "e" && lower !== "anti-e") {
    return SUPPORTED_ANTIBODY_RULES[lower] || null;
  }
  return null;
}

const VALID_UNSUPPORTED_SYSTEM_AND_ANTIGEN_NAMES = new Set([
  "duffy", "anti-duffy", "fya", "fyb", "fy3", "anti-fya", "anti-fyb",
  "kidd", "anti-kidd", "jka", "jkb", "jk3", "anti-jka", "anti-jkb",
  "mns", "anti-mns", "anti-m", "anti-n", "anti-s", "anti-u",
  "lewis", "anti-lewis", "lea", "leb", "anti-lea", "anti-leb",
  "lutheran", "anti-lutheran", "lua", "lub", "anti-lua", "anti-lub",
  "p1", "anti-p1", "dia", "dib", "diego", "anti-dia", "anti-dib",
  "doa", "dob", "dombrock", "anti-doa", "anti-dob",
  "cw", "anti-cw", "k", "cellano", "anti-kpa", "anti-kpb", "anti-jsa", "anti-jsb", "vel", "anti-vel",
]);

export type AntibodyClassification =
  | { kind: "SUPPORTED"; rule: AntibodyPhenotypeRule }
  | { kind: "UNSUPPORTED_VALID"; specificity: string }
  | { kind: "MALFORMED"; reason: string };

/**
 * Classifies patient antibody input into:
 * - SUPPORTED: known and mapped in SUPPORTED_ANTIBODY_RULES (evaluated against donor phenotype)
 * - UNSUPPORTED_VALID: valid clinical antibody specificity lacking automated rules (triggers REVIEW, never assumed safe)
 * - MALFORMED: non-string, empty, ambiguous lowercase Rh (anti-c / anti-e), or malformed payload (validation error)
 */
export function classifyAntibodyInput(rawAb: unknown): AntibodyClassification {
  const rule = resolveAntibodyPhenotypeRule(rawAb);
  if (rule) {
    return { kind: "SUPPORTED", rule };
  }
  if (typeof rawAb !== "string") {
    return { kind: "MALFORMED", reason: "Non-string antibody entry" };
  }
  const trimmed = rawAb.trim();
  if (!trimmed) {
    return { kind: "MALFORMED", reason: "Empty antibody entry" };
  }
  const lower = trimmed.toLowerCase();
  if (lower === "anti-c" || lower === "anti-e" || lower === "unknownantibody") {
    return { kind: "MALFORMED", reason: `Ambiguous or malformed antibody specificity '${trimmed}'` };
  }
  if (trimmed === "k") {
    // Cellano lowercase k (not in SUPPORTED_ANTIBODY_RULES; K was caught above by exact-case)
    return { kind: "UNSUPPORTED_VALID", specificity: trimmed };
  }
  if (
    VALID_UNSUPPORTED_SYSTEM_AND_ANTIGEN_NAMES.has(lower) ||
    /^Anti-[A-Z][A-Za-z0-9]{0,5}$/.test(trimmed)
  ) {
    return { kind: "UNSUPPORTED_VALID", specificity: trimmed };
  }
  return { kind: "MALFORMED", reason: `Malformed antibody specificity '${trimmed}'` };
}

function parseValidCoordinates(
  latitude?: number,
  longitude?: number
): { lat: number; lon: number } | null {
  if (
    typeof latitude === "number" &&
    typeof longitude === "number" &&
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    latitude >= -90 &&
    latitude <= 90 &&
    longitude >= -180 &&
    longitude <= 180 &&
    (latitude !== 0 || longitude !== 0)
  ) {
    return { lat: latitude, lon: longitude };
  }
  return null;
}

export function resolveMatchCoordinates(
  city?: string,
  latitude?: number,
  longitude?: number
): { lat: number; lon: number } | null {
  const normalizedCity = typeof city === "string" ? city.toLowerCase().trim() : "";
  if (CITY_COORDS[normalizedCity]) {
    return CITY_COORDS[normalizedCity];
  }
  return parseValidCoordinates(latitude, longitude);
}

/**
 * Resolves patient/request coordinates preferring explicit valid lat/lon over city lookup,
 * falling back to CITY_COORDS when explicit coordinates are missing or invalid.
 */
export function resolvePatientMatchCoordinates(
  city?: string,
  latitude?: number,
  longitude?: number
): { lat: number; lon: number } | null {
  const explicitCoords = parseValidCoordinates(latitude, longitude);
  if (explicitCoords) {
    return explicitCoords;
  }
  const normalizedCity = typeof city === "string" ? city.toLowerCase().trim() : "";
  if (CITY_COORDS[normalizedCity]) {
    return CITY_COORDS[normalizedCity];
  }
  return null;
}

export class CoordinationEngine {
  private store: CoordinationStore;
  private dispatcher: NotificationDispatcher;
  private promotionLocks: Map<string, Promise<void>> = new Map();

  constructor(store?: CoordinationStore, dispatcher?: NotificationDispatcher) {
    this.store = store || getCoordinationStore();
    this.dispatcher =
      dispatcher ||
      new NotificationDispatcher({
        provider: buildNotificationProvider(),
        maxRetries: 3,
        store: this.store
      });
    if (dispatcher && !(dispatcher as any).hasStore?.()) {
      (dispatcher as any).setStore?.(this.store);
    }
  }

  public getDispatcher(): NotificationDispatcher {
    return this.dispatcher;
  }

  public getStore(): CoordinationStore {
    return this.store;
  }

  /**
   * Helper to validate state transitions according to the state machine
   */
  private validateTransition(from: RequestStatus, to: RequestStatus): void {
    const allowed = VALID_TRANSITIONS[from] || [];
    if (!allowed.includes(to)) {
      throw new Error(`Invalid lifecycle state transition from '${from}' to '${to}'. Allowed: [${allowed.join(", ")}]`);
    }
  }

  private assertActorEnvironmentBoundary(
    request: BloodRequestRecord,
    actor: ActorContext
  ): void {
    if (Boolean(actor.isDemo) !== Boolean((request as any).isDemo)) {
      throw new Error(
        `Unauthorized: Demo/production boundary mismatch for request '${request.requestId}'`
      );
    }
    if (Boolean(actor.isSynthetic) !== Boolean((request as any).isSynthetic)) {
      throw new Error(
        `Unauthorized: Synthetic/clinical boundary mismatch for request '${request.requestId}'`
      );
    }
  }

  /**
   * Enforces organization/site scope fail-closed: both coordinator and request
   * must carry matching organization/site scope.
   */
  private assertCoordinatorRequestScope(request: BloodRequestRecord, actor: ActorContext): void {
    this.assertActorEnvironmentBoundary(request, actor);
    if (actor.role !== "coordinator") return;
    const requestScope = resolveScope(request);
    const actorScope = resolveScope(actor);
    if (!isScopeAuthorized(actorScope, requestScope)) {
      throw new Error(
        `Unauthorized: Coordinator '${actor.userId}' is not authorized for request '${request.requestId}' organization/site scope`
      );
    }
  }

  /**
   * Helper to create and record an audit event
   */
  private async recordAuditEvent(
    request: BloodRequestRecord,
    toStatus: RequestStatus,
    action: string,
    actor: ActorContext,
    reason?: string,
    metadata?: Record<string, any>
  ): Promise<AuditEvent> {
    const event: AuditEvent = {
      eventId: `EVT-${Date.now()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
      timestamp: new Date().toISOString(),
      fromStatus: request.status,
      toStatus,
      action,
      actorRole: actor.role,
      actorId: actor.userId,
      reason,
      metadata: {
        requestId: request.requestId,
        ...metadata
      }
    };

    request.status = toStatus;
    request.updatedAt = event.timestamp;
    request.auditTrail.push(event);

    await this.store.saveAuditEvent(event);
    await this.store.saveRequest(request);
    return event;
  }

  /**
   * STAGE 1 & 2: Blood Request Creation & Validation
   */
  async createRequest(input: BloodRequestInput, actor: ActorContext, stableRequestId?: string): Promise<BloodRequestRecord> {
    // 1. Input Validation
    if (!input.patientId || !input.patientId.trim()) {
      throw new Error("Missing required field: patientId");
    }
    if (!input.patientName || !input.patientName.trim()) {
      throw new Error("Missing required field: patientName");
    }
    if (!input.bloodGroup || !input.bloodGroup.trim()) {
      throw new Error("Missing required field: bloodGroup");
    }

    const standardBg = input.bloodGroup.trim().toUpperCase();
    if (!ABO_COMPATIBILITY_TABLE[standardBg]) {
      throw new Error(`Invalid blood group '${input.bloodGroup}'. Must be one of: ${Object.keys(ABO_COMPATIBILITY_TABLE).join(", ")}`);
    }

    if (!input.city || !input.city.trim()) {
      throw new Error("Missing required field: city");
    }
    if (!input.hospital || !input.hospital.trim()) {
      throw new Error("Missing required field: hospital");
    }

    const units = input.unitsRequired && input.unitsRequired > 0 ? input.unitsRequired : 1;
    const urgency = input.urgency || "ROUTINE";
    const now = new Date().toISOString();
    const requestId = stableRequestId || `REQ-${Date.now()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;

    const actorScope = resolveScope(actor);
    const {
      organizationId: _ignoredInputOrgId,
      orgId: _ignoredInputShortOrgId,
      siteId: _ignoredInputSiteId,
      isDemo: _ignoredInputIsDemo,
      isSynthetic: _ignoredInputIsSynthetic,
      syntheticEnvironment: _ignoredInputSynthEnv,
      demoLabel: _ignoredInputDemoLabel,
      ...safeInput
    } = input as any;

    const record: BloodRequestRecord = {
      requestId,
      status: "CREATED",
      ...(actorScope.orgId ? { organizationId: actorScope.orgId, orgId: actorScope.orgId } : {}),
      ...(actorScope.siteId ? { siteId: actorScope.siteId } : {}),
      ...(actor.isDemo === true
        ? { isDemo: true, demoLabel: "SIMULATED_ACADEMIC_DEMO" }
        : {}),
      ...(actor.isSynthetic === true
        ? { isSynthetic: true, syntheticEnvironment: "SANDBOX_VERIFICATION" }
        : {}),
      input: {
        ...safeInput,
        bloodGroup: standardBg,
        unitsRequired: units,
        urgency
      },
      candidates: [],
      backupCandidates: [],
      approvedCandidateIds: [],
      requiredDonors: units,
      acceptedDonorsCount: 0,
      declinedDonorsCount: 0,
      isEscalated: false,
      auditTrail: [],
      notifications: [],
      createdAt: now,
      updatedAt: now
    };

    const auditEvent: AuditEvent = {
      eventId: stableRequestId
        ? `EVT-REQUEST-CREATED-${stableRequestId}`
        : `EVT-${Date.now()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
      timestamp: now,
      fromStatus: "CREATED",
      toStatus: "CREATED",
      action: "REQUEST_CREATED",
      actorRole: actor.role,
      actorId: actor.userId,
      reason: "Blood request submitted for thalassemia care coordination",
      metadata: {
        requestId,
        urgency,
        unitsRequired: units
      }
    };
    record.auditTrail.push(auditEvent);

    await this.store.saveAuditEvent(auditEvent);
    await this.store.saveRequest(record);
    return record;
  }

  /**
   * Canonical hard clinical eligibility and compatibility filter shared by
   * CoordinationEngine.generateMatches() and POST /api/match.
   */
  public async evaluateClinicalCandidates(
    donors: any[],
    input: ClinicalMatchInput
  ): Promise<ClinicalEvaluationResult> {
    const patientBlood = typeof input.patientBlood === "string" ? input.patientBlood.trim().toUpperCase() : "";
    if (!patientBlood || !ABO_COMPATIBILITY_TABLE[patientBlood]) {
      throw new Error("Invalid or unsupported patient blood group.");
    }

    const pCoords = resolvePatientMatchCoordinates(input.patientCity, input.patientLatitude, input.patientLongitude);
    if (!pCoords) {
      throw new Error("Patient location is unavailable; matching cannot estimate a distance.");
    }

    if (input.antibodyHistory !== undefined && !Array.isArray(input.antibodyHistory)) {
      throw new Error("Invalid antibodyHistory format: must be an array.");
    }
    const hasExplicitAbArray = Array.isArray(input.antibodyHistory);
    const antibodyHistory = hasExplicitAbArray ? input.antibodyHistory! : [];
    const resolvedAntibodyRules: AntibodyPhenotypeRule[] = [];
    const unsupportedAntibodies: string[] = [];
    for (const rawAb of antibodyHistory) {
      const classified = classifyAntibodyInput(rawAb);
      if (classified.kind === "MALFORMED") {
        throw new Error(`Malformed antibody in antibodyHistory: ${classified.reason}`);
      }
      if (classified.kind === "UNSUPPORTED_VALID") {
        unsupportedAntibodies.push(classified.specificity);
      } else {
        resolvedAntibodyRules.push(classified.rule);
      }
    }

    if (input.maxDistanceKm !== undefined) {
      if (typeof input.maxDistanceKm !== "number" || !Number.isFinite(input.maxDistanceKm) || input.maxDistanceKm <= 0) {
        throw new Error("Invalid permitted search radius: maxDistanceKm must be a positive finite number.");
      }
    }
    const maxDistanceKm = input.maxDistanceKm ?? 100;
    const minIntervalDays = resolveMinDonationIntervalDays(input.minDonationIntervalDays);
    const refDate = new Date();

    const excluded = {
      opted_out: 0,
      consent_blocked: 0,
      abo_fail: 0,
      conditions: 0,
      inactive: 0,
      distance: 0,
      antigen_fail: 0,
      incomplete: 0,
      review: 0,
    };

    const eligibleEntries: Array<{ candidate: DonorCandidate; donor: any }> = [];
    const reviewEntries: DonorReviewCandidate[] = [];

    const normalizedAbStatus = typeof input.antibodyHistoryStatus === "string"
      ? input.antibodyHistoryStatus.trim().toLowerCase()
      : "";
    const normalizedAbSource = typeof input.antibodyHistorySource === "string"
      ? input.antibodyHistorySource.trim().toLowerCase()
      : "";

    const isUnresolvedStatus = UNRESOLVED_ANTIBODY_STATUSES.has(normalizedAbStatus);
    const isUntrustedSource = UNTRUSTED_ANTIBODY_SOURCES.has(normalizedAbSource);
    const isNegativeOrMissingWithoutExplicitProof =
      (!hasExplicitAbArray || antibodyHistory.length === 0) &&
      !DOCUMENTED_NEGATIVE_ANTIBODY_STATUSES.has(normalizedAbStatus) &&
      !VERIFIED_ANTIBODY_SOURCES.has(normalizedAbSource);

    if (isUnresolvedStatus || isUntrustedSource || isNegativeOrMissingWithoutExplicitProof || unsupportedAntibodies.length > 0) {
      return {
        patientCoords: pCoords,
        eligibleEntries,
        reviewEntries,
        reviewRequired: true,
        reviewReason: "UNRESOLVED_PATIENT_ANTIBODY_HISTORY",
        ...(unsupportedAntibodies.length > 0 ? { unsupportedAntibodies } : {}),
        excluded,
      };
    }

    for (const d of donors) {
      const donorId = d.donorId || d.donor_id;
      if (typeof donorId !== "string" || !donorId.trim()) {
        excluded.incomplete += 1;
        continue;
      }
      const rawDonorBlood = d.bloodType ?? d.bloodGroup ?? d.blood_group;
      const donorBlood = typeof rawDonorBlood === "string" ? rawDonorBlood.trim().toUpperCase() : "";
      if (!donorBlood || !ABO_COMPATIBILITY_TABLE[donorBlood]) {
        excluded.incomplete += 1;
        continue;
      }
      const donorCoords = resolveMatchCoordinates(
        d.city,
        d.latitude !== undefined ? Number(d.latitude) : d.lat !== undefined ? Number(d.lat) : undefined,
        d.longitude !== undefined ? Number(d.longitude) : d.lon !== undefined ? Number(d.lon) : undefined
      );
      if (!donorCoords) {
        excluded.incomplete += 1;
        continue;
      }

      // Gate 1: Hard Filter — Major ABO & RhD Red-Cell Compatibility
      const compatibleBloods = ABO_COMPATIBILITY_TABLE[donorBlood] || [];
      const isAboCompatible = compatibleBloods.includes(patientBlood);
      if (!isAboCompatible) {
        excluded.abo_fail += 1;
        continue;
      }

      // Gate 6 Hard Proximity Radius Pre-Check (d > R -> EXCLUDE, never enter review/shortlist)
      const dist = haversineDistance(pCoords.lat, pCoords.lon, donorCoords.lat, donorCoords.lon);
      if (!Number.isFinite(dist) || dist < 0 || dist > maxDistanceKm) {
        excluded.distance += 1;
        continue;
      }

      // Gate 5 Hard Opt-Out & Denied Consent Exclusions
      const donorPhone = d.phone || d.mobile || d.phoneNumber || "";
      const isOptedOut = await this.store.isDonorOptedOut(donorId, donorPhone);
      if (isOptedOut) {
        excluded.opted_out += 1;
        continue;
      }
      if (d.consentNotify === false) {
        excluded.consent_blocked += 1;
        continue;
      }

      const donorName = `${d.firstName || ""} ${d.lastName || ""}`.trim() || d.donor_name || "Anonymous Donor";
      const rawPhone = d.phone || d.mobile || "";
      const reviewReasons: ReviewReasonCode[] = [];
      const reviewDetails: string[] = [];

      // Gate 5 Unknown/Missing Consent -> Review required; do not contact
      if (d.consentNotify !== true) {
        reviewReasons.push("UNKNOWN_DONOR_CONSENT");
        reviewDetails.push("Donor notification consent is missing or unknown.");
      }

      // Gate 2A: Minor Antigen Matching (when patient has known antibody specificities)
      let isAntigenCompatible = true;
      let alloimmunizationRisk: "LOW" | "MODERATE" | "HIGH" = "LOW";
      const extendedAntigens = d.extendedAntigens ?? d.extended_antigens;

      if (resolvedAntibodyRules.length > 0) {
        if (!Array.isArray(extendedAntigens) || extendedAntigens.length === 0) {
          reviewReasons.push("UNKNOWN_DONOR_ANTIGENS");
          reviewDetails.push("Donor extended antigen phenotype is missing or unknown for recorded patient antibodies.");
        } else {
          const normalizedAntigens = extendedAntigens
            .map((item: unknown) => (typeof item === "string" ? item.trim() : ""))
            .filter(Boolean);
          if (normalizedAntigens.length !== extendedAntigens.length) {
            reviewReasons.push("UNKNOWN_DONOR_ANTIGENS");
            reviewDetails.push("Donor extended antigen phenotype contains malformed entries.");
          } else {
            const antigenSet = new Set(normalizedAntigens);
            const antigenLowerSet = new Set(normalizedAntigens.map((a) => a.toLowerCase()));

            let hasConfirmedConflict = false;
            let hasMissingVerifiedNegative = false;
            for (const rule of resolvedAntibodyRules) {
              const hasConflict =
                rule.forbiddenExact.some((f) => antigenSet.has(f)) ||
                rule.forbiddenLower.some((f) => antigenLowerSet.has(f));
              if (hasConflict) {
                hasConfirmedConflict = true;
                break;
              }
              if (!antigenSet.has(rule.requiredNegative)) {
                hasMissingVerifiedNegative = true;
              }
            }

            if (hasConfirmedConflict) {
              isAntigenCompatible = false;
              alloimmunizationRisk = "HIGH";
              excluded.antigen_fail += 1;
              continue; // Confirmed antigen conflict: EXCLUDE
            }
            if (hasMissingVerifiedNegative) {
              reviewReasons.push("UNKNOWN_DONOR_ANTIGENS");
              reviewDetails.push("Donor lacks verified negative antigen markers for one or more patient antibodies.");
            }
          }
        }
      }

      // Gate 3: Preliminary Donor Eligibility (Exclude explicit ineligibility; missing/pending -> REVIEW)
      const persistedEligibility = d.eligibilityStatus ?? d.eligibility_status;
      const normalizedPersistedEligibility =
        typeof persistedEligibility === "string" ? persistedEligibility.trim().toLowerCase() : "";
      if (
        normalizedPersistedEligibility === "not eligible" ||
        normalizedPersistedEligibility === "ineligible" ||
        normalizedPersistedEligibility === "deferred"
      ) {
        excluded.conditions += 1;
        continue;
      }

      const conditionStatus = d.hasConditions ?? d.has_conditions;
      const normalizedCondition = typeof conditionStatus === "string" ? conditionStatus.trim().toLowerCase() : conditionStatus;
      if (normalizedCondition === "yes" || normalizedCondition === true) {
        excluded.conditions += 1;
        continue;
      }
      if (!(normalizedCondition === "no" || normalizedCondition === false)) {
        reviewReasons.push("MISSING_PRELIMINARY_ELIGIBILITY");
        reviewDetails.push("Donor preliminary screening status (hasConditions) is missing or unknown.");
      } else if (
        normalizedPersistedEligibility &&
        normalizedPersistedEligibility !== "eligible"
      ) {
        reviewReasons.push("MISSING_PRELIMINARY_ELIGIBILITY");
        reviewDetails.push(`Donor preliminary eligibility status '${persistedEligibility}' requires review.`);
      }

      // Gate 4: Explicit Donation History & Configurable Interval Check
      const rawHistoryType = d.donationHistoryType ?? d.donation_history_type;
      const normalizedHistoryType = typeof rawHistoryType === "string" ? rawHistoryType.trim().toUpperCase() : "";
      const lastDonationValue = d.lastDonated || d.last_donation_date || d.last_donated;
      let daysSinceLast: number | null = null;
      let activityStatus: "ACTIVE" | "INACTIVE" | "FIRST_TIME" | "REVIEW" = "ACTIVE";

      if (normalizedHistoryType === "FIRST_TIME") {
        if (lastDonationValue) {
          reviewReasons.push("INCONSISTENT_DONATION_HISTORY");
          reviewDetails.push("First-time donor record unexpectedly contains a previous donation date.");
        } else {
          activityStatus = "FIRST_TIME";
          daysSinceLast = null;
        }
      } else if (normalizedHistoryType === "PREVIOUS_DONOR") {
        if (!lastDonationValue) {
          reviewReasons.push("MISSING_DONATION_HISTORY");
          reviewDetails.push("Previous donor is missing a last donation date.");
        } else {
          const lastDate = parseDonationDateStrict(lastDonationValue);
          if (!lastDate || lastDate.getTime() > refDate.getTime()) {
            reviewReasons.push("INVALID_DONATION_HISTORY");
            reviewDetails.push("Previous donor has an invalid or future last donation date.");
          } else {
            daysSinceLast = Math.floor((refDate.getTime() - lastDate.getTime()) / (1000 * 60 * 60 * 24));
            if (daysSinceLast < minIntervalDays) {
              excluded.inactive += 1;
              continue;
            }
            activityStatus = "ACTIVE";
          }
        }
      } else if (normalizedHistoryType) {
        reviewReasons.push("INVALID_DONATION_HISTORY");
        reviewDetails.push(`Unrecognized donationHistoryType '${rawHistoryType}'.`);
      } else {
        // Never infer FIRST_TIME merely because lastDonated is empty.
        if (!lastDonationValue) {
          reviewReasons.push("MISSING_DONATION_HISTORY");
          reviewDetails.push("Donor donation history is not recorded.");
        } else {
          const lastDate = parseDonationDateStrict(lastDonationValue);
          if (!lastDate || lastDate.getTime() > refDate.getTime()) {
            reviewReasons.push("INVALID_DONATION_HISTORY");
            reviewDetails.push("Donor has an invalid or future last donation date.");
          } else {
            daysSinceLast = Math.floor((refDate.getTime() - lastDate.getTime()) / (1000 * 60 * 60 * 24));
            if (daysSinceLast < minIntervalDays) {
              excluded.inactive += 1;
              continue;
            }
            activityStatus = "ACTIVE";
          }
        }
      }

      if (reviewReasons.length > 0) {
        excluded.review += 1;
        reviewEntries.push({
          donorId,
          donorName,
          bloodGroup: donorBlood,
          city: d.city || "Location unavailable",
          distanceKm: dist,
          eligibilityDecision: "REVIEW",
          reviewReasons,
          reviewDetails,
          daysSinceLastDonation: daysSinceLast,
        });
        continue;
      }

      // Part C: Operational Distance-Based Ranking (P = 100 * (1 - d / R), clamped 0..100)
      const rawPriority = 100 * (1 - dist / maxDistanceKm);
      const operationalPriorityScore = Math.round(Math.max(0, Math.min(100, rawPriority)));
      const preliminaryEligibilitySource: "clinician_verified" | "self_reported_only" =
        normalizedPersistedEligibility === "eligible" ? "clinician_verified" : "self_reported_only";

      eligibleEntries.push({
        donor: d,
        candidate: {
          donorId,
          donorName,
          bloodGroup: donorBlood,
          city: d.city || "Location unavailable",
          distanceKm: dist,
          isAboCompatible,
          isAntigenCompatible,
          alloimmunizationRisk,
          eligibilityDecision: "PASS",
          preliminaryEligibilitySource,
          requiresClinicalScreening: true,
          compositeScore: operationalPriorityScore,
          operationalPriorityScore,
          searchRadiusKm: maxDistanceKm,
          mlAssistiveApplied: false,
          daysSinceLastDonation: daysSinceLast,
          activityStatus,
          selectedForOutreach: false,
          responseStatus: "PENDING",
          rawPhone
        }
      });
    }

    eligibleEntries.sort(
      (a, b) =>
        (b.candidate.compositeScore - a.candidate.compositeScore) ||
        (a.candidate.distanceKm - b.candidate.distanceKm) ||
        a.candidate.donorId.localeCompare(b.candidate.donorId)
    );

    return { patientCoords: pCoords, eligibleEntries, reviewEntries, excluded };
  }

  /**
   * Coordinator-only action to record verified patient antibody status/history on an
   * existing request before deterministic donor matching runs.
   */
  async setCoordinatorVerifiedAntibodyHistory(
    requestId: string,
    actor: ActorContext,
    input: {
      antibodyHistoryStatus: "recorded" | "negative" | "none";
      antibodyHistory?: string[];
    }
  ): Promise<BloodRequestRecord> {
    if (actor.role !== "coordinator") {
      throw new Error("Unauthorized: Only an authenticated coordinator may verify antibody history.");
    }
    const request = await this.store.getRequest(requestId);
    if (!request) {
      throw new Error(`Blood request '${requestId}' not found`);
    }
    this.assertCoordinatorRequestScope(request, actor);

    const normalizedStatus = typeof input.antibodyHistoryStatus === "string"
      ? input.antibodyHistoryStatus.trim().toLowerCase()
      : "";
    if (!["recorded", "negative", "none"].includes(normalizedStatus)) {
      throw new Error("Invalid antibodyHistoryStatus: must be 'negative', 'none', or 'recorded'.");
    }
    if (input.antibodyHistory !== undefined && !Array.isArray(input.antibodyHistory)) {
      throw new Error("Invalid antibodyHistory format: must be an array.");
    }

    const antibodies = Array.isArray(input.antibodyHistory)
      ? input.antibodyHistory
      : [];
    for (const rawAb of antibodies) {
      const classified = classifyAntibodyInput(rawAb);
      if (classified.kind === "MALFORMED") {
        throw new Error(`Malformed antibody in antibodyHistory: ${classified.reason}`);
      }
    }

    request.input.antibodyHistoryStatus = normalizedStatus as "recorded" | "negative" | "none";
    request.input.antibodyHistory = [...antibodies];
    request.input.antibodyHistorySource = "coordinator_recorded";

    await this.recordAuditEvent(
      request,
      request.status,
      "ANTIBODY_HISTORY_VERIFIED",
      actor,
      `Coordinator verified patient antibody status (${normalizedStatus})`,
      {
        antibodyHistoryStatus: normalizedStatus,
        antibodyCount: antibodies.length,
        antibodyHistorySource: "coordinator_recorded",
      }
    );

    return request;
  }


  /**
   * STAGE 3 & 4: Matching Engine Invocation & Candidate Generation
   * Applies deterministic ABO compatibility, 90-day activity, antibody conflict detection, and proximity ranking.
   */
  async generateMatches(
    requestId: string,
    actor: ActorContext,
    options: { maxPrimary?: number; maxBackup?: number; maxCandidates?: number; maxDistanceKm?: number } = {}
  ): Promise<BloodRequestRecord> {
    const request = await this.store.getRequest(requestId);
    if (!request) {
      throw new Error(`Blood request '${requestId}' not found`);
    }

    this.assertActorEnvironmentBoundary(request, actor);
    if (Boolean((request as any).isSynthetic) || Boolean(actor.isSynthetic)) {
      this.assertCoordinatorRequestScope(request, actor);
    }

    this.validateTransition(request.status, "MATCHING");
    await this.recordAuditEvent(request, "MATCHING", "MATCHING_STARTED", actor);

    const allDonors = await this.store.getDonors();
    const isDemoRequest = Boolean(actor.isDemo) || Boolean((request as any).isDemo);
    const isSyntheticRequest = Boolean(actor.isSynthetic) || Boolean((request as any).isSynthetic);
    const requestScope = resolveScope(request);
    const actorScope = resolveScope(actor);
    const effectiveOrgId = requestScope.orgId ?? actorScope.orgId;
    const effectiveSiteId = requestScope.siteId ?? actorScope.siteId;

    const donors = allDonors.filter((d: any) => {
      const donorIsDemo = Boolean(d?.isDemo);
      const donorIsSynthetic = Boolean(d?.isSynthetic);
      if (donorIsDemo !== isDemoRequest) return false;
      if (donorIsSynthetic !== isSyntheticRequest) return false;
      if (isDemoRequest || isSyntheticRequest) {
        const donorScope = resolveScope(d);
        if (effectiveOrgId && donorScope.orgId !== effectiveOrgId) return false;
        if (effectiveSiteId && donorScope.siteId !== effectiveSiteId) return false;
        return true;
      }
      if (effectiveOrgId || effectiveSiteId) {
        const donorScope = resolveScope(d);
        if (effectiveOrgId && donorScope.orgId && donorScope.orgId !== effectiveOrgId) return false;
        if (effectiveSiteId && donorScope.siteId && donorScope.siteId !== effectiveSiteId) return false;
      }
      return true;
    });

    const rawPrimary = options.maxPrimary ?? options.maxCandidates ?? 5;
    const maxPrimary = Number.isFinite(rawPrimary) && rawPrimary >= 0 ? Math.floor(rawPrimary) : 5;
    const rawBackup = options.maxBackup ?? 10;
    const maxBackup = Number.isFinite(rawBackup) && rawBackup >= 0 ? Math.floor(rawBackup) : 10;

    const evalResult = await this.evaluateClinicalCandidates(donors, {
      patientBlood: request.input.bloodGroup,
      patientCity: request.input.city,
      patientLatitude: request.input.latitude,
      patientLongitude: request.input.longitude,
      antibodyHistory: request.input.antibodyHistory,
      antibodyHistoryStatus: request.input.antibodyHistoryStatus,
      antibodyHistorySource: request.input.antibodyHistorySource,
      maxDistanceKm: options.maxDistanceKm !== undefined ? options.maxDistanceKm : 100,
    });
    const { eligibleEntries, reviewEntries } = evalResult;

    // 7. Experimental Donor Activity Prediction (invoked ONLY after all clinical hard filters pass).
    // Displayed separately; never overrides eligibility and never modifies operational ranking.
    const candidates = await this.applyAssistiveMlRanking(eligibleEntries);

    candidates.sort((a, b) =>
      ((b.isAboCompatible && b.isAntigenCompatible ? 1 : 0) - (a.isAboCompatible && a.isAntigenCompatible ? 1 : 0)) ||
      (b.compositeScore - a.compositeScore) ||
      (a.distanceKm - b.distanceKm) ||
      a.donorId.localeCompare(b.donorId)
    );

    const seenDonorIds = new Set<string>();
    const uniqueEligible = candidates.filter((c) => {
      if (seenDonorIds.has(c.donorId)) return false;
      seenDonorIds.add(c.donorId);
      return true;
    });

    request.candidates = uniqueEligible.slice(0, maxPrimary).map((c) => ({
      ...c,
      tier: "PRIMARY" as const,
    }));
    request.backupCandidates = uniqueEligible.slice(maxPrimary, maxPrimary + maxBackup).map((c) => ({
      ...c,
      tier: "BACKUP" as const,
    }));
    request.reviewCandidates = reviewEntries;
    request.clinicalMatchingStatus = evalResult.reviewRequired
      ? {
          status: "REVIEW",
          reason: "unresolved_patient_antibody_history",
          ...(evalResult.unsupportedAntibodies?.length ? { unsupportedAntibodies: evalResult.unsupportedAntibodies } : {}),
        }
      : { status: "READY" };

    this.validateTransition(request.status, "PENDING_COORDINATOR_REVIEW");
    await this.recordAuditEvent(
      request,
      "PENDING_COORDINATOR_REVIEW",
      "MATCHES_GENERATED",
      actor,
      `Generated ${request.candidates.length} primary and ${request.backupCandidates.length} backup compatible candidates for coordinator review`,
      {
        candidatesCount: request.candidates.length,
        backupCandidatesCount: request.backupCandidates.length,
      }
    );

    return request;
  }

  /**
   * Transitions a request out of transient `MATCHING` back to `PENDING_COORDINATOR_REVIEW`
   * if automated matching could not complete (e.g. missing patient location).
   */
  async deferMatchingForReview(
    requestId: string,
    actor: ActorContext,
    reason: string
  ): Promise<BloodRequestRecord> {
    const request = await this.store.getRequest(requestId);
    if (!request) {
      throw new Error(`Blood request '${requestId}' not found`);
    }
    if (request.status === "MATCHING") {
      this.validateTransition("MATCHING", "PENDING_COORDINATOR_REVIEW");
      await this.recordAuditEvent(
        request,
        "PENDING_COORDINATOR_REVIEW",
        "MATCHING_DEFERRED_FOR_REVIEW",
        actor,
        reason
      );
    }
    return request;
  }


  private async withRequestLock<T>(requestId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.promotionLocks.get(requestId) || Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const nextChain = prev.then(() => gate, () => gate);
    this.promotionLocks.set(requestId, nextChain);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.promotionLocks.get(requestId) === nextChain) {
        this.promotionLocks.delete(requestId);
      }
    }
  }

  /**
   * Promotes the highest-ranked eligible backup donor when a primary donor becomes unavailable.
   * Uses optimistic CAS + per-request serialization to guarantee atomicity and prevent duplicate promotion.
   */
  async promoteBackupDonor(
    requestId: string,
    failedDonorId: string,
    actor: ActorContext,
    reason: CandidateTerminalReason
  ): Promise<BloodRequestRecord> {
    if (actor.role !== "coordinator" && actor.role !== "system") {
      throw new Error(
        `Unauthorized: Coordinator or system authorization is required to promote backup donors (role: ${actor.role})`
      );
    }

    const validReasons: CandidateTerminalReason[] = [
      "DECLINED",
      "DEFERRED",
      "TIMED_OUT",
      "SCREENING_FAILED",
    ];
    if (!validReasons.includes(reason)) {
      throw new Error(
        `Invalid terminal reason '${reason}'. Must be one of: ${validReasons.join(", ")}`
      );
    }

    if (!failedDonorId || !failedDonorId.trim()) {
      throw new Error("Missing required failedDonorId");
    }

    return this.withRequestLock(requestId, async () => {
      const maxAttempts = 5;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const request = await this.store.getRequest(requestId);
        if (!request) {
          throw new Error(`Blood request '${requestId}' not found`);
        }
        this.assertCoordinatorRequestScope(request, actor);

        const expectedUpdatedAt = request.updatedAt;
        const primaryCandidates = Array.isArray(request.candidates) ? [...request.candidates] : [];
        const backupPool = Array.isArray(request.backupCandidates) ? [...request.backupCandidates] : [];

        const failedIndex = primaryCandidates.findIndex((c) => c.donorId === failedDonorId);
        if (failedIndex < 0) {
          throw new Error(`Donor '${failedDonorId}' is not in primary candidates for request '${requestId}'`);
        }

        const existingFailed = primaryCandidates[failedIndex];
        if (existingFailed.terminalReason) {
          // Idempotent return on duplicate or retried promotion for an already-terminated donor
          return request;
        }

        const updatedFailed: DonorCandidate = {
          ...existingFailed,
          terminalReason: reason,
          selectedForOutreach: false,
          ...(reason === "DECLINED" ? { responseStatus: "DECLINED" as const } : {}),
          ...(reason === "TIMED_OUT" ? { responseStatus: "TIMED_OUT" as const } : {}),
        };
        primaryCandidates[failedIndex] = updatedFailed;

        const nextApprovedIds = (request.approvedCandidateIds || []).filter((id) => id !== failedDonorId);
        const primaryIdSet = new Set(primaryCandidates.map((c) => c.donorId));

        const donors = await this.store.getDonors();
        const requestScope = resolveScope(request);
        const isDemoReq = Boolean((request as any).isDemo);
        const isSyntheticReq = Boolean((request as any).isSynthetic);
        const donorById = new Map<string, any>();
        for (const d of donors) {
          if (Boolean(d?.isDemo) !== isDemoReq) continue;
          if (Boolean(d?.isSynthetic) !== isSyntheticReq) continue;
          if (isDemoReq || isSyntheticReq || requestScope.orgId || requestScope.siteId) {
            const donorScope = resolveScope(d);
            if (isDemoReq || isSyntheticReq || donorScope.orgId || donorScope.siteId) {
              if (!isScopeAuthorized(requestScope, donorScope)) continue;
            }
          }
          const dId = d.donorId || d.donor_id;
          if (dId) donorById.set(dId, d);
        }

        let promotedCandidate: DonorCandidate | null = null;
        for (const backup of backupPool) {
          if (primaryIdSet.has(backup.donorId)) {
            continue;
          }

          const donorRecord = donorById.get(backup.donorId);
          if (!donorRecord || donorRecord.consentNotify !== true) {
            continue;
          }

          const phoneToCheck =
            backup.rawPhone || donorRecord.phone || donorRecord.mobile || donorRecord.phoneNumber || "";
          const optedOut = await this.store.isDonorOptedOut(backup.donorId, phoneToCheck);
          if (optedOut) {
            continue;
          }

          const { eligibleEntries } = await this.evaluateClinicalCandidates([donorRecord], {
            patientBlood: request.input.bloodGroup,
            patientCity: request.input.city,
            patientLatitude: request.input.latitude,
            patientLongitude: request.input.longitude,
            antibodyHistory: request.input.antibodyHistory,
            antibodyHistoryStatus: request.input.antibodyHistoryStatus,
            antibodyHistorySource: request.input.antibodyHistorySource,
            maxDistanceKm: Number.MAX_SAFE_INTEGER,
          });
          if (eligibleEntries.length === 0) {
            continue;
          }

          const cleanBackup: DonorCandidate = {
            ...backup,
            tier: "PRIMARY",
            selectedForOutreach: false,
            responseStatus: "PENDING",
          };
          delete cleanBackup.terminalReason;
          promotedCandidate = cleanBackup;
          break;
        }

        const prevMs = Date.parse(expectedUpdatedAt) || 0;
        const nextTimestamp = new Date(Math.max(Date.now(), prevMs + 1)).toISOString();

        let event: AuditEvent;
        let nextRecord: BloodRequestRecord;

        if (promotedCandidate) {
          const remainingBackups = backupPool.filter((b) => b.donorId !== promotedCandidate!.donorId);
          primaryCandidates.push(promotedCandidate);

          const wasAcceptedReplacement = existingFailed.responseStatus === "ACCEPTED";
          const nextAcceptedCount = wasAcceptedReplacement
            ? Math.max(0, (request.acceptedDonorsCount || 0) - 1)
            : (request.acceptedDonorsCount || 0);
          let nextStatus: RequestStatus = request.status;
          if (
            wasAcceptedReplacement &&
            request.status === "ACCEPTED_FULFILLED" &&
            nextAcceptedCount < (request.requiredDonors || 1)
          ) {
            nextStatus = nextAcceptedCount > 0 ? "PARTIALLY_ACCEPTED" : "AWAITING_RESPONSES";
            this.validateTransition(request.status, nextStatus);
          }

          event = {
            eventId: `EVT-${Date.now()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
            timestamp: nextTimestamp,
            fromStatus: request.status,
            toStatus: nextStatus,
            action: "BACKUP_PROMOTED",
            actorRole: actor.role,
            actorId: actor.userId,
            reason: `Promoted backup donor '${promotedCandidate.donorId}' after '${failedDonorId}' (${reason})`,
            metadata: {
              requestId: request.requestId,
              failedDonorId,
              terminalReason: reason,
              promotedDonorId: promotedCandidate.donorId,
              remainingBackupCount: remainingBackups.length,
            },
          };

          nextRecord = {
            ...request,
            status: nextStatus,
            acceptedDonorsCount: nextAcceptedCount,
            candidates: primaryCandidates,
            backupCandidates: remainingBackups,
            approvedCandidateIds: nextApprovedIds,
            auditTrail: [...(request.auditTrail || []), event],
            updatedAt: nextTimestamp,
          };
        } else {
          const exhaustionReason = `Backup donor pool exhausted after '${failedDonorId}' (${reason}); coordinator escalation required`;
          event = {
            eventId: `EVT-${Date.now()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
            timestamp: nextTimestamp,
            fromStatus: request.status,
            toStatus: request.status,
            action: "BACKUP_EXHAUSTED",
            actorRole: actor.role,
            actorId: actor.userId,
            reason: exhaustionReason,
            metadata: {
              requestId: request.requestId,
              failedDonorId,
              terminalReason: reason,
              remainingBackupCount: 0,
            },
          };

          nextRecord = {
            ...request,
            candidates: primaryCandidates,
            backupCandidates: backupPool,
            approvedCandidateIds: nextApprovedIds,
            isEscalated: true,
            escalationReason: exhaustionReason,
            escalatedAt: request.escalatedAt || nextTimestamp,
            auditTrail: [...(request.auditTrail || []), event],
            updatedAt: nextTimestamp,
          };
        }

        const swapped = await this.store.compareAndSwapRequest(
          requestId,
          expectedUpdatedAt,
          nextRecord
        );
        if (swapped) {
          await this.store.saveAuditEvent(event);
          return nextRecord;
        }
      }

      throw new Error(`Concurrent modification conflict while promoting backup donor for request '${requestId}'`);
    });
  }

  /**
   * C1: Claims or reassigns a blood request in the shared organization queue to an authorized coordinator.
   * Uses per-request serialization + optimistic CAS to prevent duplicate/concurrent assignment races.
   */
  async assignCoordinator(
    requestId: string,
    actor: ActorContext,
    options: {
      assigneeCoordinatorId?: string;
      assigneeCoordinatorName?: string;
      allowReassign?: boolean;
      reason?: string;
    } = {}
  ): Promise<BloodRequestRecord> {
    if (actor.role !== "coordinator") {
      throw new Error(
        `Unauthorized: Coordinator authorization is required to assign requests (role: ${actor.role})`
      );
    }

    const targetCoordinatorId =
      typeof options.assigneeCoordinatorId === "string" && options.assigneeCoordinatorId.trim()
        ? options.assigneeCoordinatorId.trim()
        : actor.userId;

    if (!targetCoordinatorId || !targetCoordinatorId.trim()) {
      throw new Error("Missing required coordinator identifier for assignment");
    }

    return this.withRequestLock(requestId, async () => {
      const maxAttempts = 5;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const request = await this.store.getRequest(requestId);
        if (!request) {
          throw new Error(`Blood request '${requestId}' not found`);
        }

        this.assertCoordinatorRequestScope(request, actor);

        const terminalStatuses: RequestStatus[] = [
          "COMPLETED",
          "CANCELLED",
          "COORDINATOR_REJECTED",
        ];
        if (terminalStatuses.includes(request.status)) {
          throw new Error(
            `Cannot assign coordinator for request '${requestId}' in terminal status '${request.status}'`
          );
        }

        if (request.assignedCoordinatorId === targetCoordinatorId) {
          // Reconcile the persisted assignment audit event into coordination_audit_logs
          // in case an earlier attempt succeeded CAS but failed audit-log persistence.
          const latestAssignEvent = [...(request.auditTrail || [])]
            .reverse()
            .find(
              (ev) =>
                (ev.action === "COORDINATOR_ASSIGNED" || ev.action === "COORDINATOR_REASSIGNED") &&
                ev.metadata?.assignedCoordinatorId === targetCoordinatorId
            );
          if (latestAssignEvent) {
            await this.store.saveAuditEvent(latestAssignEvent);
          }
          return request;
        }

        if (
          request.assignedCoordinatorId &&
          request.assignedCoordinatorId !== targetCoordinatorId &&
          !options.allowReassign
        ) {
          throw new Error(
            `Conflict: Request '${requestId}' is already assigned to coordinator '${request.assignedCoordinatorId}'`
          );
        }

        const expectedUpdatedAt = request.updatedAt;
        const prevMs = Date.parse(expectedUpdatedAt) || 0;
        const nextTimestamp = new Date(Math.max(Date.now(), prevMs + 1)).toISOString();
        const isReassignment = Boolean(request.assignedCoordinatorId);
        const action = isReassignment ? "COORDINATOR_REASSIGNED" : "COORDINATOR_ASSIGNED";

        const event: AuditEvent = {
          eventId: `EVT-${Date.now()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
          timestamp: nextTimestamp,
          fromStatus: request.status,
          toStatus: request.status,
          action,
          actorRole: actor.role,
          actorId: actor.userId,
          reason:
            options.reason ||
            (isReassignment
              ? `Reassigned request from '${request.assignedCoordinatorId}' to '${targetCoordinatorId}'`
              : `Assigned request to coordinator '${targetCoordinatorId}'`),
          metadata: {
            requestId: request.requestId,
            previousCoordinatorId: request.assignedCoordinatorId || null,
            assignedCoordinatorId: targetCoordinatorId,
          },
        };

        const nextRecord: BloodRequestRecord = {
          ...request,
          assignedCoordinatorId: targetCoordinatorId,
          assignedCoordinatorName:
            options.assigneeCoordinatorName?.trim() || targetCoordinatorId,
          assignedAt: nextTimestamp,
          auditTrail: [...(request.auditTrail || []), event],
          updatedAt: nextTimestamp,
        };

        const swapped = await this.store.compareAndSwapRequest(
          requestId,
          expectedUpdatedAt,
          nextRecord
        );
        if (swapped) {
          await this.store.saveAuditEvent(event);
          return nextRecord;
        }
      }

      throw new Error(`Concurrent modification conflict while assigning coordinator for request '${requestId}'`);
    });
  }

  /**
   * C2 Stage 13 & 14: Records blood-centre pre-donation screening outcome (PASSED / FAILED)
   * for an ACCEPTED donor. On FAILED, automatically activates backup donor promotion.
   */
  async recordScreeningOutcome(
    requestId: string,
    donorId: string,
    outcome: "PASSED" | "FAILED",
    actor: ActorContext,
    options: { deferralReason?: string } = {}
  ): Promise<BloodRequestRecord> {
    if (actor.role !== "blood_centre" && actor.role !== "coordinator") {
      throw new Error(
        `Unauthorized: Blood-centre or coordinator authorization is required to record screening (role: ${actor.role})`
      );
    }

    if (!donorId || !donorId.trim()) {
      throw new Error("Missing required donorId");
    }

    if (outcome !== "PASSED" && outcome !== "FAILED") {
      throw new Error(`Invalid screening outcome '${outcome}'. Must be PASSED or FAILED`);
    }

    const updated = await this.withRequestLock(requestId, async () => {
      const maxAttempts = 5;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const request = await this.store.getRequest(requestId);
        if (!request) {
          throw new Error(`Blood request '${requestId}' not found`);
        }

        const requestScope = resolveScope(request);
        const actorScope = resolveScope(actor);
        if (Boolean(actor.isDemo) !== Boolean((request as any).isDemo) || !isScopeAuthorized(actorScope, requestScope)) {
          throw new Error(
            `Unauthorized: Staff '${actor.userId}' is not authorized for request '${request.requestId}' organization/site scope`
          );
        }

        const allowedStates: RequestStatus[] = [
          "AWAITING_RESPONSES",
          "PARTIALLY_ACCEPTED",
          "ACCEPTED_FULFILLED",
          "ESCALATED",
        ];
        if (!allowedStates.includes(request.status)) {
          throw new Error(
            `Cannot record screening outcome for request '${requestId}' in status '${request.status}'`
          );
        }

        const candidate = request.candidates.find((c) => c.donorId === donorId);
        if (!candidate) {
          throw new Error(`Donor '${donorId}' is not a candidate for request '${requestId}'`);
        }
        if (candidate.responseStatus !== "ACCEPTED") {
          throw new Error(
            `Cannot screen donor '${donorId}' with responseStatus '${candidate.responseStatus}'; donor must have ACCEPTED`
          );
        }

        const existingScreening = (request.clinicalEvents || []).find(
          (ev) => ev.type === "SCREENING" && ev.donorId === donorId
        );
        if (existingScreening) {
          if (existingScreening.outcome === outcome) {
            await this.store.saveClinicalEvent(existingScreening);
            const existingAudit = (request.auditTrail || []).find(
              (ev) => ev.metadata?.clinicalEventId === existingScreening.clinicalEventId
            );
            if (existingAudit) {
              await this.store.saveAuditEvent(existingAudit);
            }
            return request;
          }
          throw new Error(
            `Conflict: Screening outcome '${existingScreening.outcome}' already recorded for donor '${donorId}'`
          );
        }

        const expectedUpdatedAt = request.updatedAt;
        const prevMs = Date.parse(expectedUpdatedAt) || 0;
        const nextTimestamp = new Date(Math.max(Date.now(), prevMs + 1)).toISOString();

        const clinicalEvent: HospitalClinicalEvent = {
          clinicalEventId: `CLN-${Date.now()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
          type: "SCREENING",
          requestId: request.requestId,
          donorId,
          outcome,
          ...(outcome === "FAILED" && options.deferralReason
            ? { deferralReason: options.deferralReason.trim() }
            : {}),
          recordedBy: actor.userId,
          recordedByRole: actor.role === "blood_centre" ? "blood_centre" : "coordinator",
          organizationId: request.organizationId || request.orgId,
          orgId: request.orgId || request.organizationId,
          siteId: request.siteId,
          verifiedAt: nextTimestamp,
        };

        const action = outcome === "PASSED" ? "SCREENING_PASSED" : "SCREENING_FAILED";
        const auditEvent: AuditEvent = {
          eventId: `EVT-${Date.now()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
          timestamp: nextTimestamp,
          fromStatus: request.status,
          toStatus: request.status,
          action,
          actorRole: actor.role,
          actorId: actor.userId,
          reason:
            outcome === "FAILED"
              ? options.deferralReason?.trim() || `Pre-donation screening failed for donor '${donorId}'`
              : `Pre-donation screening passed for donor '${donorId}'`,
          metadata: {
            requestId: request.requestId,
            donorId,
            clinicalEventId: clinicalEvent.clinicalEventId,
            outcome,
          },
        };

        const nextRecord: BloodRequestRecord = {
          ...request,
          clinicalEvents: [...(request.clinicalEvents || []), clinicalEvent],
          auditTrail: [...(request.auditTrail || []), auditEvent],
          updatedAt: nextTimestamp,
        };

        const swapped = await this.store.compareAndSwapRequest(
          requestId,
          expectedUpdatedAt,
          nextRecord
        );
        if (swapped) {
          await this.store.saveClinicalEvent(clinicalEvent);
          await this.store.saveAuditEvent(auditEvent);
          return nextRecord;
        }
      }

      throw new Error(`Concurrent modification conflict while recording screening for request '${requestId}'`);
    });

    if (outcome === "FAILED") {
      return this.promoteBackupDonor(
        requestId,
        donorId,
        {
          userId: actor.userId,
          role: "system",
          organizationId: actor.organizationId,
          orgId: actor.orgId,
          siteId: actor.siteId,
        },
        "SCREENING_FAILED"
      );
    }

    return updated;
  }

  /**
   * C2 Stage 15: Records verified blood donation & collected unit ID after screening PASSED,
   * and updates the donor's lastDonated timestamp.
   */
  async recordDonation(
    requestId: string,
    donorId: string,
    unitId: string,
    actor: ActorContext,
    options: { collectedUnits?: number; collectedAt?: string } = {}
  ): Promise<BloodRequestRecord> {
    if (actor.role !== "blood_centre" && actor.role !== "coordinator") {
      throw new Error(
        `Unauthorized: Blood-centre or coordinator authorization is required to record donation (role: ${actor.role})`
      );
    }

    const cleanUnitId = typeof unitId === "string" ? unitId.trim() : "";
    if (!donorId || !donorId.trim()) {
      throw new Error("Missing required donorId");
    }
    if (!cleanUnitId) {
      throw new Error("Missing required unitId");
    }

    if (options.collectedUnits !== undefined) {
      if (
        typeof options.collectedUnits !== "number" ||
        !Number.isInteger(options.collectedUnits) ||
        options.collectedUnits < 1 ||
        options.collectedUnits > 10
      ) {
        throw new Error("Invalid collectedUnits: must be an integer between 1 and 10");
      }
    }
    if (options.collectedAt !== undefined) {
      const parsedMs = Date.parse(options.collectedAt);
      if (typeof options.collectedAt !== "string" || Number.isNaN(parsedMs)) {
        throw new Error("Invalid collectedAt: must be a valid ISO-8601 timestamp");
      }
      if (parsedMs > Date.now() + 5 * 60 * 1000) {
        throw new Error("Invalid collectedAt: timestamp cannot be in the future");
      }
    }

    const collectedUnitsCount = options.collectedUnits ?? 1;

    return this.withRequestLock(requestId, async () => {
      const maxAttempts = 5;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const request = await this.store.getRequest(requestId);
        if (!request) {
          throw new Error(`Blood request '${requestId}' not found`);
        }

        const requestScope = resolveScope(request);
        const actorScope = resolveScope(actor);
        if (Boolean(actor.isDemo) !== Boolean((request as any).isDemo) || !isScopeAuthorized(actorScope, requestScope)) {
          throw new Error(
            `Unauthorized: Staff '${actor.userId}' is not authorized for request '${request.requestId}' organization/site scope`
          );
        }

        const allowedStates: RequestStatus[] = [
          "PARTIALLY_ACCEPTED",
          "ACCEPTED_FULFILLED",
          "ESCALATED",
        ];
        if (!allowedStates.includes(request.status)) {
          throw new Error(
            `Cannot record donation for request '${requestId}' in status '${request.status}'`
          );
        }

        const candidate = request.candidates.find((c) => c.donorId === donorId);
        if (!candidate) {
          throw new Error(`Donor '${donorId}' is not a candidate for request '${requestId}'`);
        }
        if (candidate.responseStatus !== "ACCEPTED") {
          throw new Error(
            `Cannot record donation for donor '${donorId}' with responseStatus '${candidate.responseStatus}'`
          );
        }

        const passedScreening = (request.clinicalEvents || []).find(
          (ev) => ev.type === "SCREENING" && ev.donorId === donorId && ev.outcome === "PASSED"
        );
        if (!passedScreening) {
          throw new Error(
            `Cannot record donation for donor '${donorId}' before pre-donation screening has PASSED`
          );
        }

        const existingUnit = (request.collectedUnits || []).find((u) => u.unitId === cleanUnitId);
        if (existingUnit) {
          if (existingUnit.donorId === donorId) {
            const existingEvent = (request.clinicalEvents || []).find(
              (ev) => ev.clinicalEventId === existingUnit.clinicalEventId
            );
            if (existingEvent) await this.store.saveClinicalEvent(existingEvent);
            await this.store.updateDonorLastDonated(donorId, existingUnit.collectedAt);
            const existingAudit = (request.auditTrail || []).find(
              (ev) => ev.metadata?.clinicalEventId === existingUnit.clinicalEventId
            );
            if (existingAudit) await this.store.saveAuditEvent(existingAudit);
            return request;
          }
          throw new Error(
            `Conflict: Unit ID '${cleanUnitId}' is already recorded for another donor '${existingUnit.donorId}'`
          );
        }

        if (await this.store.isUnitIdUsedElsewhere(cleanUnitId, requestId)) {
          throw new Error(
            `Conflict: Unit ID '${cleanUnitId}' is already recorded on another blood request`
          );
        }

        const expectedUpdatedAt = request.updatedAt;
        const prevMs = Date.parse(expectedUpdatedAt) || 0;
        const nextTimestamp = new Date(Math.max(Date.now(), prevMs + 1)).toISOString();
        const collectedAt =
          typeof options.collectedAt === "string" && !Number.isNaN(Date.parse(options.collectedAt))
            ? new Date(options.collectedAt).toISOString()
            : nextTimestamp;

        const clinicalEvent: HospitalClinicalEvent = {
          clinicalEventId: `CLN-${Date.now()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
          type: "DONATION",
          requestId: request.requestId,
          donorId,
          unitId: cleanUnitId,
          collectedUnits: collectedUnitsCount,
          collectedAt,
          recordedBy: actor.userId,
          recordedByRole: actor.role === "blood_centre" ? "blood_centre" : "coordinator",
          organizationId: request.organizationId || request.orgId,
          orgId: request.orgId || request.organizationId,
          siteId: request.siteId,
          verifiedAt: nextTimestamp,
        };

        const unitRecord: CollectedUnitRecord = {
          unitId: cleanUnitId,
          donorId,
          collectedUnits: collectedUnitsCount,
          collectedAt,
          recordedBy: actor.userId,
          recordedByRole: actor.role === "blood_centre" ? "blood_centre" : "coordinator",
          clinicalEventId: clinicalEvent.clinicalEventId,
        };

        const auditEvent: AuditEvent = {
          eventId: `EVT-${Date.now()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
          timestamp: nextTimestamp,
          fromStatus: request.status,
          toStatus: request.status,
          action: "DONATION_RECORDED",
          actorRole: actor.role,
          actorId: actor.userId,
          reason: `Donation recorded for donor '${donorId}' (unit '${cleanUnitId}', ${collectedUnitsCount} unit(s))`,
          metadata: {
            requestId: request.requestId,
            donorId,
            unitId: cleanUnitId,
            collectedUnits: collectedUnitsCount,
            clinicalEventId: clinicalEvent.clinicalEventId,
          },
        };

        const nextRecord: BloodRequestRecord = {
          ...request,
          clinicalEvents: [...(request.clinicalEvents || []), clinicalEvent],
          collectedUnits: [...(request.collectedUnits || []), unitRecord],
          auditTrail: [...(request.auditTrail || []), auditEvent],
          updatedAt: nextTimestamp,
        };

        const swapped = await this.store.compareAndSwapRequest(
          requestId,
          expectedUpdatedAt,
          nextRecord
        );
        if (swapped) {
          await this.store.saveClinicalEvent(clinicalEvent);
          await this.store.updateDonorLastDonated(donorId, collectedAt);
          await this.store.saveAuditEvent(auditEvent);
          return nextRecord;
        }
      }

      throw new Error(`Concurrent modification conflict while recording donation for request '${requestId}'`);
    });
  }

  /**
   * C3 Stage 16 & 17: Records lab crossmatch compatibility outcome for a collected unit.
   * On incompatible result, quarantines the unit and triggers backup promotion/escalation.
   */
  async recordCrossmatch(
    requestId: string,
    unitId: string,
    compatible: boolean,
    actor: ActorContext,
    options: { notes?: string } = {}
  ): Promise<BloodRequestRecord> {
    if (actor.role !== "lab" && actor.role !== "coordinator") {
      throw new Error(
        `Unauthorized: Lab or coordinator authorization is required to record crossmatch (role: ${actor.role})`
      );
    }

    const cleanUnitId = typeof unitId === "string" ? unitId.trim() : "";
    if (!cleanUnitId) {
      throw new Error("Missing required unitId");
    }
    if (typeof compatible !== "boolean") {
      throw new Error("Invalid compatible flag: must be boolean");
    }

    let donorIdToPromote: string | null = null;

    const updated = await this.withRequestLock(requestId, async () => {
      const maxAttempts = 5;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const request = await this.store.getRequest(requestId);
        if (!request) {
          throw new Error(`Blood request '${requestId}' not found`);
        }

        const requestScope = resolveScope(request);
        const actorScope = resolveScope(actor);
        if (Boolean(actor.isDemo) !== Boolean((request as any).isDemo) || !isScopeAuthorized(actorScope, requestScope)) {
          throw new Error(
            `Unauthorized: Staff '${actor.userId}' is not authorized for request '${request.requestId}' organization/site scope`
          );
        }

        const allowedStates: RequestStatus[] = [
          "PARTIALLY_ACCEPTED",
          "ACCEPTED_FULFILLED",
          "ESCALATED",
        ];
        if (!allowedStates.includes(request.status)) {
          throw new Error(
            `Cannot record crossmatch for request '${requestId}' in status '${request.status}'`
          );
        }

        const unitIndex = (request.collectedUnits || []).findIndex((u) => u.unitId === cleanUnitId);
        if (unitIndex < 0) {
          throw new Error(
            `Collected unit '${cleanUnitId}' not found on request '${requestId}'. Donation must be recorded before crossmatch.`
          );
        }
        const unit = request.collectedUnits![unitIndex];

        const existingCrossmatch = (request.clinicalEvents || []).find(
          (ev) => ev.type === "CROSSMATCH" && ev.unitId === cleanUnitId
        );
        if (existingCrossmatch) {
          if (existingCrossmatch.compatible === compatible) {
            await this.store.saveClinicalEvent(existingCrossmatch);
            const existingAudit = (request.auditTrail || []).find(
              (ev) => ev.metadata?.clinicalEventId === existingCrossmatch.clinicalEventId
            );
            if (existingAudit) await this.store.saveAuditEvent(existingAudit);
            if (!compatible) donorIdToPromote = unit.donorId;
            return request;
          }
          throw new Error(
            `Conflict: Crossmatch outcome '${existingCrossmatch.compatible ? "COMPATIBLE" : "INCOMPATIBLE"}' already recorded for unit '${cleanUnitId}'`
          );
        }

        const expectedUpdatedAt = request.updatedAt;
        const prevMs = Date.parse(expectedUpdatedAt) || 0;
        const nextTimestamp = new Date(Math.max(Date.now(), prevMs + 1)).toISOString();
        const notes = typeof options.notes === "string" && options.notes.trim() ? options.notes.trim() : undefined;

        const clinicalEvent: HospitalClinicalEvent = {
          clinicalEventId: `CLN-${Date.now()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
          type: "CROSSMATCH",
          requestId: request.requestId,
          donorId: unit.donorId,
          unitId: cleanUnitId,
          compatible,
          ...(notes ? { notes } : {}),
          recordedBy: actor.userId,
          recordedByRole: actor.role === "lab" ? "lab" : "coordinator",
          organizationId: request.organizationId || request.orgId,
          orgId: request.orgId || request.organizationId,
          siteId: request.siteId,
          verifiedAt: nextTimestamp,
        };

        const nextUnits = [...(request.collectedUnits || [])];
        nextUnits[unitIndex] = {
          ...unit,
          status: compatible ? "COMPATIBLE" : "QUARANTINED",
        };

        const action = compatible ? "CROSSMATCH_COMPATIBLE" : "CROSSMATCH_INCOMPATIBLE";
        const auditEvent: AuditEvent = {
          eventId: `EVT-${Date.now()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
          timestamp: nextTimestamp,
          fromStatus: request.status,
          toStatus: request.status,
          action,
          actorRole: actor.role,
          actorId: actor.userId,
          reason:
            notes ||
            (compatible
              ? `Unit '${cleanUnitId}' crossmatch compatible for request '${requestId}'`
              : `Unit '${cleanUnitId}' crossmatch incompatible and quarantined`),
          metadata: {
            requestId: request.requestId,
            donorId: unit.donorId,
            unitId: cleanUnitId,
            compatible,
            clinicalEventId: clinicalEvent.clinicalEventId,
          },
        };

        const nextRecord: BloodRequestRecord = {
          ...request,
          collectedUnits: nextUnits,
          clinicalEvents: [...(request.clinicalEvents || []), clinicalEvent],
          auditTrail: [...(request.auditTrail || []), auditEvent],
          updatedAt: nextTimestamp,
        };

        const swapped = await this.store.compareAndSwapRequest(
          requestId,
          expectedUpdatedAt,
          nextRecord
        );
        if (swapped) {
          await this.store.saveClinicalEvent(clinicalEvent);
          await this.store.saveAuditEvent(auditEvent);
          if (!compatible) donorIdToPromote = unit.donorId;
          return nextRecord;
        }
      }

      throw new Error(`Concurrent modification conflict while recording crossmatch for request '${requestId}'`);
    });

    if (!compatible && donorIdToPromote) {
      return this.promoteBackupDonor(
        requestId,
        donorIdToPromote,
        {
          userId: actor.userId,
          role: "system",
          organizationId: actor.organizationId,
          orgId: actor.orgId,
          siteId: actor.siteId,
        },
        "SCREENING_FAILED"
      );
    }

    return updated;
  }

  /**
   * C3 Stage 18: Authorizes a crossmatch-compatible collected unit for transfusion.
   */
  async authorizeUnit(
    requestId: string,
    unitId: string,
    actor: ActorContext,
    options: { transfusionScheduledAt?: string; notes?: string } = {}
  ): Promise<BloodRequestRecord> {
    if (actor.role !== "lab" && actor.role !== "coordinator") {
      throw new Error(
        `Unauthorized: Lab or coordinator authorization is required to authorize unit (role: ${actor.role})`
      );
    }

    const cleanUnitId = typeof unitId === "string" ? unitId.trim() : "";
    if (!cleanUnitId) {
      throw new Error("Missing required unitId");
    }

    if (options.transfusionScheduledAt !== undefined) {
      if (
        typeof options.transfusionScheduledAt !== "string" ||
        Number.isNaN(Date.parse(options.transfusionScheduledAt))
      ) {
        throw new Error("Invalid transfusionScheduledAt: must be a valid ISO-8601 timestamp");
      }
    }

    return this.withRequestLock(requestId, async () => {
      const maxAttempts = 5;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const request = await this.store.getRequest(requestId);
        if (!request) {
          throw new Error(`Blood request '${requestId}' not found`);
        }

        const requestScope = resolveScope(request);
        const actorScope = resolveScope(actor);
        if (Boolean(actor.isDemo) !== Boolean((request as any).isDemo) || !isScopeAuthorized(actorScope, requestScope)) {
          throw new Error(
            `Unauthorized: Staff '${actor.userId}' is not authorized for request '${request.requestId}' organization/site scope`
          );
        }

        const allowedStates: RequestStatus[] = [
          "PARTIALLY_ACCEPTED",
          "ACCEPTED_FULFILLED",
          "ESCALATED",
        ];
        if (!allowedStates.includes(request.status)) {
          throw new Error(
            `Cannot authorize unit for request '${requestId}' in status '${request.status}'`
          );
        }

        const unitIndex = (request.collectedUnits || []).findIndex((u) => u.unitId === cleanUnitId);
        if (unitIndex < 0) {
          throw new Error(`Collected unit '${cleanUnitId}' not found on request '${requestId}'`);
        }
        const unit = request.collectedUnits![unitIndex];

        const crossmatchEvent = (request.clinicalEvents || []).find(
          (ev) => ev.type === "CROSSMATCH" && ev.unitId === cleanUnitId
        );
        if (!crossmatchEvent || crossmatchEvent.compatible !== true || unit.status === "QUARANTINED") {
          throw new Error(
            `Cannot authorize unit '${cleanUnitId}' without a COMPATIBLE crossmatch result`
          );
        }

        const existingAuthorizedIds = Array.isArray(request.authorizedUnitIds)
          ? request.authorizedUnitIds
          : request.authorizedUnitId
          ? [request.authorizedUnitId]
          : [];

        if (unit.status === "AUTHORIZED" || existingAuthorizedIds.includes(cleanUnitId)) {
          const existingEvent = (request.clinicalEvents || []).find(
            (ev) => ev.type === "UNIT_AUTHORIZED" && ev.unitId === cleanUnitId
          );
          if (existingEvent) await this.store.saveClinicalEvent(existingEvent);
          const existingAudit = (request.auditTrail || []).find(
            (ev) => ev.action === "UNIT_AUTHORIZED" && ev.metadata?.unitId === cleanUnitId
          );
          if (existingAudit) await this.store.saveAuditEvent(existingAudit);
          return request;
        }

        const expectedUpdatedAt = request.updatedAt;
        const prevMs = Date.parse(expectedUpdatedAt) || 0;
        const nextTimestamp = new Date(Math.max(Date.now(), prevMs + 1)).toISOString();
        const scheduledAt = options.transfusionScheduledAt
          ? new Date(options.transfusionScheduledAt).toISOString()
          : undefined;
        const notes = typeof options.notes === "string" && options.notes.trim() ? options.notes.trim() : undefined;

        const clinicalEvent: HospitalClinicalEvent = {
          clinicalEventId: `CLN-${Date.now()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
          type: "UNIT_AUTHORIZED",
          requestId: request.requestId,
          donorId: unit.donorId,
          unitId: cleanUnitId,
          compatible: true,
          ...(scheduledAt ? { transfusionScheduledAt: scheduledAt } : {}),
          ...(notes ? { notes } : {}),
          recordedBy: actor.userId,
          recordedByRole: actor.role === "lab" ? "lab" : "coordinator",
          organizationId: request.organizationId || request.orgId,
          orgId: request.orgId || request.organizationId,
          siteId: request.siteId,
          verifiedAt: nextTimestamp,
        };

        const nextUnits = [...(request.collectedUnits || [])];
        nextUnits[unitIndex] = {
          ...unit,
          status: "AUTHORIZED",
        };

        const auditEvent: AuditEvent = {
          eventId: `EVT-${Date.now()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
          timestamp: nextTimestamp,
          fromStatus: request.status,
          toStatus: request.status,
          action: "UNIT_AUTHORIZED",
          actorRole: actor.role,
          actorId: actor.userId,
          reason: notes || `Authorized compatible unit '${cleanUnitId}' for transfusion`,
          metadata: {
            requestId: request.requestId,
            donorId: unit.donorId,
            unitId: cleanUnitId,
            clinicalEventId: clinicalEvent.clinicalEventId,
            ...(scheduledAt ? { transfusionScheduledAt: scheduledAt } : {}),
          },
        };

        const nextRecord: BloodRequestRecord = {
          ...request,
          collectedUnits: nextUnits,
          unitAuthorized: true,
          authorizedUnitId: cleanUnitId,
          authorizedUnitIds: Array.from(new Set([...existingAuthorizedIds, cleanUnitId])),
          authorizedBy: actor.userId,
          authorizedAt: nextTimestamp,
          ...(scheduledAt ? { transfusionScheduledAt: scheduledAt } : {}),
          clinicalEvents: [...(request.clinicalEvents || []), clinicalEvent],
          auditTrail: [...(request.auditTrail || []), auditEvent],
          updatedAt: nextTimestamp,
        };

        const swapped = await this.store.compareAndSwapRequest(
          requestId,
          expectedUpdatedAt,
          nextRecord
        );
        if (swapped) {
          await this.store.saveClinicalEvent(clinicalEvent);
          await this.store.saveAuditEvent(auditEvent);
          return nextRecord;
        }
      }

      throw new Error(`Concurrent modification conflict while authorizing unit for request '${requestId}'`);
    });
  }

  /**
   * Assistive ML Ranking Helper (Non-Clinical Soft Signal)
   *
   * IMPORTANT: ML is an assistive retention/responsiveness signal ONLY.
   * Clinical compatibility (ABO, minor antigens, eligibility, 90-day interval,
   * opt-out, and distance) is enforced as a hard filter BEFORE this method runs.
   * Clinically incompatible donors are never scored or promoted.
   *
   * Formula:
   *   mlDonorStatusScore = prediction.probabilities.active * 100  (0..100)
   *   finalScore = Math.round(clinicalScore + (mlDonorStatusScore * ML_RANKING_WEIGHT))
   *   (with ML_RANKING_WEIGHT = 0.15)
   *
   * Graceful degradation: if ML is unconfigured, times out, or errors,
   * logs a warning and falls back to deterministic clinicalScore.
   */
  private async applyAssistiveMlRanking(
    entries: Array<{ candidate: DonorCandidate; donor: any }>
  ): Promise<DonorCandidate[]> {
    if (entries.length === 0) return [];

    const serviceUrl = process.env.FASTAPI_BACKEND_URL?.trim();
    const apiKey = process.env.RAKSHAI_ML_API_KEY;
    if (!serviceUrl || !apiKey) {
      return entries.map((e) => e.candidate);
    }

    return Promise.all(
      entries.map(async ({ candidate, donor }) => {
        if (!candidate.isAboCompatible || !candidate.isAntigenCompatible) {
          return candidate;
        }
        const features = buildDonorStatusFeatures(donor);
        if (!features) {
          return candidate;
        }

        try {
          const result = await predictDonorStatus(features, ML_MATCH_TIMEOUT_MS);
          if (!result.ok) {
            console.warn(
              `[CoordinationEngine] Assistive ML prediction unavailable for donor ${candidate.donorId} (${result.reason}); falling back to deterministic clinical ranking.`
            );
            return candidate;
          }

          const mlDonorStatusScore = Number((result.prediction.probabilities.active * 100).toFixed(2));

          return {
            ...candidate,
            mlDonorStatusScore,
            mlActiveProbability: result.prediction.probabilities.active,
            mlStatusLabel: result.prediction.status_label,
            mlModelVersion: result.prediction.model_version,
            mlAssistiveApplied: true,
          };
        } catch (err) {
          console.warn(
            `[CoordinationEngine] Assistive ML prediction threw for donor ${candidate.donorId}; falling back to deterministic clinical ranking.`,
            err instanceof Error ? err.message : String(err)
          );
          return candidate;
        }
      })
    );
  }

  /**
   * STAGE 5 & 6: Coordinator Review & Explicit Human Approval
   * Prevents automated outreach without human authorization.
   */
  async coordinatorReview(
    requestId: string,
    action: "APPROVE" | "REJECT",
    actor: ActorContext,
    options: { selectedDonorIds?: string[]; rejectionReason?: string; coordinatorNotes?: string } = {}
  ): Promise<BloodRequestRecord> {
    const request = await this.store.getRequest(requestId);
    if (!request) {
      throw new Error(`Blood request '${requestId}' not found`);
    }

    this.assertActorEnvironmentBoundary(request, actor);

    // Explicit Authorization Guard: ONLY coordinators can approve outreach
    if (actor.role !== "coordinator") {
      throw new Error(`Unauthorized: Human coordinator authorization is strictly required for candidate review (role: ${actor.role})`);
    }
    this.assertCoordinatorRequestScope(request, actor);

    const postReviewPromotionStates: RequestStatus[] = [
      "COORDINATOR_APPROVED",
      "OUTREACH_PENDING",
      "OUTREACH_IN_PROGRESS",
      "AWAITING_RESPONSES",
      "PARTIALLY_ACCEPTED",
      "ESCALATED",
    ];

    if (request.status !== "PENDING_COORDINATOR_REVIEW") {
      if (!postReviewPromotionStates.includes(request.status)) {
        throw new Error(`Cannot review request in state '${request.status}'. Expected 'PENDING_COORDINATOR_REVIEW'`);
      }

      if (action !== "APPROVE") {
        throw new Error(`Cannot reject request in state '${request.status}'. Only 'APPROVE' for promoted backup candidates is permitted after initial review`);
      }

      const selectedIds = options.selectedDonorIds;
      if (!Array.isArray(selectedIds) || selectedIds.length === 0) {
        throw new Error("Explicit selectedDonorIds are required when approving promoted backup candidates after initial review");
      }

      const promotedDonorIds = new Set(
        (request.auditTrail || [])
          .filter((e) => e.action === "BACKUP_PROMOTED" && typeof e.metadata?.promotedDonorId === "string")
          .map((e) => e.metadata!.promotedDonorId as string)
      );

      const newlyApproved: string[] = [];
      for (const dId of selectedIds) {
        const candidate = request.candidates.find((c) => c.donorId === dId);
        if (!candidate) {
          throw new Error(`Selected donor ID '${dId}' is not among the evaluated candidates for this request`);
        }
        if (!promotedDonorIds.has(dId)) {
          throw new Error(`Donor '${dId}' is not a promoted backup candidate; post-review approval only applies to promoted backups`);
        }
        if (candidate.terminalReason) {
          throw new Error(`Cannot approve donor '${dId}' with terminal reason '${candidate.terminalReason}'`);
        }
        if (!candidate.isAboCompatible || !candidate.isAntigenCompatible) {
          throw new Error(`Clinical Safety Violation: Donor '${dId}' is clinically incompatible with patient '${request.input.bloodGroup}'`);
        }
        if (!newlyApproved.includes(dId)) {
          candidate.selectedForOutreach = true;
          newlyApproved.push(dId);
        }
      }

      const mergedApproved = Array.from(new Set([...(request.approvedCandidateIds || []), ...newlyApproved]));
      request.approvedCandidateIds = mergedApproved;

      await this.recordAuditEvent(
        request,
        request.status,
        "PROMOTED_BACKUP_APPROVED",
        actor,
        options.coordinatorNotes || `Coordinator approved ${newlyApproved.length} promoted backup donor(s) for outreach`,
        {
          approvedCount: newlyApproved.length,
          approvedDonorIds: newlyApproved,
        }
      );

      return request;
    }

    if (action === "REJECT") {
      this.validateTransition(request.status, "COORDINATOR_REJECTED");
      await this.recordAuditEvent(
        request,
        "COORDINATOR_REJECTED",
        "COORDINATOR_REJECTED",
        actor,
        options.rejectionReason || "Coordinator requested alternative candidate selection",
        { notes: options.coordinatorNotes }
      );
      return request;
    }

    // Action is APPROVE
    const selectedIds = options.selectedDonorIds && options.selectedDonorIds.length > 0
      ? options.selectedDonorIds
      : request.candidates.map((c) => c.donorId);

    // Validate that selected donors exist among the matched candidates and are compatible
    const validCandidateIds = new Set(request.candidates.map((c) => c.donorId));
    const approvedList: string[] = [];

    for (const dId of selectedIds) {
      if (!validCandidateIds.has(dId)) {
        throw new Error(`Selected donor ID '${dId}' is not among the evaluated candidates for this request`);
      }
      const candidate = request.candidates.find((c) => c.donorId === dId)!;
      if (!candidate.isAboCompatible) {
        throw new Error(`Clinical Safety Violation: Donor '${dId}' is ABO incompatible with patient '${request.input.bloodGroup}'`);
      }
      candidate.selectedForOutreach = true;
      approvedList.push(dId);
    }

    if (approvedList.length === 0) {
      throw new Error("Coordinator must approve at least one compatible donor for outreach");
    }

    request.approvedCandidateIds = approvedList;

    this.validateTransition(request.status, "COORDINATOR_APPROVED");
    await this.recordAuditEvent(
      request,
      "COORDINATOR_APPROVED",
      "COORDINATOR_APPROVED",
      actor,
      options.coordinatorNotes || `Coordinator approved ${approvedList.length} donors for outreach`,
      { approvedCount: approvedList.length, approvedDonorIds: approvedList }
    );

    return request;
  }


  /**
   * STAGE 7: Donor Notification Dispatch
   * Requires prior coordinator approval; enforces cryptographic idempotency keys.
   */
  async dispatchOutreach(
    requestId: string,
    actor: ActorContext,
    idempotencyKey?: string
  ): Promise<BloodRequestRecord> {
    const request = await this.store.getRequest(requestId);
    if (!request) {
      throw new Error(`Blood request '${requestId}' not found`);
    }

    this.assertActorEnvironmentBoundary(request, actor);
    if (Boolean((request as any).isSynthetic) || Boolean(actor.isSynthetic)) {
      this.assertCoordinatorRequestScope(request, actor);
    }

    // 1. Idempotency protection: If this exact key was already dispatched, return existing record
    const dispatchKey = idempotencyKey || `IDEMP-OUTREACH-${requestId}`;
    const alreadyDispatchedInStore = await this.store.hasIdempotencyKey(dispatchKey);
    if (
      this.dispatcher.hasExecuted(dispatchKey) ||
      alreadyDispatchedInStore ||
      (request.outreachDispatchedAt && request.auditTrail.some((e) => e.metadata?.idempotencyKey === dispatchKey))
    ) {
      return request; // Idempotent return without duplicate notifications
    }

    const isPostOutreachFollowup =
      request.status === "AWAITING_RESPONSES" ||
      request.status === "PARTIALLY_ACCEPTED" ||
      request.status === "ESCALATED";

    // 2. Safety Gate: Initial outreach requires explicit coordinator approval!
    if (request.status !== "COORDINATOR_APPROVED" && !isPostOutreachFollowup) {
      throw new Error(
        `Safety Violation: Automated outreach is forbidden without explicit coordinator approval (current status: '${request.status}')`
      );
    }

    const notifiedDonorIds = new Set((request.notifications || []).map((n) => n.donorId));
    const approvedCandidates = request.candidates.filter(
      (c) =>
        request.approvedCandidateIds.includes(c.donorId) &&
        c.selectedForOutreach === true &&
        !c.terminalReason &&
        (!isPostOutreachFollowup || !notifiedDonorIds.has(c.donorId))
    );

    if (isPostOutreachFollowup && approvedCandidates.length === 0) {
      throw new Error(
        `Safety Violation: Automated outreach is forbidden without explicit coordinator approval for unnotified candidates (current status: '${request.status}')`
      );
    }

    if (!isPostOutreachFollowup) {
      this.validateTransition(request.status, "OUTREACH_IN_PROGRESS");
      await this.recordAuditEvent(request, "OUTREACH_IN_PROGRESS", "OUTREACH_STARTED", actor, undefined, {
        idempotencyKey: dispatchKey
      });
    }

    // Verify no approved donor has opted out or lacks consent
    const donors = await this.store.getDonors();
    const donorById = new Map<string, any>();
    for (const d of donors) {
      const dId = d.donorId || d.donor_id;
      if (dId) donorById.set(dId, d);
    }

    for (const candidate of approvedCandidates) {
      const isOptedOut = await this.store.isDonorOptedOut(candidate.donorId, candidate.rawPhone);
      if (isOptedOut) {
        throw new Error(`Safety Violation: Cannot dispatch outreach to opted-out donor '${candidate.donorId}'`);
      }
      const donorRecord = donorById.get(candidate.donorId);
      if (!donorRecord) {
        throw new Error(`Safety Violation: Cannot dispatch outreach without verified donor record for '${candidate.donorId}'`);
      }
      if (donorRecord.consentNotify !== true) {
        throw new Error(`Safety Violation: Cannot dispatch outreach to non-consenting donor '${candidate.donorId}'`);
      }
    }

    const now = new Date();
    const sentRecords = [];

    for (const candidate of approvedCandidates) {
      const notifId = `NOTIF-${Date.now()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
      const candidateIdempKey = `${dispatchKey}-${candidate.donorId}`;
      const donorRecord = donorById.get(candidate.donorId);
      const resolvedPhone = (
        candidate.rawPhone ||
        donorRecord?.phone ||
        donorRecord?.mobile ||
        donorRecord?.phoneNumber ||
        ""
      ).trim();

      if (!resolvedPhone || resolvedPhone.replace(/\D/g, "").length < 10) {
        request.notifications.push({
          notificationId: notifId,
          idempotencyKey: candidateIdempKey,
          requestId: request.requestId,
          donorId: candidate.donorId,
          channel: "SMS",
          destinationMasked: "UNAVAILABLE",
          deliveryStatus: "FAILED",
          sentAt: now.toISOString(),
          retryCount: 0,
          maxRetries: 0,
          provider: "mock",
          error: "Missing or invalid donor phone number",
        });
        continue;
      }

      const messageBody = (
        `[Raksha AI Emergency Match] Urgent blood donation request. ` +
        `Patient requires ${request.input.bloodGroup} at ${request.input.hospital}, ${request.input.city}. ` +
        `Ref ID: ${request.requestId}. Please reply YES to accept or NO to decline.`
      );

      const notifRecord = await this.dispatcher.dispatch({
        notificationId: notifId,
        idempotencyKey: candidateIdempKey,
        requestId: request.requestId,
        donorId: candidate.donorId,
        donorPhone: resolvedPhone,
        channel: "SMS",
        message: messageBody,
        metadata: {
          urgency: request.input.urgency,
          bloodGroup: request.input.bloodGroup
        }
      });

      request.notifications.push(notifRecord);
      sentRecords.push(notifRecord);
    }

    // Calculate response deadline based on urgency:
    // CRITICAL: 30 mins | URGENT: 2 hours | ROUTINE: 24 hours
    const urgency = request.input.urgency || "ROUTINE";
    const deadlineMinutes = urgency === "CRITICAL" ? 30 : urgency === "URGENT" ? 120 : 1440;
    const deadline = request.responseDeadline || new Date(now.getTime() + deadlineMinutes * 60 * 1000).toISOString();

    request.outreachDispatchedAt = request.outreachDispatchedAt || now.toISOString();
    request.responseDeadline = deadline;

    if (!isPostOutreachFollowup) {
      this.validateTransition(request.status, "AWAITING_RESPONSES");
    }
    await this.recordAuditEvent(
      request,
      isPostOutreachFollowup ? request.status : "AWAITING_RESPONSES",
      "OUTREACH_DISPATCHED",
      actor,
      `Dispatched notifications to ${approvedCandidates.length} approved donors`,
      {
        dispatchedCount: approvedCandidates.length,
        responseDeadline: deadline,
        idempotencyKey: dispatchKey
      }
    );

    await this.dispatcher.recordIdempotency(dispatchKey);
    await this.store.saveIdempotencyKey(dispatchKey, {
      requestId: request.requestId,
      status: "DISPATCHED",
      deliveryStatus: "DELIVERED",
      timestamp: now.getTime(),
      dispatchedCount: approvedCandidates.length
    });

    if (this.store.isUsingMongo() && sentRecords.length > 0) {
      const db = await this.store.getAuthorizationDb();
      const reqScope = resolveScope(request);
      for (const notif of sentRecords) {
        if (notif.deliveryStatus === "FAILED") continue;
        const cand = approvedCandidates.find((c) => c.donorId === notif.donorId);
        await createInAppNotificationIdempotent(db, {
          dedupKey: `DONOR_OUTREACH:${request.requestId}:${notif.donorId}`,
          userId: notif.donorId,
          recipientRole: "donor",
          organizationId: reqScope.orgId || undefined,
          orgId: reqScope.orgId || undefined,
          siteId: reqScope.siteId || undefined,
          isDemo: Boolean((request as any).isDemo),
          ...(Boolean((request as any).isSynthetic) ? { isSynthetic: true } : {}),
          type: "DONOR_OUTREACH",
          title: `Blood Donation Request (${request.input.bloodGroup}) — ${request.requestId}`,
          message: `${request.input.hospital} (${request.input.city}) needs ${request.input.bloodGroup} (${request.input.unitsRequired || 1} unit${(request.input.unitsRequired || 1) > 1 ? "s" : ""}). Urgency: ${request.input.urgency || "URGENT"}. Please respond on your dashboard.`,
          requestId: request.requestId,
          relatedEntityId: notif.notificationId,
          metadata: {
            requestId: request.requestId,
            bloodGroup: request.input.bloodGroup,
            unitsRequired: request.input.unitsRequired || 1,
            urgency: request.input.urgency || "URGENT",
            hospital: request.input.hospital,
            city: request.input.city,
            distanceKm: typeof cand?.distanceKm === "number" ? cand.distanceKm : null,
            responseDeadline: deadline,
            actionRequired: true,
            isSimulated: Boolean((request as any).isDemo),
          },
        });
      }
    }

    return request;
  }


  /**
   * STAGE 8: Donor Response Recording (Accept, Decline)
   */
  async recordDonorResponse(
    requestId: string,
    donorId: string,
    response: "ACCEPTED" | "DECLINED" | "DEFERRED" | "OPTED_OUT",
    actor: ActorContext,
    optionsOrNotes?: string | {
      notes?: string;
      channel?: "SMS" | "WHATSAPP" | "SIMULATED" | "PORTAL";
      isSimulated?: boolean;
    }
  ): Promise<BloodRequestRecord> {
    const request = await this.store.getRequest(requestId);
    if (!request) {
      throw new Error(`Blood request '${requestId}' not found`);
    }

    this.assertActorEnvironmentBoundary(request, actor);
    if (actor.role === "coordinator") {
      this.assertCoordinatorRequestScope(request, actor);
    }

    const validStates: RequestStatus[] = ["AWAITING_RESPONSES", "PARTIALLY_ACCEPTED", "ESCALATED"];
    if (!validStates.includes(request.status)) {
      throw new Error(`Cannot record donor response in status '${request.status}'`);
    }

    const candidate = request.candidates.find((c) => c.donorId === donorId);
    if (!candidate) {
      throw new Error(`Donor '${donorId}' is not associated with request '${requestId}'`);
    }

    if (candidate.responseStatus !== "PENDING") {
      request.duplicateWebhookCount = (request.duplicateWebhookCount || 0) + 1;
      await this.store.saveRequest(request);
      return request; // Response already recorded idempotently
    }

    const notes = typeof optionsOrNotes === "string" ? optionsOrNotes : optionsOrNotes?.notes;
    const channel = typeof optionsOrNotes === "object" ? optionsOrNotes.channel : undefined;
    const isSimulated = typeof optionsOrNotes === "object" ? optionsOrNotes.isSimulated : (channel === "SIMULATED");

    const now = new Date().toISOString();
    candidate.responseStatus = response;
    candidate.respondedAt = now;
    candidate.responseChannel = channel || "SMS";
    candidate.isSimulated = isSimulated !== undefined ? isSimulated : false;

    request.lastResponseAt = now;

    if (response === "ACCEPTED") {
      request.acceptedDonorsCount++;
    } else if (response === "DECLINED" || response === "OPTED_OUT") {
      request.declinedDonorsCount++;
    }
    // DEFERRED does not increment acceptedDonorsCount or declinedDonorsCount.

    let nextStatus: RequestStatus = request.status;

    if (request.acceptedDonorsCount >= request.requiredDonors) {
      nextStatus = "ACCEPTED_FULFILLED";
    } else if (request.acceptedDonorsCount > 0) {
      nextStatus = "PARTIALLY_ACCEPTED";
    }

    const action =
      response === "ACCEPTED"
        ? "DONOR_ACCEPTED"
        : response === "OPTED_OUT"
        ? "DONOR_OPTED_OUT"
        : response === "DEFERRED"
        ? "DONOR_DEFERRED"
        : "DONOR_DECLINED";

    if (nextStatus !== request.status) {
      this.validateTransition(request.status, nextStatus);
    }

    await this.recordAuditEvent(
      request,
      nextStatus,
      action,
      actor,
      notes || `Donor ${candidate.donorId} ${response.toLowerCase()} the request`,
      {
        donorId: candidate.donorId,
        donorNameMasked: candidate.donorName ? candidate.donorName[0] + "***" : "Anonymous",
        acceptedCount: request.acceptedDonorsCount,
        requiredCount: request.requiredDonors,
        channel: candidate.responseChannel,
        isSimulated: candidate.isSimulated
      }
    );

    if (this.store.isUsingMongo() && request.assignedCoordinatorId) {
      const db = await this.store.getAuthorizationDb();
      const reqScope = resolveScope(request);
      await createInAppNotificationIdempotent(db, {
        dedupKey: `DONOR_RESPONSE:${request.requestId}:${candidate.donorId}`,
        userId: request.assignedCoordinatorId,
        recipientRole: "coordinator",
        organizationId: reqScope.orgId || undefined,
        orgId: reqScope.orgId || undefined,
        siteId: reqScope.siteId || undefined,
        isDemo: Boolean((request as any).isDemo),
        ...(Boolean((request as any).isSynthetic) ? { isSynthetic: true } : {}),
        type: "DONOR_RESPONSE",
        title: `Donor ${response === "ACCEPTED" ? "Accepted" : response === "DECLINED" ? "Declined" : response} (${request.requestId})`,
        message: `Donor ${candidate.donorName} (${candidate.donorId}, ${candidate.bloodGroup}) responded ${response} to outreach for ${request.requestId}.`,
        requestId: request.requestId,
        relatedEntityId: candidate.donorId,
        metadata: {
          requestId: request.requestId,
          donorId: candidate.donorId,
          donorName: candidate.donorName,
          bloodGroup: candidate.bloodGroup,
          responseStatus: response,
          respondedAt: now,
          responseChannel: candidate.responseChannel,
        },
      });
    }

    return request;
  }


  /**
   * STAGE 9 & 10: Timeout Handling & Escalation
   */
  async checkTimeoutAndEscalate(
    requestId: string,
    actor: ActorContext,
    options: { forceEscalate?: boolean; customReason?: string } = {}
  ): Promise<BloodRequestRecord> {
    const request = await this.store.getRequest(requestId);
    if (!request) {
      throw new Error(`Blood request '${requestId}' not found`);
    }

    this.assertActorEnvironmentBoundary(request, actor);
    if (
      actor.role === "coordinator" &&
      (Boolean((request as any).isSynthetic) || Boolean(actor.isSynthetic))
    ) {
      this.assertCoordinatorRequestScope(request, actor);
    }

    const validStates: RequestStatus[] = options.forceEscalate
      ? [
          "AWAITING_RESPONSES",
          "PARTIALLY_ACCEPTED",
          "ACCEPTED_FULFILLED",
          "COORDINATOR_APPROVED",
          "OUTREACH_PENDING",
        ]
      : ["AWAITING_RESPONSES", "PARTIALLY_ACCEPTED"];
    if (!validStates.includes(request.status)) {
      return request;
    }

    const now = new Date();
    const isTimedOut =
      request.responseDeadline && new Date(request.responseDeadline).getTime() <= now.getTime();

    if (!isTimedOut && !options.forceEscalate) {
      return request; // Not timed out yet
    }

    if (request.acceptedDonorsCount >= request.requiredDonors && !options.forceEscalate) {
      return request; // Already fulfilled
    }

    // Trigger escalation
    const reason =
      options.customReason ||
      `Response deadline expired with insufficient donors (accepted: ${request.acceptedDonorsCount}/${request.requiredDonors})`;

    request.isEscalated = true;
    request.escalationReason = reason;
    request.escalatedAt = now.toISOString();

    this.validateTransition(request.status, "ESCALATED");
    await this.recordAuditEvent(request, "ESCALATED", "REQUEST_ESCALATED", actor, reason, {
      acceptedCount: request.acceptedDonorsCount,
      requiredCount: request.requiredDonors,
      deadline: request.responseDeadline
    });

    return request;
  }


  /**
   * STAGE 11: Request Completion or Cancellation
   */
  async completeRequest(
    requestId: string,
    actor: ActorContext,
    completionNotes?: string
  ): Promise<BloodRequestRecord> {
    const request = await this.store.getRequest(requestId);
    if (!request) {
      throw new Error(`Blood request '${requestId}' not found`);
    }

    this.assertActorEnvironmentBoundary(request, actor);
    if (
      actor.role === "coordinator" &&
      (Boolean((request as any).isSynthetic) || Boolean(actor.isSynthetic))
    ) {
      this.assertCoordinatorRequestScope(request, actor);
    }

    const completableStates: RequestStatus[] = ["ACCEPTED_FULFILLED", "ESCALATED"];
    if (!completableStates.includes(request.status)) {
      throw new Error(`Cannot complete request in state '${request.status}'. Must be 'ACCEPTED_FULFILLED' or 'ESCALATED'`);
    }

    const hasClinicalWorkflow =
      (Array.isArray(request.clinicalEvents) && request.clinicalEvents.length > 0) ||
      (Array.isArray(request.collectedUnits) && request.collectedUnits.length > 0) ||
      request.unitAuthorized === false;
    if (hasClinicalWorkflow && request.unitAuthorized !== true) {
      throw new Error(
        `Cannot complete request '${requestId}' before a compatible unit is authorized for transfusion`
      );
    }

    this.validateTransition(request.status, "COMPLETED");
    await this.recordAuditEvent(
      request,
      "COMPLETED",
      "REQUEST_COMPLETED",
      actor,
      completionNotes || "Blood transfusion scheduled and donor coordination completed successfully"
    );

    return request;
  }


  async cancelRequest(
    requestId: string,
    actor: ActorContext,
    reason?: string
  ): Promise<BloodRequestRecord> {
    const request = await this.store.getRequest(requestId);
    if (!request) {
      throw new Error(`Blood request '${requestId}' not found`);
    }

    this.assertActorEnvironmentBoundary(request, actor);
    if (
      actor.role === "coordinator" &&
      (Boolean((request as any).isSynthetic) || Boolean(actor.isSynthetic))
    ) {
      this.assertCoordinatorRequestScope(request, actor);
    }

    if (request.status === "COMPLETED" || request.status === "CANCELLED") {
      throw new Error(`Cannot cancel a request that is already '${request.status}'`);
    }

    this.validateTransition(request.status, "CANCELLED");
    await this.recordAuditEvent(
      request,
      "CANCELLED",
      "REQUEST_CANCELLED",
      actor,
      reason || "Request cancelled by user or coordinator"
    );

    return request;
  }

}

// Global Singleton instance
let _engineInstance: CoordinationEngine | null = null;
export function getCoordinationEngine(): CoordinationEngine {
  if (!_engineInstance) {
    _engineInstance = new CoordinationEngine();
  }
  return _engineInstance;
}

export function setCoordinationEngineForTesting(engine: CoordinationEngine | null): void {
  _engineInstance = engine;
}
