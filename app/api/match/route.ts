import { getPersistentDb } from "../../../lib/mongodb.ts";
import { rerankMatchesWithRAG } from "../../../lib/rag-matcher.ts";
import { authorizeRequest } from "../../../lib/auth.ts";
import { getCoordinationEngine, resolveAntibodyPhenotypeRule, resolveMatchCoordinates } from "../../../lib/coordination/engine.ts";
import { ABO_COMPATIBILITY_TABLE } from "../../../lib/coordination/types.ts";

function reorderWithRagIdsOnly<T extends { donor_id: string }>(
  ragOutput: unknown,
  canonicalCandidates: T[]
): T[] {
  const byId = new Map(canonicalCandidates.map((c) => [c.donor_id, c]));
  const seen = new Set<string>();
  const reordered: T[] = [];

  if (Array.isArray(ragOutput)) {
    for (const item of ragOutput) {
      const id = typeof item?.donor_id === "string" ? item.donor_id : "";
      if (!id || seen.has(id) || !byId.has(id)) continue;
      seen.add(id);
      reordered.push(byId.get(id)!);
    }
  }

  // Preserve all canonical eligible candidates if RAG omits any
  for (const candidate of canonicalCandidates) {
    if (!seen.has(candidate.donor_id)) {
      seen.add(candidate.donor_id);
      reordered.push(candidate);
    }
  }

  return reordered;
}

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
    let antibodyHistory = body?.antibody_history || body?.antibodyHistory || [];
    let antibodyHistoryStatus: "recorded" | "not_recorded" | undefined =
      body?.antibodyHistoryStatus === "not_recorded" || body?.antibodyHistoryStatus === "recorded"
        ? body.antibodyHistoryStatus
        : undefined;

    let callerScope: { orgId: string | null; siteId: string | null };

    if (auth.user.role === "patient") {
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
      if (patient.antibodyHistorySource !== "coordinator_recorded" || !Array.isArray(antibodyHistory)) {
        return Response.json(
          {
            success: false,
            error: "Patient antibody history is not recorded; automated matching is unavailable pending coordinator review",
          },
          { status: 409 }
        );
      }
      antibodyHistoryStatus = "recorded";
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
    }

    if (antibodyHistoryStatus === "not_recorded") {
      return Response.json(
        {
          success: false,
          error: "Patient antibody history is not recorded; automated matching is unavailable pending coordinator review",
        },
        { status: 409 }
      );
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

    const pCoords = resolveMatchCoordinates(patientCity, patientLat, patientLon);
    if (!pCoords) {
      return Response.json({ success: false, error: "Patient location is unavailable for matching" }, { status: 409 });
    }

    if (!Array.isArray(antibodyHistory)) {
      return Response.json({ success: false, error: "Invalid antibody history format" }, { status: 400 });
    }
    for (const rawAb of antibodyHistory) {
      if (!resolveAntibodyPhenotypeRule(rawAb)) {
        return Response.json(
          { success: false, error: "Unsupported, unknown, or malformed antibody in antibodyHistory" },
          { status: 400 }
        );
      }
    }

    // Fetch persisted donors and enforce fail-closed organization/site isolation
    const allDonors = await db.collection("donors").find({}).toArray();
    const scopedDonors = allDonors.filter((d: any) => isScopeAuthorized(callerScope, resolveScope(d)));

    // Delegate hard clinical eligibility and compatibility filtering to canonical CoordinationEngine
    const engine = getCoordinationEngine();
    const { eligibleEntries, excluded } = await engine.evaluateClinicalCandidates(scopedDonors, {
      patientBlood,
      patientCity,
      patientLatitude: pCoords.lat,
      patientLongitude: pCoords.lon,
      antibodyHistory: Array.isArray(antibodyHistory) ? antibodyHistory : [],
      antibodyHistoryStatus,
      maxDistanceKm:
        typeof body?.maxDistanceKm === "number" && Number.isFinite(body.maxDistanceKm) && body.maxDistanceKm > 0
          ? body.maxDistanceKm
          : 100,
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
          // Whitelist external ML ranking fields only; derive identity, eligibility, and clinical risk canonically.
          const seenDonorIds = new Set<string>();
          const enrichedMatches: any[] = [];

          for (const match of data.top_matches) {
            const donorId = typeof match?.donor_id === "string" ? match.donor_id : "";
            if (!donorId || seenDonorIds.has(donorId) || !eligibleById.has(donorId)) {
              continue;
            }
            seenDonorIds.add(donorId);

            const canonical = eligibleById.get(donorId)!;
            const c = canonical.candidate;
            const canonicalRiskLabel =
              c.alloimmunizationRisk === "HIGH"
                ? "High"
                : c.alloimmunizationRisk === "MODERATE"
                ? "Moderate"
                : "Low";

            const mlScore =
              typeof match?.composite_score === "number" &&
              Number.isFinite(match.composite_score) &&
              match.composite_score >= 0 &&
              match.composite_score <= 100
                ? match.composite_score
                : c.compositeScore;

            enrichedMatches.push({
              donor_id: c.donorId,
              donor_name: c.donorName,
              blood_group: c.bloodGroup,
              city: c.city,
              distance_km: c.distanceKm,
              composite_score: mlScore,
              activity_label: c.activityStatus === "ACTIVE" ? "Active" : "Inactive",
              alloimmunization_risk: canonicalRiskLabel,
            });
          }

          const rerankedMatchesRaw = await rerankMatchesWithRAG(
            { bloodGroup: patientBlood, city: patientCity, antibody_history: antibodyHistory },
            enrichedMatches
          );

          // RAG is strictly reorder-only: extract donor_id only, deduplicate, and preserve all canonical candidates
          const rerankedMatches = reorderWithRagIdsOnly(rerankedMatchesRaw, enrichedMatches);

          return Response.json({
            success: true,
            patient_blood_group: patientBlood,
            patient_city: patientCity,
            total_donors_scanned: scopedDonors.length,
            total_scanned: scopedDonors.length,
            total_matched: rerankedMatches.length,
            excluded_abo: excluded.abo_fail,
            excluded_conditions: excluded.conditions,
            excluded_inactive: excluded.inactive,
            excluded_opted_out: excluded.opted_out,
            excluded_consent: excluded.consent_blocked,
            excluded_antigen: excluded.antigen_fail,
            top_matches: rerankedMatches,
            clinical_disclaimer:
              "Automated compatibility screening is an initial triage aid. Qualified blood-bank personnel must perform serological antibody cross-matching and grant final clinical approval before transfusion release.",
          });
        }
      } catch (err) {
        console.warn("Model API match unavailable; using canonical deterministic clinical results.", err);
      }
    }

    // Build canonical deterministic response (no phone/email PII exposed)
    const results = eligibleEntries.map(({ candidate, donor: d }) => {
      const riskLabel =
        candidate.alloimmunizationRisk === "HIGH"
          ? "High"
          : candidate.alloimmunizationRisk === "MODERATE"
          ? "Moderate"
          : "Low";
      const feedbackRaw = Number(d.feedbackScore ?? d.feedback_score);
      const hasFeedback = Number.isFinite(feedbackRaw);

      return {
        donor_id: candidate.donorId,
        donor_name: candidate.donorName,
        blood_group: candidate.bloodGroup,
        city: candidate.city,
        distance_km: candidate.distanceKm,
        composite_score: candidate.compositeScore,
        activity_label: candidate.activityStatus === "ACTIVE" ? "Active" : "Inactive",
        alloimmunization_risk: riskLabel,
        breakdown: {
          "Activity status": {
            score: candidate.activityStatus === "ACTIVE" ? 100 : 0,
            weight: "30%",
            detail: `Activity recency: ${candidate.activityStatus === "ACTIVE" ? "Active" : "Inactive"}`,
          },
          "Antigen compatibility": {
            score: candidate.alloimmunizationRisk === "LOW" ? 100 : 60,
            weight: "25%",
            detail:
              candidate.alloimmunizationRisk === "MODERATE"
                ? "Caution: Kell negative confirmation recommended"
                : "No antibody conflicts",
          },
          "Donation recency": {
            score: Math.round(Math.max(0, Math.min(100, (1 - candidate.daysSinceLastDonation / 365) * 100))),
            weight: "20%",
            detail: `Last donation ${candidate.daysSinceLastDonation} days ago`,
          },
          Proximity: {
            score: Math.round(Math.max(0, 100 - candidate.distanceKm)),
            weight: "15%",
            detail: `${candidate.distanceKm} km`,
          },
          "Platform feedback": {
            score: hasFeedback ? (feedbackRaw / 5) * 100 : 0,
            weight: "10%",
            detail: hasFeedback ? `${feedbackRaw}/5 platform rating` : "Not recorded",
          },
        },
      };
    });

    results.sort((a, b) => b.composite_score - a.composite_score || a.distance_km - b.distance_km);

    const rerankedFallbackRaw = await rerankMatchesWithRAG(
      { bloodGroup: patientBlood, city: patientCity, antibody_history: antibodyHistory },
      results
    );

    const rerankedFallbackMatches = reorderWithRagIdsOnly(rerankedFallbackRaw, results);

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
      excluded_antigen: excluded.antigen_fail,
      top_matches: rerankedFallbackMatches,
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
