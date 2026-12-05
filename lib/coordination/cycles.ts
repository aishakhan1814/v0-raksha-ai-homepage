import crypto from "crypto";
import type {
  AuditEvent,
  BloodRequestInput,
  BloodRequestRecord,
  TransfusionCycleInput,
  TransfusionCycleRecord,
  TransfusionCycleStatus,
  UrgencyLevel,
} from "./types.ts";
import { ABO_COMPATIBILITY_TABLE } from "./types.ts";
import type { ActorContext } from "./engine.ts";
import { CoordinationStore, getCoordinationStore } from "./store.ts";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function extractNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function resolveScope(record: any): { orgId: string | null; siteId: string | null } {
  return {
    orgId: extractNonEmptyString(record?.organizationId) || extractNonEmptyString(record?.orgId),
    siteId: extractNonEmptyString(record?.siteId),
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

/**
 * Validates strict YYYY-MM-DD calendar dates in UTC and returns UTC midnight ms.
 */
export function parseIsoDateOnly(dateStr: string): number {
  if (typeof dateStr !== "string" || !ISO_DATE_RE.test(dateStr.trim())) {
    throw new Error(`Invalid date '${dateStr}'. Expected YYYY-MM-DD format`);
  }
  const trimmed = dateStr.trim();
  const [y, m, d] = trimmed.split("-").map(Number);
  const utcMs = Date.UTC(y, m - 1, d);
  const check = new Date(utcMs);
  if (
    check.getUTCFullYear() !== y ||
    check.getUTCMonth() !== m - 1 ||
    check.getUTCDate() !== d
  ) {
    throw new Error(`Invalid calendar date '${dateStr}'`);
  }
  return utcMs;
}

/**
 * Adds `days` to a YYYY-MM-DD UTC date string and returns YYYY-MM-DD.
 */
export function addDaysToIsoDate(dateStr: string, days: number): string {
  const baseMs = parseIsoDateOnly(dateStr);
  const next = new Date(baseMs + days * 86400000);
  return next.toISOString().slice(0, 10);
}

export function getTodayUtcIsoDate(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function buildCycleDraftRequestId(patientId: string, dueDate: string): string {
  const cleanPatientId = extractNonEmptyString(patientId);
  if (!cleanPatientId) {
    throw new Error("Missing patientId for deterministic cycle request ID");
  }
  parseIsoDateOnly(dueDate);
  return `REQ-CYCLE-${cleanPatientId}-${dueDate.trim()}`;
}

export class CycleConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CycleConflictError";
  }
}

export class CycleNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CycleNotFoundError";
  }
}

export interface CycleDraftResult {
  cycleId: string;
  patientId: string;
  dueDate: string;
  requestId: string;
  outcome: "CREATED" | "EXISTING_PRESERVED" | "SKIPPED_NOT_DUE" | "SKIPPED_PAUSED" | "SKIPPED_CLAIMED" | "FAILED";
  nextTransfusionDate?: string;
  error?: string;
}

export class TransfusionCycleService {
  private store: CoordinationStore;

  constructor(store?: CoordinationStore) {
    this.store = store || getCoordinationStore();
  }

  public getStore(): CoordinationStore {
    return this.store;
  }

  private assertCoordinatorScope(actor: ActorContext, existingCycle?: TransfusionCycleRecord): { orgId: string | null; siteId: string | null } {
    if (actor.role !== "coordinator") {
      throw new Error(`Unauthorized: Coordinator role is required for transfusion cycle management (role: ${actor.role})`);
    }
    const actorScope = resolveScope(actor);
    if (!actorScope.orgId && !actorScope.siteId) {
      throw new Error(`Unauthorized: Coordinator '${actor.userId}' must have verified organization or site scope`);
    }
    if (existingCycle) {
      const cycleScope = resolveScope(existingCycle);
      if (!isScopeAuthorized(actorScope, cycleScope)) {
        throw new Error(`Unauthorized: Coordinator '${actor.userId}' is not authorized for cycle '${existingCycle.cycleId}' scope`);
      }
    }
    return actorScope;
  }

  private validateCanonicalPatientHospital(
    patient: any,
    submittedHospitalId: unknown,
    submittedHospitalName: unknown
  ): void {
    const canonicalHospital = extractNonEmptyString(patient?.hospital);
    const canonicalHospitalId = extractNonEmptyString(patient?.hospitalId);
    const cleanHospitalId = extractNonEmptyString(submittedHospitalId);
    const cleanHospitalName = extractNonEmptyString(submittedHospitalName);

    if (cleanHospitalId) {
      if (!canonicalHospitalId) {
        throw new Error(
          `Hospital verification failed: patient '${patient?.patientId}' has no canonical hospitalId; unverified hospitalId '${cleanHospitalId}' is not permitted`
        );
      }
      if (cleanHospitalId !== canonicalHospitalId) {
        throw new Error(
          `Hospital mismatch: submitted hospitalId '${cleanHospitalId}' does not match patient canonical hospitalId '${canonicalHospitalId}'`
        );
      }
    }

    if (cleanHospitalName) {
      if (!canonicalHospital) {
        throw new Error(
          `Hospital verification failed: patient '${patient?.patientId}' has no canonical hospital name`
        );
      }
      if (cleanHospitalName !== canonicalHospital) {
        throw new Error(
          `Hospital mismatch: submitted hospitalName '${cleanHospitalName}' does not match patient canonical hospital '${canonicalHospital}'`
        );
      }
    }

    if (!cleanHospitalId && !cleanHospitalName && !canonicalHospital && !canonicalHospitalId) {
      throw new Error(`Missing hospital reference for patient '${patient?.patientId}'`);
    }
  }

  async createCycle(
    input: TransfusionCycleInput,
    actor: ActorContext,
    options: { requireCanonicalPatient?: boolean } = {}
  ): Promise<TransfusionCycleRecord> {
    const actorScope = this.assertCoordinatorScope(actor);

    const patientId = extractNonEmptyString(input?.patientId);
    if (!patientId) {
      throw new Error("Missing required field: patientId");
    }

    if (options.requireCanonicalPatient) {
      const patient = await this.store.getPatientRecord(patientId);
      if (!patient) {
        throw new Error(`Canonical patient record '${patientId}' not found`);
      }
      const patientScope = resolveScope(patient);
      if (!isScopeAuthorized(actorScope, patientScope)) {
        throw new Error(
          `Unauthorized: Patient '${patientId}' is outside coordinator '${actor.userId}' organization/site scope`
        );
      }
      const rawBlood = extractNonEmptyString(patient.bloodGroup || patient.blood_group || patient.bloodType);
      const standardBg = rawBlood ? rawBlood.toUpperCase() : "";
      if (!standardBg || !ABO_COMPATIBILITY_TABLE[standardBg]) {
        throw new Error(`Patient '${patientId}' has missing or invalid bloodGroup`);
      }
      this.validateCanonicalPatientHospital(patient, input?.hospitalId, input?.hospitalName);
    }

    const frequencyDays = Number(input?.frequencyDays);
    if (!Number.isInteger(frequencyDays) || frequencyDays < 1 || frequencyDays > 365) {
      throw new Error("Invalid frequencyDays: must be an integer between 1 and 365");
    }

    const unitsRequired = input?.unitsRequired === undefined ? 1 : Number(input.unitsRequired);
    if (!Number.isInteger(unitsRequired) || unitsRequired < 1 || unitsRequired > 10) {
      throw new Error("Invalid unitsRequired: must be an integer between 1 and 10");
    }

    const nextDateRaw = extractNonEmptyString(input?.nextTransfusionDate);
    if (!nextDateRaw) {
      throw new Error("Missing required field: nextTransfusionDate");
    }
    parseIsoDateOnly(nextDateRaw);

    if (input?.hospitalId !== undefined && input.hospitalId !== null && typeof input.hospitalId !== "string") {
      throw new Error("Invalid hospitalId");
    }
    if (input?.hospitalName !== undefined && input.hospitalName !== null && typeof input.hospitalName !== "string") {
      throw new Error("Invalid hospitalName");
    }

    let urgency: UrgencyLevel = "ROUTINE";
    if (input?.urgency !== undefined) {
      if (input.urgency !== "CRITICAL" && input.urgency !== "URGENT" && input.urgency !== "ROUTINE") {
        throw new Error(`Invalid urgency '${input.urgency}'. Must be 'ROUTINE', 'URGENT', or 'CRITICAL'`);
      }
      urgency = input.urgency;
    }

    const now = new Date().toISOString();
    const cycleId = `CYC-${patientId}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;

    const record: TransfusionCycleRecord = {
      cycleId,
      patientId,
      ...(actorScope.orgId ? { organizationId: actorScope.orgId, orgId: actorScope.orgId } : {}),
      ...(actorScope.siteId ? { siteId: actorScope.siteId } : {}),
      frequencyDays,
      unitsRequired,
      nextTransfusionDate: nextDateRaw,
      ...(extractNonEmptyString(input?.hospitalId) ? { hospitalId: extractNonEmptyString(input.hospitalId)! } : {}),
      ...(extractNonEmptyString(input?.hospitalName) ? { hospitalName: extractNonEmptyString(input.hospitalName)! } : {}),
      urgency,
      status: "ACTIVE",
      ...(extractNonEmptyString(input?.notes) ? { notes: extractNonEmptyString(input.notes)! } : {}),
      createdBy: actor.userId,
      createdAt: now,
      updatedAt: now,
    };

    try {
      return await this.store.createCycle(record);
    } catch (err: any) {
      if (typeof err?.message === "string" && (err.message.includes("already exists") || err.message.includes("conflict"))) {
        throw new CycleConflictError(err.message);
      }
      throw err;
    }
  }

  async getCycle(cycleId: string): Promise<TransfusionCycleRecord | null> {
    return this.store.getCycle(cycleId);
  }

  async getCycleForActor(cycleId: string, actor: ActorContext): Promise<TransfusionCycleRecord> {
    const cycle = await this.store.getCycle(cycleId);
    if (!cycle) {
      throw new CycleNotFoundError(`Transfusion cycle '${cycleId}' not found`);
    }

    if (actor.role === "patient") {
      if (cycle.patientId !== actor.userId) {
        throw new Error(`Unauthorized: Patient '${actor.userId}' cannot access cycle '${cycleId}'`);
      }
      return cycle;
    }

    this.assertCoordinatorScope(actor, cycle);
    return cycle;
  }

  async getCycleByPatientId(patientId: string): Promise<TransfusionCycleRecord | null> {
    return this.store.getCycleByPatientId(patientId);
  }

  async listCycles(
    filter: { status?: TransfusionCycleStatus; patientId?: string; dueOnOrBefore?: string } = {}
  ): Promise<TransfusionCycleRecord[]> {
    return this.store.listCycles(filter);
  }

  async listCyclesForActor(
    actor: ActorContext,
    options: { status?: TransfusionCycleStatus; limit?: number; offset?: number } = {}
  ): Promise<{ cycles: TransfusionCycleRecord[]; total: number }> {
    let all: TransfusionCycleRecord[];
    if (actor.role === "patient") {
      all = await this.store.listCycles({
        ...(options.status ? { status: options.status } : {}),
        patientId: actor.userId,
      });
    } else {
      const actorScope = this.assertCoordinatorScope(actor);
      const candidates = await this.store.listCycles(options.status ? { status: options.status } : {});
      all = candidates.filter((c) => isScopeAuthorized(actorScope, resolveScope(c)));
    }

    all.sort((a, b) => a.nextTransfusionDate.localeCompare(b.nextTransfusionDate) || a.cycleId.localeCompare(b.cycleId));
    const total = all.length;
    const offset = options.offset && options.offset > 0 ? Math.floor(options.offset) : 0;
    const limit = options.limit && options.limit > 0 ? Math.floor(options.limit) : total;
    const cycles = limit > 0 ? all.slice(offset, offset + limit) : [];
    return { cycles, total };
  }

  async updateCycle(
    cycleId: string,
    patch: Partial<{
      status: TransfusionCycleStatus;
      frequencyDays: number;
      unitsRequired: number;
      nextTransfusionDate: string;
      hospitalId: string;
      hospitalName: string;
      urgency: UrgencyLevel;
      notes: string;
      expectedUpdatedAt: string;
    }>,
    actor: ActorContext
  ): Promise<TransfusionCycleRecord> {
    const maxAttempts = patch.expectedUpdatedAt ? 1 : 5;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const existing = await this.store.getCycle(cycleId);
      if (!existing) {
        throw new CycleNotFoundError(`Transfusion cycle '${cycleId}' not found`);
      }
      this.assertCoordinatorScope(actor, existing);

      if (patch.expectedUpdatedAt !== undefined && existing.updatedAt !== patch.expectedUpdatedAt) {
        throw new CycleConflictError(
          `Concurrent modification conflict: cycle '${cycleId}' was modified (expected updatedAt '${patch.expectedUpdatedAt}', actual '${existing.updatedAt}')`
        );
      }

      const nextStatus = patch.status ?? existing.status;
      if (nextStatus !== "ACTIVE" && nextStatus !== "PAUSED") {
        throw new Error(`Invalid cycle status '${nextStatus}'. Must be 'ACTIVE' or 'PAUSED'`);
      }

      const nextFreq = patch.frequencyDays !== undefined ? Number(patch.frequencyDays) : existing.frequencyDays;
      if (!Number.isInteger(nextFreq) || nextFreq < 1 || nextFreq > 365) {
        throw new Error("Invalid frequencyDays: must be an integer between 1 and 365");
      }

      const nextUnits = patch.unitsRequired !== undefined ? Number(patch.unitsRequired) : existing.unitsRequired;
      if (!Number.isInteger(nextUnits) || nextUnits < 1 || nextUnits > 10) {
        throw new Error("Invalid unitsRequired: must be an integer between 1 and 10");
      }

      const nextDate =
        patch.nextTransfusionDate !== undefined
          ? patch.nextTransfusionDate.trim()
          : existing.nextTransfusionDate;
      parseIsoDateOnly(nextDate);

      if (patch.hospitalId !== undefined || patch.hospitalName !== undefined) {
        if (patch.hospitalId !== undefined && patch.hospitalId !== null && typeof patch.hospitalId !== "string") {
          throw new Error("Invalid hospitalId");
        }
        if (patch.hospitalName !== undefined && patch.hospitalName !== null && typeof patch.hospitalName !== "string") {
          throw new Error("Invalid hospitalName");
        }
        const patient = await this.store.getPatientRecord(existing.patientId);
        if (!patient) {
          throw new Error(`Canonical patient record '${existing.patientId}' not found`);
        }
        this.validateCanonicalPatientHospital(
          patient,
          patch.hospitalId !== undefined ? patch.hospitalId : existing.hospitalId,
          patch.hospitalName !== undefined ? patch.hospitalName : existing.hospitalName
        );
      }

      if (
        patch.nextTransfusionDate !== undefined &&
        existing.lastDraftedDueDate &&
        nextDate === existing.lastDraftedDueDate
      ) {
        throw new CycleConflictError(
          `Schedule conflict: a draft request '${existing.lastDraftRequestId || "existing"}' was already generated for due date '${nextDate}'`
        );
      }

      const nextUrgency: UrgencyLevel =
        patch.urgency !== undefined
          ? patch.urgency === "CRITICAL" || patch.urgency === "URGENT" || patch.urgency === "ROUTINE"
            ? patch.urgency
            : (() => {
                throw new Error(`Invalid urgency '${patch.urgency}'`);
              })()
          : existing.urgency;

      const prevMs = Date.parse(existing.updatedAt) || 0;
      const nextUpdatedAt = new Date(Math.max(Date.now(), prevMs + 1)).toISOString();

      const nextRecord: TransfusionCycleRecord = {
        ...existing,
        status: nextStatus,
        frequencyDays: nextFreq,
        unitsRequired: nextUnits,
        nextTransfusionDate: nextDate,
        hospitalId: patch.hospitalId !== undefined ? patch.hospitalId.trim() || undefined : existing.hospitalId,
        hospitalName: patch.hospitalName !== undefined ? patch.hospitalName.trim() || undefined : existing.hospitalName,
        urgency: nextUrgency,
        notes: patch.notes !== undefined ? patch.notes.trim() || undefined : existing.notes,
        updatedBy: actor.userId,
        updatedAt: nextUpdatedAt,
      };

      const swapped = await this.store.compareAndSwapCycle(cycleId, existing.updatedAt, nextRecord);
      if (swapped) {
        return nextRecord;
      }
    }

    throw new CycleConflictError(`Concurrent modification conflict while updating transfusion cycle '${cycleId}'`);
  }

  /**
   * Processes a single due cycle idempotently and safely under concurrency.
   * Never dispatches outreach and never overwrites an existing blood request.
   */
  async draftCycleById(
    cycleId: string,
    options: {
      asOfDate?: string;
      windowDays?: number;
      actor?: ActorContext;
      strictHospitalVerification?: boolean;
    } = {}
  ): Promise<CycleDraftResult> {
    const asOfDate = options.asOfDate || getTodayUtcIsoDate();
    parseIsoDateOnly(asOfDate);

    const windowDays = options.windowDays === undefined ? 7 : Number(options.windowDays);
    if (!Number.isInteger(windowDays) || windowDays < 0 || windowDays > 30) {
      throw new Error("Invalid windowDays: must be an integer between 0 and 30");
    }
    const cutoffDate = addDaysToIsoDate(asOfDate, windowDays);

    const cycle = await this.store.getCycle(cycleId);
    if (!cycle) {
      throw new Error(`Transfusion cycle '${cycleId}' not found`);
    }

    const dueDate = cycle.nextTransfusionDate;
    parseIsoDateOnly(dueDate);
    const requestId = buildCycleDraftRequestId(cycle.patientId, dueDate);

    if (cycle.status !== "ACTIVE") {
      return {
        cycleId: cycle.cycleId,
        patientId: cycle.patientId,
        dueDate,
        requestId,
        outcome: "SKIPPED_PAUSED",
      };
    }

    if (dueDate > cutoffDate) {
      return {
        cycleId: cycle.cycleId,
        patientId: cycle.patientId,
        dueDate,
        requestId,
        outcome: "SKIPPED_NOT_DUE",
      };
    }

    if (cycle.lastDraftedDueDate === dueDate) {
      return {
        cycleId: cycle.cycleId,
        patientId: cycle.patientId,
        dueDate,
        requestId,
        outcome: "SKIPPED_CLAIMED",
      };
    }

    const claimKey = `CYCLE-DRAFT:${cycle.cycleId}:${dueDate}`;
    const ownerId = `cycle-worker-${crypto.randomUUID()}`;
    const claim = await this.store.claimIdempotencyKey(claimKey, ownerId, 30000, {
      cycleId: cycle.cycleId,
      patientId: cycle.patientId,
      dueDate,
      requestId,
    });

    if (claim.status === "AMBIGUOUS") {
      const reclaimed = await this.store.reclaimAmbiguousIdempotencyKey(claimKey, ownerId, 30000);
      if (!reclaimed) {
        return {
          cycleId: cycle.cycleId,
          patientId: cycle.patientId,
          dueDate,
          requestId,
          outcome: "SKIPPED_CLAIMED",
        };
      }

      try {
        const existingReq = await this.store.getRequest(requestId);
        const cycleScope = resolveScope(cycle);
        const reqScope = existingReq ? resolveScope(existingReq) : { orgId: null, siteId: null };
        const createdMeta = existingReq?.auditTrail?.find(
          (e) => e.action === "REQUEST_CREATED"
        )?.metadata;
        const createdMetaCycleId = createdMeta?.cycleId;
        const createdMetaHospitalId = createdMeta?.hospitalId;

        const scopeMatchesExactly =
          !!(cycleScope.orgId || cycleScope.siteId) &&
          (cycleScope.orgId ?? null) === (reqScope.orgId ?? null) &&
          (cycleScope.siteId ?? null) === (reqScope.siteId ?? null);

        const hospitalMatches =
          (!cycle.hospitalId ||
            (typeof createdMetaHospitalId === "string" && createdMetaHospitalId === cycle.hospitalId)) &&
          (!cycle.hospitalName || existingReq?.input?.hospital === cycle.hospitalName);

        const isValidExistingDraft =
          !!existingReq &&
          typeof createdMetaCycleId === "string" &&
          createdMetaCycleId === cycle.cycleId &&
          existingReq.input?.patientId === cycle.patientId &&
          existingReq.input?.targetTransfusionDate === dueDate &&
          scopeMatchesExactly &&
          hospitalMatches;

        if (!isValidExistingDraft) {
          await this.store
            .completeIdempotencyClaim(claimKey, ownerId, "AMBIGUOUS", {
              cycleId: cycle.cycleId,
              dueDate,
              requestId,
              reason: existingReq
                ? "Existing request failed cycle ownership/scope verification"
                : "No valid draft request found during ambiguous recovery",
            })
            .catch(() => {});
          return {
            cycleId: cycle.cycleId,
            patientId: cycle.patientId,
            dueDate,
            requestId,
            outcome: "SKIPPED_CLAIMED",
          };
        }

        const nowIso = new Date().toISOString();
        const nextDueDate = addDaysToIsoDate(dueDate, cycle.frequencyDays);
        for (let attempt = 0; attempt < 5; attempt++) {
          const latestCycle = await this.store.getCycle(cycle.cycleId);
          if (!latestCycle) {
            throw new Error(`Transfusion cycle '${cycle.cycleId}' disappeared during ambiguous recovery`);
          }
          if (latestCycle.lastDraftedDueDate === dueDate) {
            break;
          }
          const prevMs = Date.parse(latestCycle.updatedAt) || 0;
          const nextUpdatedAt = new Date(Math.max(Date.now(), prevMs + 1)).toISOString();
          const advancedCycle: TransfusionCycleRecord = {
            ...latestCycle,
            nextTransfusionDate: nextDueDate,
            lastDraftedDueDate: dueDate,
            lastDraftRequestId: requestId,
            lastDraftedAt: nowIso,
            updatedAt: nextUpdatedAt,
          };
          const swapped = await this.store.compareAndSwapCycle(
            cycle.cycleId,
            latestCycle.updatedAt,
            advancedCycle
          );
          if (swapped) {
            break;
          }
        }

        const recoveryResult: CycleDraftResult = {
          cycleId: cycle.cycleId,
          patientId: cycle.patientId,
          dueDate,
          requestId,
          outcome: "EXISTING_PRESERVED",
          nextTransfusionDate: nextDueDate,
        };
        await this.store.completeIdempotencyClaim(claimKey, ownerId, "COMPLETED", recoveryResult);
        return recoveryResult;
      } catch (err: any) {
        await this.store
          .completeIdempotencyClaim(claimKey, ownerId, "AMBIGUOUS", {
            cycleId: cycle.cycleId,
            dueDate,
            requestId,
            error: err?.message || "Failed during ambiguous recovery",
          })
          .catch(() => {});
        throw err;
      }
    }

    if (claim.status !== "CLAIMED") {
      return {
        cycleId: cycle.cycleId,
        patientId: cycle.patientId,
        dueDate,
        requestId,
        outcome: "SKIPPED_CLAIMED",
      };
    }

    try {
      // Verify persisted cycle scope (never from user-controlled request body)
      const cycleScope = resolveScope(cycle);
      if (!cycleScope.orgId && !cycleScope.siteId) {
        throw new Error(`Cycle '${cycle.cycleId}' is missing verified organization/site scope`);
      }

      // Resolve canonical patient demographics & clinical fields
      const patient = await this.store.getPatientRecord(cycle.patientId);
      if (!patient) {
        throw new Error(`Canonical patient record '${cycle.patientId}' not found`);
      }

      const patientScope = resolveScope(patient);
      if (
        (patientScope.orgId || patientScope.siteId) &&
        !isScopeAuthorized(cycleScope, patientScope)
      ) {
        throw new Error(`Scope mismatch between cycle '${cycle.cycleId}' and patient '${cycle.patientId}'`);
      }

      if (options.strictHospitalVerification) {
        this.validateCanonicalPatientHospital(patient, cycle.hospitalId, cycle.hospitalName);
      } else {
        const canonicalHospital = extractNonEmptyString(patient.hospital);
        const canonicalHospitalId = extractNonEmptyString(patient.hospitalId);
        if (canonicalHospital && cycle.hospitalName && cycle.hospitalName !== canonicalHospital) {
          throw new Error(`Hospital name mismatch for cycle '${cycle.cycleId}'`);
        }
        if (canonicalHospitalId && cycle.hospitalId && cycle.hospitalId !== canonicalHospitalId) {
          throw new Error(`Hospital ID mismatch for cycle '${cycle.cycleId}'`);
        }
      }

      const rawBlood = extractNonEmptyString(patient.bloodGroup || patient.blood_group || patient.bloodType);
      const standardBg = rawBlood ? rawBlood.toUpperCase() : "";
      if (!standardBg || !ABO_COMPATIBILITY_TABLE[standardBg]) {
        throw new Error(`Patient '${cycle.patientId}' has missing or invalid bloodGroup`);
      }

      const patientName =
        extractNonEmptyString(
          `${patient.firstName || ""} ${patient.lastName || ""}`.trim() || patient.patientName || patient.name
        );
      if (!patientName) {
        throw new Error(`Patient '${cycle.patientId}' is missing patientName`);
      }

      const city = extractNonEmptyString(patient.city);
      if (!city) {
        throw new Error(`Patient '${cycle.patientId}' is missing city`);
      }

      const hospital =
        extractNonEmptyString(cycle.hospitalName) ||
        extractNonEmptyString(patient.hospital);
      if (!hospital) {
        throw new Error(`Missing hospital for cycle '${cycle.cycleId}' and patient '${cycle.patientId}'`);
      }

      const hasCoordinatorRecordedAntibodies =
        Array.isArray(patient.antibodyHistory) &&
        patient.antibodyHistorySource === "coordinator_recorded";

      const requestInput: BloodRequestInput = {
        patientId: cycle.patientId,
        patientName,
        bloodGroup: standardBg,
        city,
        ...(patient.latitude !== undefined ? { latitude: Number(patient.latitude) } : {}),
        ...(patient.longitude !== undefined ? { longitude: Number(patient.longitude) } : {}),
        unitsRequired: cycle.unitsRequired,
        urgency: cycle.urgency,
        ...(patient.diagnosis ? { diagnosis: patient.diagnosis } : {}),
        hospital,
        ...(patient.hematologist ? { hematologist: patient.hematologist } : {}),
        ...(hasCoordinatorRecordedAntibodies ? { antibodyHistory: patient.antibodyHistory } : {}),
        antibodyHistoryStatus: hasCoordinatorRecordedAntibodies ? "recorded" : "not_recorded",
        targetTransfusionDate: dueDate,
      };

      const nowIso = new Date().toISOString();
      const draftActor: ActorContext = options.actor
        ? {
            ...options.actor,
            ...(cycleScope.orgId ? { organizationId: cycleScope.orgId, orgId: cycleScope.orgId } : {}),
            ...(cycleScope.siteId ? { siteId: cycleScope.siteId } : {}),
          }
        : {
            userId: "cron-transfusion-cycles",
            role: "system",
            ...(cycleScope.orgId ? { organizationId: cycleScope.orgId, orgId: cycleScope.orgId } : {}),
            ...(cycleScope.siteId ? { siteId: cycleScope.siteId } : {}),
          };

      const auditEvent: AuditEvent = {
        eventId: `EVT-REQUEST-CREATED-${requestId}`,
        timestamp: nowIso,
        fromStatus: "CREATED",
        toStatus: "CREATED",
        action: "REQUEST_CREATED",
        actorRole: draftActor.role,
        actorId: draftActor.userId,
        reason: `Automated recurring cycle draft for due date ${dueDate} (cycle ${cycle.cycleId})`,
        metadata: {
          requestId,
          cycleId: cycle.cycleId,
          ...(cycle.hospitalId ? { hospitalId: cycle.hospitalId } : {}),
          dueDate,
          urgency: cycle.urgency,
          unitsRequired: cycle.unitsRequired,
        },
      };

      const draftRecord: BloodRequestRecord = {
        requestId,
        status: "CREATED",
        ...(cycleScope.orgId ? { organizationId: cycleScope.orgId, orgId: cycleScope.orgId } : {}),
        ...(cycleScope.siteId ? { siteId: cycleScope.siteId } : {}),
        input: requestInput,
        candidates: [],
        backupCandidates: [],
        approvedCandidateIds: [],
        requiredDonors: cycle.unitsRequired,
        acceptedDonorsCount: 0,
        declinedDonorsCount: 0,
        isEscalated: false,
        auditTrail: [auditEvent],
        notifications: [],
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      // Insert only if absent: existing requests are never overwritten
      const { created } = await this.store.insertRequestIfAbsent(draftRecord);
      if (created) {
        await this.store.saveAuditEvent(auditEvent);
      }

      // Advance nextTransfusionDate by frequencyDays from the previous due date via CAS
      const nextDueDate = addDaysToIsoDate(dueDate, cycle.frequencyDays);
      for (let attempt = 0; attempt < 5; attempt++) {
        const latestCycle = await this.store.getCycle(cycle.cycleId);
        if (!latestCycle) {
          throw new Error(`Transfusion cycle '${cycle.cycleId}' disappeared during draft advancement`);
        }
        if (latestCycle.lastDraftedDueDate === dueDate) {
          break;
        }
        const prevMs = Date.parse(latestCycle.updatedAt) || 0;
        const nextUpdatedAt = new Date(Math.max(Date.now(), prevMs + 1)).toISOString();
        const advancedCycle: TransfusionCycleRecord = {
          ...latestCycle,
          nextTransfusionDate: nextDueDate,
          lastDraftedDueDate: dueDate,
          lastDraftRequestId: requestId,
          lastDraftedAt: nowIso,
          updatedAt: nextUpdatedAt,
        };
        const swapped = await this.store.compareAndSwapCycle(
          cycle.cycleId,
          latestCycle.updatedAt,
          advancedCycle
        );
        if (swapped) {
          break;
        }
      }

      const result: CycleDraftResult = {
        cycleId: cycle.cycleId,
        patientId: cycle.patientId,
        dueDate,
        requestId,
        outcome: created ? "CREATED" : "EXISTING_PRESERVED",
        nextTransfusionDate: nextDueDate,
      };

      await this.store.completeIdempotencyClaim(claimKey, ownerId, "COMPLETED", result);
      return result;
    } catch (err: any) {
      const errorMessage = err?.message || "Failed to draft recurring cycle request";
      await this.store
        .completeIdempotencyClaim(claimKey, ownerId, "FAILED_RETRYABLE", {
          cycleId: cycle.cycleId,
          dueDate,
          requestId,
          error: errorMessage,
        })
        .catch(() => {});
      throw err;
    }
  }

  /**
   * Scans all active cycles due within `windowDays` (default 7) and drafts each idempotently.
   * When `actor` is a coordinator, restricts processing to cycles within that coordinator's scope.
   */
  async draftDueCycles(
    options: {
      asOfDate?: string;
      windowDays?: number;
      actor?: ActorContext;
      strictHospitalVerification?: boolean;
    } = {}
  ): Promise<CycleDraftResult[]> {
    const asOfDate = options.asOfDate || getTodayUtcIsoDate();
    parseIsoDateOnly(asOfDate);
    const windowDays = options.windowDays === undefined ? 7 : Number(options.windowDays);
    if (!Number.isInteger(windowDays) || windowDays < 0 || windowDays > 30) {
      throw new Error("Invalid windowDays: must be an integer between 0 and 30");
    }
    const cutoffDate = addDaysToIsoDate(asOfDate, windowDays);

    let coordinatorScope: { orgId: string | null; siteId: string | null } | null = null;
    if (options.actor?.role === "coordinator") {
      coordinatorScope = this.assertCoordinatorScope(options.actor);
    }

    const dueCycles = await this.store.listCycles({
      status: "ACTIVE",
      dueOnOrBefore: cutoffDate,
    });

    const scopedCycles = coordinatorScope
      ? dueCycles.filter((c) => isScopeAuthorized(coordinatorScope!, resolveScope(c)))
      : dueCycles;

    const results: CycleDraftResult[] = [];
    for (const cycle of scopedCycles) {
      try {
        const res = await this.draftCycleById(cycle.cycleId, {
          asOfDate,
          windowDays,
          actor: options.actor,
          strictHospitalVerification: options.strictHospitalVerification,
        });
        results.push(res);
      } catch (err: any) {
        results.push({
          cycleId: cycle.cycleId,
          patientId: cycle.patientId,
          dueDate: cycle.nextTransfusionDate,
          requestId: buildCycleDraftRequestId(cycle.patientId, cycle.nextTransfusionDate),
          outcome: "FAILED",
          error: err?.message || "Failed to draft cycle",
        });
      }
    }
    return results;
  }
}

let _cycleServiceInstance: TransfusionCycleService | null = null;
export function getTransfusionCycleService(): TransfusionCycleService {
  if (!_cycleServiceInstance) {
    _cycleServiceInstance = new TransfusionCycleService();
  }
  return _cycleServiceInstance;
}

export function setTransfusionCycleServiceForTesting(service: TransfusionCycleService | null): void {
  _cycleServiceInstance = service;
}
