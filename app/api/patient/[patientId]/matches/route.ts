import { connectToDatabase } from "../../../../../lib/mongodb.ts";
import { authorizeRequest } from "../../../../../lib/auth.ts";
import {
  extractScope,
  isCoordinatorAuthorizedForRecord,
  isCoordinatorScopeAuthorized,
  resolveCoordinatorScope,
} from "../../../../../lib/authorization/ownership.ts";
import { rerankMatchesWithRAG } from "../../../../../lib/rag-matcher.ts";
import type { Document } from "mongodb";

// Haversine formula to compute distance between coordinates in km
function haversineDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371; // Radius of the Earth in km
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
  vijayawada: { lat: 16.5062, lon: 80.648 },
  karimnagar: { lat: 18.4386, lon: 79.1288 },
  nizamabad: { lat: 18.6725, lon: 78.0941 },
};

function getCoords(city: string, lat?: number, lon?: number): { lat: number; lon: number } | null {
  if (lat && lon && lat !== 0 && lon !== 0) {
    return { lat, lon };
  }
  const key = city ? city.toLowerCase().trim() : "";
  return CITY_COORDS[key] || null;
}

const ABO_COMPAT: Record<string, string[]> = {
  "O-": ["O-", "O+", "A-", "A+", "B-", "B+", "AB-", "AB+"],
  "O+": ["O+", "A+", "B+", "AB+"],
  "A-": ["A-", "A+", "AB-", "AB+"],
  "A+": ["A+", "AB+"],
  "B-": ["B-", "B+", "AB-", "AB+"],
  "B+": ["B+", "AB+"],
  "AB-": ["AB-", "AB+"],
  "AB+": ["AB+"],
};

export async function GET(
  req: Request,
  { params }: { params: Promise<{ patientId: string }> }
) {
  const auth = await authorizeRequest(req, ["patient", "coordinator"]);
  if (auth.errorResponse) return auth.errorResponse;
  try {
    const { patientId } = await params;
    const decodedId = decodeURIComponent(patientId).trim();
    if (auth.user.role === "patient" && decodedId !== auth.user.userId) {
      return Response.json({ success: false, error: "Forbidden" }, { status: 403 });
    }
    const { db } = await connectToDatabase();

    // 1. Fetch patient profile from MongoDB
    let patient = await db.collection("patients").findOne({
      $or: [
        { requestId: decodedId },
        { patientId: decodedId }
      ]
    });

    // Fallback: If query was by requestId, but it wasn't saved on patients document
    if (!patient && decodedId.startsWith("REQ-")) {
      const requestDoc = await db.collection("blood_requests").findOne({ requestId: decodedId });
      if (requestDoc && requestDoc.patientId) {
        patient = await db.collection("patients").findOne({ patientId: requestDoc.patientId });
      }
    }

    if (!patient) {
      return Response.json({ success: false, error: "Patient not found in MongoDB" }, { status: 404 });
    }
    if (
      Boolean(auth.user.isDemo) !== Boolean(patient?.isDemo) ||
      Boolean(auth.user.isSynthetic) !== Boolean(patient?.isSynthetic)
    ) {
      return Response.json({ success: false, error: "Forbidden" }, { status: 403 });
    }
    if (auth.user.role === "patient" && patient.patientId !== auth.user.userId) {
      return Response.json({ success: false, error: "Forbidden" }, { status: 403 });
    }
    if (auth.user.role === "coordinator") {
      const coordinatorScope = await resolveCoordinatorScope(auth.user, db);
      if (
        !isCoordinatorAuthorizedForRecord(
          {
            ...coordinatorScope,
            isDemo: Boolean(auth.user.isDemo),
            isSynthetic: Boolean(auth.user.isSynthetic),
          },
          patient
        )
      ) {
        return Response.json({ success: false, error: "Forbidden" }, { status: 403 });
      }
    }

    const patientBlood = patient.bloodGroup || patient.blood_group;
    const patientCity = patient.city || patient.address?.split(",")?.pop()?.trim() || "";
    if (!patientBlood || !patientCity) {
      return Response.json({ success: false, error: "Patient blood group and city are required for matching" }, { status: 409 });
    }
    const patientLat = patient.latitude || 0;
    const patientLon = patient.longitude || 0;
    const diagnosis = patient.diagnosis || null;
    const antibodyHistory = patient.antibodyHistory;
    if (patient.antibodyHistorySource !== "coordinator_recorded" || !Array.isArray(antibodyHistory)) {
      return Response.json({ success: false, error: "Patient antibody history is not recorded; automated matching is unavailable pending coordinator review" }, { status: 409, headers: { "Cache-Control": "private, no-store, max-age=0, must-revalidate", Vary: "Cookie" } });
    }

    const pCoords = getCoords(patientCity, patientLat, patientLon);
    if (!pCoords) return Response.json({ success: false, error: "Patient location is unavailable for matching" }, { status: 409 });

    // 2. Fetch compatible-scope donors from MongoDB (never cross demo/production or org/site boundaries)
    const allDonors = await db.collection("donors").find({
      $or: [
        { bloodType: { $exists: true } },
        { blood_group: { $exists: true } },
        { bloodType: { $ne: null } },
        { blood_group: { $ne: null } }
      ]
    }).toArray();
    const patientScope = extractScope(patient);
    const donors = allDonors.filter((d: any) => {
      if (Boolean(d?.isDemo) !== Boolean(patient?.isDemo)) return false;
      if (Boolean(d?.isSynthetic) !== Boolean(patient?.isSynthetic)) return false;
      if (patientScope.orgId || patientScope.siteId) {
        const donorScope = extractScope(d);
        if (Boolean(patient?.isDemo) || Boolean(patient?.isSynthetic) || donorScope.orgId || donorScope.siteId) {
          return isCoordinatorScopeAuthorized(
            {
              ...patientScope,
              isDemo: Boolean(patient?.isDemo),
              isSynthetic: Boolean(patient?.isSynthetic),
            },
            {
              ...donorScope,
              isDemo: Boolean(d?.isDemo),
              isSynthetic: Boolean(d?.isSynthetic),
            }
          );
        }
      }
      return true;
    });

    if (!donors || donors.length === 0) return Response.json([]);

    // Format donors
    const formattedDonors = donors.flatMap((d: Document) => {
      const donorId = d.donorId || d.donor_id || "";
      const bloodGroup = d.bloodType || d.bloodGroup || d.blood_group || "";
      const city = d.city || "";
      const lat = d.latitude || d.lat || 0;
      const lon = d.longitude || d.lon || 0;
      const donationCount = d.donationCount ?? d.donation_count ?? d.donations_till_date ?? null;
      const totalCalls = d.totalCalls ?? d.total_calls ?? null;
      const frequencyInDays = d.frequencyInDays ?? d.frequency_in_days ?? null;
      const registrationDate = d.registrationDate || d.registration_date || d.createdAt || null;
      const lastDonated = d.lastDonated || d.last_donation_date || d.last_donated || null;
      const lastContacted = d.lastContacted || d.last_contacted_date || d.last_contacted || null;
      const hasConditions = d.hasConditions ?? d.has_conditions ?? null;
      const feedbackScore = d.feedbackScore ?? d.feedback_score ?? null;
      const extendedAntigens = d.extendedAntigens ?? d.extended_antigens ?? null;

      const dCoords = getCoords(city, lat, lon);
      if (!donorId || !bloodGroup || !dCoords || !lastDonated || !Number.isFinite(new Date(lastDonated).getTime()) || !["no", false].includes(hasConditions)) return [];

      return [{
        donor_id: donorId,
        donor_name: `${d.firstName || ""} ${d.lastName || ""}`.trim() || "Unknown donor",
        phone: d.phone || "",
        email: d.email || "",
        blood_group: bloodGroup,
        city: city,
        latitude: dCoords.lat,
        longitude: dCoords.lon,
        cycle_of_donations: donationCount == null ? null : parseFloat((donationCount / 2) + ""),
        donations_till_date: donationCount == null ? null : parseFloat(donationCount),
        total_calls: totalCalls == null ? null : parseFloat(totalCalls),
        frequency_in_days: frequencyInDays == null ? null : parseFloat(frequencyInDays),
        registration_date: registrationDate,
        last_donation_date: lastDonated,
        last_contacted_date: lastContacted,
        has_conditions: hasConditions,
        feedback_score: feedbackScore == null ? null : parseFloat(feedbackScore),
        extended_antigens: extendedAntigens,
      }];
    });

    // 3. Heuristic matching logic
    const results: any[] = [];
    const refDate = new Date();

    for (const donor of formattedDonors) {
      // Hard filter 1: ABO compatibility
      const compatible = ABO_COMPAT[donor.blood_group] || [];
      if (!compatible.includes(patientBlood) || !donor.last_donation_date || !["no", false].includes(donor.has_conditions)) {
        continue;
      }

      // Hard filter 2: Medical conditions
      if (donor.has_conditions) {
        continue;
      }

      const distKm = haversineDistance(pCoords.lat, pCoords.lon, donor.latitude, donor.longitude);

      // Heuristic 1: Activity Score (30%)
      const lastDonatedAt = new Date(donor.last_donation_date).getTime();
      if (!Number.isFinite(lastDonatedAt) || lastDonatedAt > refDate.getTime()) continue;
      const daysSinceLast = Math.floor((refDate.getTime() - lastDonatedAt) / (1000 * 60 * 60 * 24));
      const sActivity = daysSinceLast >= 90 ? 100.0 : 0.0;
      const activityLabel = sActivity >= 50 ? "Active" : "Inactive";

      // Filter inactive/deferred if not compatible
      if (sActivity < 50) {
        // We still keep them but mark as deferred
      }

      // Heuristic 2: Antigen Score (25%)
      let sAntigen = 100.0;
      let antigenDetail = "No antibody conflicts";
      let alloRisk = "Low";
      if (antibodyHistory.length > 0) {
        if (!Array.isArray(donor.extended_antigens)) continue;
        let riskTotal = 0.0;
        const conflicts: string[] = [];
        const riskWeights: Record<string, number> = {
          Kell: 0.3,
          "Anti-D": 0.25,
          "Anti-E": 0.2,
          "Anti-C": 0.2,
          Duffy: 0.15,
          Kidd: 0.15,
          MNS: 0.1,
          Lewis: 0.08,
        };

        for (const ab of antibodyHistory) {
          if (donor.extended_antigens.includes(ab)) {
            riskTotal += riskWeights[ab] || 0.05;
            conflicts.push(ab);
          }
        }
        sAntigen = Math.max(0, (1 - Math.min(riskTotal, 1)) * 100);
        antigenDetail = conflicts.length > 0 ? `Conflicts: ${conflicts.join(", ")}` : "No antibody conflicts";
        alloRisk = sAntigen >= 85 ? "Low" : sAntigen >= 60 ? "Moderate" : "High";
      }

      // Heuristic 3: Recency Score (20%)
      const sRecency = Math.round(Math.max(0, Math.min(100, (1 - daysSinceLast / 365) * 100)));
      const recencyDetail = daysSinceLast < 30 ? `Donated ${daysSinceLast} days ago` : `Last donation ${daysSinceLast} days ago`;

      // Heuristic 4: Proximity Score (15%)
      let sDistance = 0;
      let distanceDetail = `${distKm} km — distant`;
      if (distKm <= 5) {
        sDistance = 100;
        distanceDetail = `${distKm} km — same area`;
      } else if (distKm <= 10) {
        sDistance = 85;
        distanceDetail = `${distKm} km — nearby`;
      } else if (distKm <= 20) {
        sDistance = 65;
        distanceDetail = `${distKm} km — same city`;
      } else if (distKm <= 50) {
        sDistance = 40;
        distanceDetail = `${distKm} km — short drive`;
      } else {
        sDistance = Math.max(0, 100 - distKm * 0.8);
      }

      // Heuristic 5: Feedback Score (10%)
      const sFeedback = 0;
      const feedbackDetail = "No verified platform feedback available";

      // Composite Weighted Score
      const composite = parseFloat((sActivity * 0.3 + sAntigen * 0.25 + sRecency * 0.2 + sDistance * 0.15 + sFeedback * 0.1).toFixed(1));

      let risk = alloRisk;
      results.push({
        donor_id: donor.donor_id,
        donor_name: donor.donor_name,
        donor_phone: donor.phone,
        donor_email: donor.email,
        blood_group: donor.blood_group,
        city: donor.city,
        distance_km: distKm,
        composite_score: composite,
        activity_label: activityLabel,
        alloimmunization_risk: risk,
        donations_till_date: donor.donations_till_date,
        days_since_last: daysSinceLast,
        breakdown: {
          "Activity status": { score: sActivity, weight: "30%", detail: `Activity recency: ${activityLabel}` },
          "Antigen compatibility": { score: sAntigen, weight: "25%", detail: antigenDetail },
          "Donation recency": { score: sRecency, weight: "20%", detail: recencyDetail },
          Proximity: { score: sDistance, weight: "15%", detail: distanceDetail },
          "Platform feedback": { score: sFeedback, weight: "10%", detail: feedbackDetail },
        },
      });
    }

    results.sort((a, b) => b.composite_score - a.composite_score);

    // Run RAG reranking on the matches (Two-Stage Matching Pipeline)
    const rerankedMatches = await rerankMatchesWithRAG(
      { bloodGroup: patientBlood, city: patientCity, antibody_history: antibodyHistory },
      results
    );

    // 4. Map results to format expected by dashboard/patient/page.tsx
    const formattedMatches = rerankedMatches.map((m, idx) => {
      const nameParts = m.donor_name.split(" ");
      const initials = nameParts.map((n: string) => n[0] || "").join("").toUpperCase();
      
      return {
        id: idx + 1,
        initials: initials || "D",
        name: m.donor_name,
        blood: m.blood_group,
        reliability: null,
        donations: m.donations_till_date,
        status: "Candidate — coordinator review required",
        primary: false,
        city: m.city,
        matchScore: m.composite_score,
        alloimmunization_risk: m.alloimmunization_risk ?? null,
        scoreBreakdown: {
          bloodTypeMatchScore: m.breakdown["Antigen compatibility"]?.score || 100,
          cityMatchScore: m.breakdown["Proximity"]?.score || 100,
          recencyScore: m.breakdown["Donation recency"]?.score || 100,
          rankingLabel: m.activity_label || "Active",
          explanation: m.scoreBreakdown?.explanation || `Candidate for coordinator review. Located ${m.distance_km ?? "unknown"} km away.`
        },
        eligible: null
      };
    });

    return Response.json(formattedMatches);
  } catch (err: any) {
    console.error("API patient matches fetch failed:", err);
    return Response.json({ success: false, error: "Unable to load match candidates" }, { status: 500 });
  }
}
