import { getPersistentDb } from "../../../lib/mongodb.ts";
import { rerankMatchesWithRAG } from "../../../lib/rag-matcher.ts";
import { authorizeRequest } from "../../../lib/auth.ts";
import { getCoordinationEngine, classifyAntibodyInput, resolveMatchCoordinates, resolvePatientMatchCoordinates } from "../../../lib/coordination/engine.ts";
import { ABO_COMPATIBILITY_TABLE } from "../../../lib/coordination/types.ts";

/**
 * RAG may only inspect already-eligible canonical candidate IDs to attach
 * informational explanations. It must never inject, drop, or reorder
 * canonical candidates, nor override operational proximity score or risk.
 */
function enrichCanonicalWithRagNotesOnly<T extends { donor_id: string }>(
  ragOutput: unknown,
  canonicalCandidates: T[]
): Array<T & { rag_explanation?: string }> {
  const canonicalIds = new Set(canonicalCandidates.map((c) => c.donor_id));
  const notesById = new Map<string, string>();

  if (Array.isArray(ragOutput)) {
    for (const item of ragOutput) {
      const id = typeof item?.donor_id === "string" ? item.donor_id : "";
      if (!id || !canonicalIds.has(id) || notesById.has(id)) continue;
      const note =
        typeof item?.rag_explanation === "string" && item.rag_explanation.trim()
          ? item.rag_explanation.trim()
          : typeof item?.scoreBreakdown?.explanation === "string" && item.scoreBreakdown.explanation.trim()
            ? item.scoreBreakdown.explanation.trim()
            : "";
      if (note) {
        notesById.set(id, note);
      }
    }
  }

  return canonicalCandidates.map((candidate) => {
    const ragExplanation = notesById.get(candidate.donor_id);
    return ragExplanation ? { ...candidate, rag_explanation: ragExplanation } : candidate;
  });
}

function buildCanonicalMatchEntry(
  candidate: any,
  externalMlScore?: number
) {
  const riskLabel =
    candidate.alloimmunizationRisk === "HIGH"
      ? "High"
      : candidate.alloimmunizationRisk === "MODERATE"
        ? "Moderate"
        : "Low";
  const prelimSource = candidate.preliminaryEligibilitySource || "self_reported_only";

  return {
    donor_id: candidate.donorId,
    donor_name: candidate.donorName,
    blood_group: candidate.bloodGroup,
    city: candidate.city,
    distance_km: candidate.distanceKm,
    composite_score: candidate.compositeScore,
    operational_priority_score: candidate.operationalPriorityScore ?? candidate.compositeScore,
    search_radius_km: candidate.searchRadiusKm,
    activity_label: candidate.activityStatus === "ACTIVE" ? "Active" : candidate.activityStatus === "FIRST_TIME" ? "First-Time" : "Inactive",
    alloimmunization_risk: riskLabel,
    preliminary_eligibility_source: prelimSource,
    requires_clinical_screening: true,
    ...(typeof externalMlScore === "number" ? { external_ml_score: externalMlScore } : {}),
    breakdown: {
      "Operational proximity priority": {
        score: candidate.operationalPriorityScore ?? candidate.compositeScore,
        weight: "100%",
        detail: `P = 100 * (1 - ${candidate.distanceKm}/${candidate.searchRadiusKm ?? 100}) (operational distance priority only)`,
      },
      "ABO/RhD compatibility": {
        score: candidate.isAboCompatible ? 100 : 0,
        weight: "Gate 1",
        detail: candidate.isAboCompatible ? "Verified compatible red-cell type" : "Incompatible",
      },
      "Antigen compatibility": {
        score: candidate.isAntigenCompatible ? 100 : 0,
        weight: "Gate 2A",
        detail:
          candidate.alloimmunizationRisk === "LOW"
            ? "Verified antigen profile compatible"
            : `Risk level: ${riskLabel}`,
      },
      "Preliminary eligibility": {
        score: candidate.eligibilityDecision === "PASS" ? 100 : 0,
        weight: "Gate 3",
        detail:
          prelimSource === "clinician_verified"
            ? "Clinician-verified preliminary eligibility (hospital/lab crossmatch still required before donation)"
            : "Self-reported no conditions (preliminary triage only; hospital/lab screening required before donation)",
      },
      "Donation interval": {
        score: candidate.eligibilityDecision === "PASS" ? 100 : 0,
        weight: "Gate 4",
        detail: candidate.daysSinceLastDonation !== null
          ? `Last donation ${candidate.daysSinceLastDonation} days ago`
          : "Explicit first-time donor (no previous donation)",
      },
    },
  };
}

function extractNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function resolveScope(record: any): {
  orgId: string | null;
  siteId: string | null;
  isDemo?: boolean;
  isSynthetic?: boolean;
} {
  return {
    orgId: extractNonEmptyString(record?.organizationId) || extractNonEmptyString(record?.orgId),
    siteId: extractNonEmptyString(record?.siteId),
    ...(record?.isDemo === true ? { isDemo: true } : {}),
    ...(record?.isSynthetic === true ? { isSynthetic: true } : {}),
  };
}

function isScopeAuthorized(
  caller: { orgId: string | null; siteId: string | null; isDemo?: boolean; isSynthetic?: boolean },
  record: { orgId: string | null; siteId: string | null; isDemo?: boolean; isSynthetic?: boolean }
): boolean {
  if (Boolean(caller.isDemo) !== Boolean(record.isDemo)) return false;
  if (Boolean(caller.isSynthetic) !== Boolean(record.isSynthetic)) return false;
  if (!caller.orgId && !caller.siteId) return false;
  if (!record.orgId && !record.siteId) return false;

  if (caller.orgId && caller.siteId) {
    return record.orgId === caller.orgId && record.siteId === caller.siteId;
  }

  if (caller.siteId) {
    return record.siteId === caller.siteId;
  }

  if (caller.orgId) {
    return record.orgId === caller.orgId;
  }

  return false;
}

export async function POST(req: Request) {
  const auth = await authorizeRequest(req, ["coordinator", "patient"]);
  if (auth.errorResponse) {
    return auth.errorResponse;
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return Response.json({ success: false, error: "Invalid JSON payload" }, { status: 400 });
  }

  try {
    const db = await getPersistentDb();

    let patientBloodRaw = body?.blood_group || body?.patientBlood || body?.bloodGroup;
    let patientCity = body?.city || body?.patientCity;
    let patientLat = body?.latitude || 0;
    let patientLon = body?.longitude || 0;
    let transfusionCount = body?.transfusion_count ?? null;
    let lastTransfusionDate = body?.last_transfusion_date || null;
    let diagnosis = body?.diagnosis || null;
    let rawAntibodyHistory = body?.antibody_history !== undefined ? body.antibody_history : body?.antibodyHistory;
    let antibodyHistory: unknown = rawAntibodyHistory;
    let antibodyHistoryStatus: "recorded" | "negative" | "none" | "not_recorded" | "unknown" | "unresolved" | undefined =
      body?.antibodyHistoryStatus === "not_recorded" ||
      body?.antibodyHistoryStatus === "unknown" ||
      body?.antibodyHistoryStatus === "unresolved" ||
      body?.antibodyHistoryStatus === "recorded" ||
      body?.antibodyHistoryStatus === "negative" ||
      body?.antibodyHistoryStatus === "none"
        ? body.antibodyHistoryStatus
        : undefined;
    let antibodyHistorySource: "coordinator_recorded" | "clinician_verified" | "patient_self_reported" | "not_recorded" | "unknown" | undefined =
      typeof body?.antibodyHistorySource === "string"
        ? (body.antibodyHistorySource.trim() as any)
        : undefined;

    let callerScope: { orgId: string | null; siteId: string | null; isDemo?: boolean; isSynthetic?: boolean };

    if (auth.user.role === "patient") {
      if (
        antibodyHistorySource === "coordinator_recorded" ||
        antibodyHistorySource === "clinician_verified"
      ) {
        return Response.json(
          {
            success: false,
            error: "Forbidden: caller cannot establish verified antibody provenance via request body",
          },
          { status: 403 }
        );
      }

      const patient = await db.collection("patients").findOne({ patientId: auth.user.userId });
      if (!patient) {
        return Response.json({ success: false, error: "Patient profile not found" }, { status: 404 });
      }
      patientBloodRaw = patient.bloodGroup || patient.bloodType || null;
      patientCity = patient.city || null;
      patientLat = patient.latitude || 0;
      patientLon = patient.longitude || 0;
      transfusionCount = null;
      lastTransfusionDate = null;
      diagnosis = patient.diagnosisSource === "clinician_verified" ? patient.diagnosis : null;
      antibodyHistory = patient.antibodyHistory;
      rawAntibodyHistory = patient.antibodyHistory;
      const persistedAbStatus = typeof patient.antibodyHistoryStatus === "string"
        ? patient.antibodyHistoryStatus.trim().toLowerCase()
        : "";
      if (
        persistedAbStatus === "not_recorded" ||
        persistedAbStatus === "unknown" ||
        persistedAbStatus === "unresolved" ||
        (patient.antibodyHistorySource !== "coordinator_recorded" &&
          patient.antibodyHistorySource !== "clinician_verified") ||
        !Array.isArray(antibodyHistory)
      ) {
        return Response.json(
          {
            success: false,
            error: "Patient antibody history is not recorded; automated matching is unavailable pending coordinator review",
            clinicalMatchingStatus: { status: "REVIEW", reason: "unresolved_patient_antibody_history" },
          },
          { status: 409 }
        );
      }
      antibodyHistoryStatus = "recorded";
      antibodyHistorySource = patient.antibodyHistorySource;
      callerScope = resolveScope(patient);
      if (!callerScope.orgId && !callerScope.siteId) {
        return Response.json(
          { success: false, error: "Forbidden: verifiable organization/site scope is required for matching." },
          { status: 403 }
        );
      }
    } else {
      // Fail-closed coordinator identity binding & organization/site scope verification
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

      callerScope = resolveScope(coordinatorDoc);
      if (!callerScope.orgId && !callerScope.siteId) {
        return Response.json(
          { success: false, error: "Forbidden: verifiable organization/site scope is required for matching." },
          { status: 403 }
        );
      }

      // Provenance enforcement for coordinator callers:
      // - "clinician_verified" cannot be asserted merely from body; must match a persisted clinician_verified patient record.
      // - Otherwise, derive "coordinator_recorded" strictly server-side from verified coordinatorDoc unless explicitly untrusted.
      if (antibodyHistorySource === "clinician_verified") {
        const targetPatientId = extractNonEmptyString(body?.patientId);
        const persistedPatient = targetPatientId
          ? await db.collection("patients").findOne({ patientId: targetPatientId })
          : null;
        if (
          !persistedPatient ||
          !isScopeAuthorized(callerScope, resolveScope(persistedPatient)) ||
          persistedPatient.antibodyHistorySource !== "clinician_verified" ||
          !Array.isArray(persistedPatient.antibodyHistory)
        ) {
          return Response.json(
            {
              success: false,
              error: "Forbidden: clinician_verified provenance requires a persisted authoritative patient record",
            },
            { status: 403 }
          );
        }
        antibodyHistory = persistedPatient.antibodyHistory;
        rawAntibodyHistory = persistedPatient.antibodyHistory;
        antibodyHistoryStatus = "recorded";
        antibodyHistorySource = "clinician_verified";
      } else if (
        antibodyHistorySource !== "patient_self_reported" &&
        antibodyHistorySource !== "not_recorded" &&
        antibodyHistorySource !== "unknown" &&
        (rawAntibodyHistory !== undefined || antibodyHistoryStatus !== undefined)
      ) {
        antibodyHistorySource = "coordinator_recorded";
      } else if (!antibodyHistorySource) {
        antibodyHistorySource = "not_recorded";
      }
    }

    const isExplicitNegativeStatus =
      antibodyHistoryStatus === "recorded" ||
      antibodyHistoryStatus === "negative" ||
      antibodyHistoryStatus === "none";
    const isUntrustedSource =
      antibodyHistorySource === "patient_self_reported" ||
      antibodyHistorySource === "not_recorded" ||
      antibodyHistorySource === "unknown";

    if (rawAntibodyHistory === undefined && (antibodyHistoryStatus === "negative" || antibodyHistoryStatus === "none")) {
      antibodyHistory = [];
    }

    if (
      antibodyHistoryStatus === "not_recorded" ||
      antibodyHistoryStatus === "unknown" ||
      antibodyHistoryStatus === "unresolved" ||
      isUntrustedSource ||
      (rawAntibodyHistory === undefined && antibodyHistoryStatus !== "negative" && antibodyHistoryStatus !== "none") ||
      (Array.isArray(antibodyHistory) && antibodyHistory.length === 0 && !isExplicitNegativeStatus)
    ) {
      return Response.json(
        {
          success: false,
          error: "Patient antibody history is not recorded or unresolved; automated matching is unavailable pending coordinator review",
          clinicalMatchingStatus: { status: "REVIEW", reason: "unresolved_patient_antibody_history" },
        },
        { status: 409 }
      );
    }

    if (body?.maxDistanceKm !== undefined) {
      if (typeof body.maxDistanceKm !== "number" || !Number.isFinite(body.maxDistanceKm) || body.maxDistanceKm <= 0) {
        return Response.json(
          { success: false, error: "Permitted search radius (maxDistanceKm) must be a positive finite number" },
          { status: 400 }
        );
      }
    }

    const patientBlood = typeof patientBloodRaw === "string" ? patientBloodRaw.trim().toUpperCase() : "";
    if (!patientBlood) {
      return Response.json({ success: false, error: "Missing blood group" }, { status: 400 });
    }
    if (!ABO_COMPATIBILITY_TABLE[patientBlood]) {
      return Response.json({ success: false, error: "Invalid or unsupported blood group" }, { status: 400 });
    }
    if (!patientCity || typeof patientCity !== "string" || !patientCity.trim()) {
      return Response.json({ success: false, error: "Missing city" }, { status: 400 });
    }

    const pCoords = resolvePatientMatchCoordinates(patientCity, patientLat, patientLon);
    if (!pCoords) {
      return Response.json({ success: false, error: "Patient location is unavailable for matching" }, { status: 409 });
    }

    if (!Array.isArray(antibodyHistory)) {
      return Response.json({ success: false, error: "Invalid antibody history format" }, { status: 400 });
    }
    const unsupportedAntibodies: string[] = [];
    for (const rawAb of antibodyHistory) {
      const classified = classifyAntibodyInput(rawAb);
      if (classified.kind === "MALFORMED") {
        return Response.json(
          { success: false, error: `Malformed antibody in antibodyHistory: ${classified.reason}` },
          { status: 400 }
        );
      }
      if (classified.kind === "UNSUPPORTED_VALID") {
        unsupportedAntibodies.push(classified.specificity);
      }
    }
    if (unsupportedAntibodies.length > 0) {
      return Response.json(
        {
          success: false,
          error: "Patient antibody specificity is outside automated antigen rules; authorized coordinator review is required",
          clinicalMatchingStatus: {
            status: "REVIEW",
            reason: "unresolved_patient_antibody_history",
            unsupportedAntibodies,
          },
          reviewReason: "UNRESOLVED_PATIENT_ANTIBODY_HISTORY",
          unsupportedAntibodies,
        },
        { status: 409 }
      );
    }

    // Fetch persisted donors and enforce fail-closed organization/site isolation
    const allDonors = await db.collection("donors").find({}).toArray();
    const scopedDonors = allDonors.filter((d: any) => isScopeAuthorized(callerScope, resolveScope(d)));

    // Delegate hard clinical eligibility and compatibility filtering to canonical CoordinationEngine
    const engine = getCoordinationEngine();
    const { eligibleEntries, reviewEntries, excluded } = await engine.evaluateClinicalCandidates(scopedDonors, {
      patientBlood,
      patientCity,
      patientLatitude: pCoords.lat,
      patientLongitude: pCoords.lon,
      antibodyHistory: Array.isArray(antibodyHistory) ? antibodyHistory : [],
      antibodyHistoryStatus,
      antibodyHistorySource,
      maxDistanceKm: body?.maxDistanceKm !== undefined ? body.maxDistanceKm : 100,
    });

    const eligibleById = new Map(eligibleEntries.map((entry) => [entry.candidate.donorId, entry]));

    // Build Model API payload strictly from canonically eligible donors (zero PII)
    const formattedDonors = eligibleEntries.map(({ donor: d, candidate }) => {
      const donationCount = d.donationCount ?? d.donation_count ?? d.donations_till_date;
      const feedbackScore = d.feedbackScore ?? d.feedback_score;
      const extendedAntigens = d.extendedAntigens || d.extended_antigens || [];
      const dCoords = resolveMatchCoordinates(
        d.city,
        d.latitude !== undefined ? Number(d.latitude) : d.lat !== undefined ? Number(d.lat) : undefined,
        d.longitude !== undefined ? Number(d.longitude) : d.lon !== undefined ? Number(d.lon) : undefined
      )!;
      return {
        donor_id: candidate.donorId,
        donor_name: candidate.donorName,
        blood_group: candidate.bloodGroup,
        city: candidate.city,
        latitude: dCoords.lat,
        longitude: dCoords.lon,
        cycle_of_donations: Number.isFinite(Number(donationCount)) ? parseFloat((Number(donationCount) / 2) + "") : undefined,
        donations_till_date: Number.isFinite(Number(donationCount)) ? parseFloat(donationCount) : undefined,
        total_calls: Number.isFinite(Number(d.totalCalls ?? d.total_calls)) ? Number(d.totalCalls ?? d.total_calls) : undefined,
        frequency_in_days: Number.isFinite(Number(d.frequencyInDays ?? d.frequency_in_days)) ? Number(d.frequencyInDays ?? d.frequency_in_days) : undefined,
        registration_date: d.registrationDate || d.registration_date,
        last_donation_date: d.lastDonated || d.last_donation_date || d.last_donated,
        last_contacted_date: d.lastContacted || d.last_contacted_date || d.last_contacted,
        has_conditions: false,
        feedback_score: Number.isFinite(Number(feedbackScore)) ? parseFloat(feedbackScore) : undefined,
        extended_antigens: Array.isArray(extendedAntigens) ? extendedAntigens : [],
      };
    });

    // Optional external ML Model API ranking (only if canonically eligible donors exist)
    if (formattedDonors.length > 0 && process.env.NEXT_PUBLIC_MODEL_API) {
      try {
        const matchPayload = {
          patient: {
            blood_group: patientBlood,
            rh_factor: "",
            antibody_history: Array.isArray(antibodyHistory) ? antibodyHistory : [],
            city: patientCity,
            latitude: pCoords.lat,
            longitude: pCoords.lon,
            transfusion_count: transfusionCount,
            last_transfusion_date: lastTransfusionDate,
            diagnosis,
          },
          donors: formattedDonors.map(({ donor_name, ...rest }) => rest),
        };

        const modelUrl = process.env.NEXT_PUBLIC_MODEL_API;
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 3500);

        const response = await fetch(`${modelUrl}/match`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(matchPayload),
          signal: controller.signal,
        });

        clearTimeout(timeoutId);
        const data = await response.json();

        if (data?.success === true && Array.isArray(data.top_matches)) {
          // External ML outputs are strictly informational and cannot replace canonical score, order, or eligibility.
          const externalMlScores = new Map<string, number>();

          for (const match of data.top_matches) {
            const donorId = typeof match?.donor_id === "string" ? match.donor_id : "";
            if (!donorId || externalMlScores.has(donorId) || !eligibleById.has(donorId)) {
              continue;
            }
            if (
              typeof match?.composite_score === "number" &&
              Number.isFinite(match.composite_score) &&
              match.composite_score >= 0 &&
              match.composite_score <= 100
            ) {
              externalMlScores.set(donorId, match.composite_score);
            }
          }

          const canonicalMatches = eligibleEntries.map(({ candidate }) =>
            buildCanonicalMatchEntry(candidate, externalMlScores.get(candidate.donorId))
          );

          const ragOutputRaw = await rerankMatchesWithRAG(
            { bloodGroup: patientBlood, city: patientCity, antibody_history: antibodyHistory },
            canonicalMatches
          );

          // RAG attaches informational explanations only and never changes canonical order, score, or eligibility.
          const finalMatches = enrichCanonicalWithRagNotesOnly(ragOutputRaw, canonicalMatches);

          return Response.json({
            success: true,
            patient_blood_group: patientBlood,
            patient_city: patientCity,
            total_donors_scanned: scopedDonors.length,
            total_scanned: scopedDonors.length,
            total_matched: finalMatches.length,
            excluded_abo: excluded.abo_fail,
            excluded_conditions: excluded.conditions,
            excluded_inactive: excluded.inactive,
            excluded_opted_out: excluded.opted_out,
            excluded_consent: excluded.consent_blocked,
            excluded_antigen: excluded.antigen_fail,
            excluded_incomplete: excluded.incomplete,
            excluded_review: excluded.review,
            review_candidates: reviewEntries,
            top_matches: finalMatches,
            clinical_disclaimer:
              "Automated compatibility screening is an initial triage aid. Qualified blood-bank personnel must perform serological antibody cross-matching and grant final clinical approval before transfusion release.",
          });
        }
      } catch (err) {
        console.warn("Model API match unavailable; using canonical deterministic clinical results.", err);
      }
    }

    // Build canonical deterministic response (no phone/email PII exposed)
    const results = eligibleEntries.map(({ candidate }) => buildCanonicalMatchEntry(candidate));

    const ragFallbackRaw = await rerankMatchesWithRAG(
      { bloodGroup: patientBlood, city: patientCity, antibody_history: antibodyHistory },
      results
    );

    const finalFallbackMatches = enrichCanonicalWithRagNotesOnly(ragFallbackRaw, results);

    return Response.json({
      success: true,
      patient_blood_group: patientBlood,
      patient_city: patientCity,
      total_scanned: scopedDonors.length,
      total_matched: results.length,
      excluded_abo: excluded.abo_fail,
      excluded_conditions: excluded.conditions,
      excluded_inactive: excluded.inactive,
      excluded_opted_out: excluded.opted_out,
      excluded_consent: excluded.consent_blocked,
      excluded_antigen: excluded.antigen_fail,
      excluded_incomplete: excluded.incomplete,
      excluded_review: excluded.review,
      review_candidates: reviewEntries,
      top_matches: finalFallbackMatches,
      clinical_disclaimer:
        "Automated compatibility screening is an initial triage aid. Qualified blood-bank personnel must perform serological antibody cross-matching and grant final clinical approval before transfusion release.",
      evaluated_at:
        new Date().toLocaleDateString("en-IN", {
          day: "2-digit",
          month: "short",
          year: "numeric",
        }) +
        " · " +
        new Date().toLocaleTimeString("en-IN", {
          hour: "2-digit",
          minute: "2-digit",
          hour12: true,
        }) +
        " IST",
    });
  } catch (err: any) {
    const isDbError =
      err?.name === "DatabasePersistenceUnavailableError" ||
      err?.name === "CoordinationPersistenceUnavailableError";
    console.error("Match API internal error safely handled.");
    return Response.json(
      {
        success: false,
        error: isDbError ? "Donor records are unavailable" : "Match execution failed",
      },
      { status: isDbError ? 503 : 500 }
    );
  }
}
