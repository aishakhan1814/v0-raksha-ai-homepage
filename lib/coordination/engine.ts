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
  BloodRequestRecord,
  AuditEvent,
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

/**
 * Controlled weight for the assistive ML donor-status signal in ranking.
 * Clinical compatibility (ABO, minor antigens, eligibility, opt-out, 90-day
 * interval, and proximity) is enforced as a hard filter BEFORE ML is invoked.
 *
 * Ranking formula:
 *   mlDonorStatusScore = prediction.probabilities.active * 100  (0..100)
 *   finalScore = Math.round(clinicalScore + (mlDonorStatusScore * ML_RANKING_WEIGHT))
 *
 * When ML is unavailable, times out, or donor features are incomplete,
 * finalScore falls back to clinicalScore with zero impact on match availability.
 */
export const ML_RANKING_WEIGHT = 0.15;
const ML_MATCH_TIMEOUT_MS = 5000;

export interface ActorContext {
  userId: string;
  role: "coordinator" | "patient" | "system" | "donor";
  email?: string;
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
  antibodyHistoryStatus?: "recorded" | "not_recorded";
  maxDistanceKm?: number;
}

export interface ClinicalEvaluationResult {
  patientCoords: { lat: number; lon: number };
  eligibleEntries: Array<{ candidate: DonorCandidate; donor: any }>;
  excluded: {
    opted_out: number;
    consent_blocked: number;
    abo_fail: number;
    conditions: number;
    inactive: number;
    distance: number;
    antigen_fail: number;
    incomplete: number;
  };
}

export interface AntibodyPhenotypeRule {
  canonicalName: string;
  requiredNegative: string;
  forbiddenExact: string[];
  forbiddenLower: string[];
}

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

export function resolveMatchCoordinates(
  city?: string,
  latitude?: number,
  longitude?: number
): { lat: number; lon: number } | null {
  const normalizedCity = typeof city === "string" ? city.toLowerCase().trim() : "";
  if (CITY_COORDS[normalizedCity]) {
    return CITY_COORDS[normalizedCity];
  }
  if (
    typeof latitude === "number" &&
    typeof longitude === "number" &&
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    (latitude !== 0 || longitude !== 0)
  ) {
    return { lat: latitude, lon: longitude };
  }
  return null;
}

export class CoordinationEngine {
  private store: CoordinationStore;
  private dispatcher: NotificationDispatcher;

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

    const record: BloodRequestRecord = {
      requestId,
      status: "CREATED",
      input: {
        ...input,
        bloodGroup: standardBg,
        unitsRequired: units,
        urgency
      },
      candidates: [],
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

    const pCoords = resolveMatchCoordinates(input.patientCity, input.patientLatitude, input.patientLongitude);
    if (!pCoords) {
      throw new Error("Patient location is unavailable; matching cannot estimate a distance.");
    }

    const antibodyHistory = Array.isArray(input.antibodyHistory) ? input.antibodyHistory : [];
    const resolvedAntibodyRules: AntibodyPhenotypeRule[] = [];
    for (const rawAb of antibodyHistory) {
      const rule = resolveAntibodyPhenotypeRule(rawAb);
      if (!rule) {
        throw new Error(`Unsupported, unknown, or malformed antibody in antibodyHistory: ${String(rawAb)}`);
      }
      resolvedAntibodyRules.push(rule);
    }

    const maxDistanceKm = input.maxDistanceKm || 100;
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
    };

    const eligibleEntries: Array<{ candidate: DonorCandidate; donor: any }> = [];

    if (input.antibodyHistoryStatus === "not_recorded") {
      return { patientCoords: pCoords, eligibleEntries, excluded };
    }

    for (const d of donors) {
      const donorId = d.donorId || d.donor_id;
      if (!donorId) {
        excluded.incomplete += 1;
        continue;
      }
      const donorBlood = (d.bloodType || d.bloodGroup || d.blood_group || "").trim().toUpperCase();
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

      // 0. Hard Filter: Donor Opt-Out & Explicit Consent Status
      const donorPhone = d.phone || d.mobile || d.phoneNumber || "";
      const isOptedOut = await this.store.isDonorOptedOut(donorId, donorPhone);
      if (isOptedOut) {
        excluded.opted_out += 1;
        continue;
      }
      if (d.consentNotify !== true) {
        excluded.consent_blocked += 1;
        continue;
      }

      // 1. Hard Filter: Major ABO & RhD Compatibility
      const compatibleBloods = ABO_COMPATIBILITY_TABLE[donorBlood] || [];
      const isAboCompatible = compatibleBloods.includes(patientBlood);
      if (!isAboCompatible) {
        excluded.abo_fail += 1;
        continue;
      }

      // 2. Hard Filter: Medical Eligibility (self-reported conditions & persisted deferral)
      const conditionStatus = d.hasConditions ?? d.has_conditions;
      if (!(conditionStatus === "no" || conditionStatus === false)) {
        excluded.conditions += 1;
        continue;
      }
      const persistedEligibility = d.eligibilityStatus ?? d.eligibility_status;
      if (typeof persistedEligibility === "string" && persistedEligibility.trim().toLowerCase() === "not eligible") {
        excluded.conditions += 1;
        continue;
      }

      // 3. Proximity Distance
      const dist = haversineDistance(pCoords.lat, pCoords.lon, donorCoords.lat, donorCoords.lon);
      if (dist > maxDistanceKm) {
        excluded.distance += 1;
        continue;
      }

      // 4. Activity Interval (90-day minimum for whole blood)
      const lastDonationValue = d.lastDonated || d.last_donation_date || d.last_donated;
      if (!lastDonationValue) {
        excluded.inactive += 1;
        continue;
      }
      const lastDate = new Date(lastDonationValue);
      if (!Number.isFinite(lastDate.getTime()) || lastDate.getTime() > refDate.getTime()) {
        excluded.inactive += 1;
        continue;
      }
      const daysSinceLast = Math.floor((refDate.getTime() - lastDate.getTime()) / (1000 * 60 * 60 * 24));
      const activityStatus = daysSinceLast >= 90 ? "ACTIVE" : "INACTIVE";
      if (activityStatus === "INACTIVE") {
        excluded.inactive += 1;
        continue;
      }

      // 5. Hard Filter: Minor Antigen Matching (Alloimmunization Risk)
      // Established schema stores negative/positive antigen markers in extendedAntigens (e.g. ["K-", "C+", "E-"]).
      // Missing, null, empty, malformed, or ambiguous phenotype data fails closed when antibodies are recorded.
      let isAntigenCompatible = true;
      let alloimmunizationRisk: "LOW" | "MODERATE" | "HIGH" = "LOW";
      const extendedAntigens = d.extendedAntigens ?? d.extended_antigens;

      if (resolvedAntibodyRules.length > 0) {
        if (!Array.isArray(extendedAntigens) || extendedAntigens.length === 0) {
          excluded.antigen_fail += 1;
          continue;
        }
        const normalizedAntigens = extendedAntigens
          .map((item: unknown) => (typeof item === "string" ? item.trim() : ""))
          .filter(Boolean);
        if (normalizedAntigens.length !== extendedAntigens.length) {
          excluded.antigen_fail += 1;
          continue;
        }

        const antigenSet = new Set(normalizedAntigens);
        const antigenLowerSet = new Set(normalizedAntigens.map((a) => a.toLowerCase()));

        let hasAntigenFailure = false;
        for (const rule of resolvedAntibodyRules) {
          const hasConflict =
            rule.forbiddenExact.some((f) => antigenSet.has(f)) ||
            rule.forbiddenLower.some((f) => antigenLowerSet.has(f));

          const hasVerifiedNegative = antigenSet.has(rule.requiredNegative);

          // Reject if positive/conflicting, missing verified negative, or ambiguous (both negative and positive)
          if (hasConflict || !hasVerifiedNegative) {
            hasAntigenFailure = true;
            break;
          }
        }

        if (hasAntigenFailure) {
          isAntigenCompatible = false;
          alloimmunizationRisk = "HIGH";
          excluded.antigen_fail += 1;
          continue; // Hard clinical filter: never pass incompatible or unverified donors
        }
      }

      // 6. Deterministic Clinical Composite Score (0 - 100)
      // 40% ABO match, 30% Distance, 20% Activity Recency, 10% Antigen Safety
      const distanceScore = Math.max(0, 100 - dist);
      const antigenScore = alloimmunizationRisk === "LOW" ? 100 : alloimmunizationRisk === "MODERATE" ? 60 : 20;
      const activityScore = Math.min(100, Math.floor(daysSinceLast / 3));
      const clinicalScore = Math.round(0.4 * 100 + 0.3 * distanceScore + 0.2 * activityScore + 0.1 * antigenScore);

      const donorName = `${d.firstName || ""} ${d.lastName || ""}`.trim() || d.donor_name || "Anonymous Donor";
      const rawPhone = d.phone || d.mobile || "";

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
          compositeScore: clinicalScore,
          clinicalScore,
          mlAssistiveApplied: false,
          daysSinceLastDonation: daysSinceLast,
          activityStatus,
          selectedForOutreach: false,
          responseStatus: "PENDING",
          rawPhone
        }
      });
    }

    return { patientCoords: pCoords, eligibleEntries, excluded };
  }

  /**
   * STAGE 3 & 4: Matching Engine Invocation & Candidate Generation
   * Applies deterministic ABO compatibility, 90-day activity, antibody conflict detection, and proximity ranking.
   */
  async generateMatches(
    requestId: string,
    actor: ActorContext,
    options: { maxCandidates?: number; maxDistanceKm?: number } = {}
  ): Promise<BloodRequestRecord> {
    const request = await this.store.getRequest(requestId);
    if (!request) {
      throw new Error(`Blood request '${requestId}' not found`);
    }

    this.validateTransition(request.status, "MATCHING");
    await this.recordAuditEvent(request, "MATCHING", "MATCHING_STARTED", actor);

    const donors = await this.store.getDonors();
    const maxCandidates = options.maxCandidates || 5;
    const { eligibleEntries } = await this.evaluateClinicalCandidates(donors, {
      patientBlood: request.input.bloodGroup,
      patientCity: request.input.city,
      patientLatitude: request.input.latitude,
      patientLongitude: request.input.longitude,
      antibodyHistory: request.input.antibodyHistory || [],
      antibodyHistoryStatus: request.input.antibodyHistoryStatus,
      maxDistanceKm: options.maxDistanceKm || 100,
    });

    // 7. Assistive ML Ranking (invoked ONLY after all clinical hard filters pass).
    // Formula: finalScore = Math.round(clinicalScore + (mlDonorStatusScore * ML_RANKING_WEIGHT))
    // where mlDonorStatusScore = probabilities.active * 100 (0..100) and ML_RANKING_WEIGHT = 0.15.
    // Gracefully degrades to pure clinicalScore if ML is unconfigured, times out, or errors.
    const candidates = await this.applyAssistiveMlRanking(eligibleEntries);

    candidates.sort((a, b) =>
      ((b.isAboCompatible && b.isAntigenCompatible ? 1 : 0) - (a.isAboCompatible && a.isAntigenCompatible ? 1 : 0)) ||
      (b.compositeScore - a.compositeScore) ||
      (a.distanceKm - b.distanceKm) ||
      a.donorId.localeCompare(b.donorId)
    );
    request.candidates = candidates.slice(0, maxCandidates);
    request.clinicalMatchingStatus = request.input.antibodyHistoryStatus === "not_recorded"
      ? { status: "BLOCKED", reason: "antibody_history_not_recorded" }
      : { status: "READY" };

    this.validateTransition(request.status, "PENDING_COORDINATOR_REVIEW");
    await this.recordAuditEvent(
      request,
      "PENDING_COORDINATOR_REVIEW",
      "MATCHES_GENERATED",
      actor,
      `Generated ${request.candidates.length} compatible candidates for coordinator review`,
      { candidatesCount: request.candidates.length }
    );

    return request;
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

          const clinicalScore = candidate.clinicalScore ?? candidate.compositeScore;
          const mlDonorStatusScore = Number((result.prediction.probabilities.active * 100).toFixed(2));
          const finalScore = Math.round(clinicalScore + mlDonorStatusScore * ML_RANKING_WEIGHT);

          return {
            ...candidate,
            clinicalScore,
            mlDonorStatusScore,
            mlActiveProbability: result.prediction.probabilities.active,
            mlModelVersion: result.prediction.model_version,
            mlAssistiveApplied: true,
            compositeScore: finalScore,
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

    // Explicit Authorization Guard: ONLY coordinators can approve outreach
    if (actor.role !== "coordinator") {
      throw new Error(`Unauthorized: Human coordinator authorization is strictly required for candidate review (role: ${actor.role})`);
    }

    if (request.status !== "PENDING_COORDINATOR_REVIEW") {
      throw new Error(`Cannot review request in state '${request.status}'. Expected 'PENDING_COORDINATOR_REVIEW'`);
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

    // 2. Safety Gate: Initial outreach requires explicit coordinator approval!
    if (request.status !== "COORDINATOR_APPROVED") {
      throw new Error(
        `Safety Violation: Automated outreach is forbidden without explicit coordinator approval (current status: '${request.status}')`
      );
    }

    this.validateTransition(request.status, "OUTREACH_IN_PROGRESS");
    await this.recordAuditEvent(request, "OUTREACH_IN_PROGRESS", "OUTREACH_STARTED", actor, undefined, {
      idempotencyKey: dispatchKey
    });

    const approvedCandidates = request.candidates.filter((c) =>
      request.approvedCandidateIds.includes(c.donorId)
    );

    // Verify no approved donor has opted out
    for (const candidate of approvedCandidates) {
      const isOptedOut = await this.store.isDonorOptedOut(candidate.donorId, candidate.rawPhone);
      if (isOptedOut) {
        throw new Error(`Safety Violation: Cannot dispatch outreach to opted-out donor '${candidate.donorId}'`);
      }
    }

    const now = new Date();
    const sentRecords = [];

    for (const candidate of approvedCandidates) {
      const notifId = `NOTIF-${Date.now()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
      const candidateIdempKey = `${dispatchKey}-${candidate.donorId}`;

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
        donorPhone: candidate.rawPhone || "+919876543210",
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
    const deadline = new Date(now.getTime() + deadlineMinutes * 60 * 1000).toISOString();

    request.outreachDispatchedAt = now.toISOString();
    request.responseDeadline = deadline;

    this.validateTransition(request.status, "AWAITING_RESPONSES");
    await this.recordAuditEvent(
      request,
      "AWAITING_RESPONSES",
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

    return request;
  }

  /**
   * STAGE 8: Donor Response Recording (Accept, Decline)
   */
  async recordDonorResponse(
    requestId: string,
    donorId: string,
    response: "ACCEPTED" | "DECLINED" | "OPTED_OUT",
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
    } else {
      request.declinedDonorsCount++;
    }

    let nextStatus: RequestStatus = request.status;

    if (request.acceptedDonorsCount >= request.requiredDonors) {
      nextStatus = "ACCEPTED_FULFILLED";
    } else if (request.acceptedDonorsCount > 0) {
      nextStatus = "PARTIALLY_ACCEPTED";
    }

    const action = response === "ACCEPTED" ? "DONOR_ACCEPTED" : response === "OPTED_OUT" ? "DONOR_OPTED_OUT" : "DONOR_DECLINED";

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

    const validStates: RequestStatus[] = ["AWAITING_RESPONSES", "PARTIALLY_ACCEPTED"];
    if (!validStates.includes(request.status)) {
      return request;
    }

    const now = new Date();
    const isTimedOut =
      request.responseDeadline && new Date(request.responseDeadline).getTime() <= now.getTime();

    if (!isTimedOut && !options.forceEscalate) {
      return request; // Not timed out yet
    }

    if (request.acceptedDonorsCount >= request.requiredDonors) {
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

    const completableStates: RequestStatus[] = ["ACCEPTED_FULFILLED", "ESCALATED"];
    if (!completableStates.includes(request.status)) {
      throw new Error(`Cannot complete request in state '${request.status}'. Must be 'ACCEPTED_FULFILLED' or 'ESCALATED'`);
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
