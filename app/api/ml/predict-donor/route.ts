import { authorizeCoordinator } from "../../../../lib/auth.ts";
import { connectToDatabase } from "../../../../lib/mongodb.ts";
import { buildDonorStatusFeatures, predictDonorStatus } from "../../../../lib/ml/donor-status.ts";

export async function POST(request: Request) {
  const auth = await authorizeCoordinator(request);
  if (auth.errorResponse) return auth.errorResponse;

  let body: any;
  try {
    body = await request.json();
  } catch {
    return Response.json({ success: false, error: "A persisted donor ID is required", code: "donor_id_required" }, { status: 400 });
  }
  const donorId = body?.donorId;
  if (typeof donorId !== "string" || !donorId.trim()) {
    return Response.json({ success: false, error: "A persisted donor ID is required", code: "donor_id_required" }, { status: 400 });
  }

  let donor: Record<string, unknown> | null;
  try {
    const { db } = await connectToDatabase();
    donor = await db.collection("donors").findOne({
      $or: [{ donorId: donorId.trim() }, { donor_id: donorId.trim() }],
    });
  } catch {
    return Response.json(
      { success: false, error: "Persisted donor features are temporarily unavailable", code: "donor_lookup_failed" },
      { status: 503 }
    );
  }

  if (!donor) {
    return Response.json({ success: false, error: "Persisted donor record was not found", code: "donor_not_found" }, { status: 404 });
  }

  const features = buildDonorStatusFeatures(donor);
  if (!features) {
    return Response.json(
      {
        success: false,
        error: "Persisted donor record lacks measured features required for retrospective assessment",
        code: "donor_features_unavailable",
      },
      { status: 422 }
    );
  }

  const result = await predictDonorStatus(features);
  if (!result.ok) {
    const failure: Record<string, { status: number; code: string; error: string }> = {
      url_unconfigured: { status: 503, code: "ml_url_unconfigured", error: "ML inference service URL is not configured on the server" },
      key_unconfigured: { status: 503, code: "ml_auth_unconfigured", error: "ML service authentication is not configured on the server" },
      url_invalid: { status: 503, code: "ml_url_invalid", error: "ML inference service URL is invalid" },
      timeout: { status: 503, code: "ml_timeout", error: "ML inference request timed out" },
      authentication_rejected: { status: 503, code: "ml_auth_rejected", error: "ML service authorization failed between backend services" },
      input_rejected: { status: 422, code: "ml_validation_error", error: "Model input validation rejected feature contract" },
      service_unavailable: { status: 503, code: "ml_service_unavailable", error: "ML inference service is temporarily unavailable" },
      upstream_error: { status: 503, code: "ml_connection_failed", error: "Failed to connect to ML inference backend" },
      invalid_response: { status: 502, code: "ml_response_invalid", error: "ML inference service returned an invalid response" },
      features_missing: { status: 422, code: "donor_features_unavailable", error: "Persisted donor features are unavailable" },
    };
    const mapped = failure[result.reason];
    return Response.json({ success: false, error: mapped.error, code: mapped.code }, { status: mapped.status });
  }

  return Response.json({
    success: true,
    donorId: donorId.trim(),
    prediction: result.prediction,
    disclaimer: "Experimental retrospective assessment classifying historical platform engagement. Not a prospective forecast and does not determine clinical eligibility or safety.",
  });
}
