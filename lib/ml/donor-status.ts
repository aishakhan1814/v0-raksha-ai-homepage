export interface DonorStatusFeatures {
  cycle_of_donations: number;
  frequency_in_days: number;
  registration_days: number;
  role: string;
  blood_group: string;
  gender: string;
  donor_type: string;
  eligibility_status: string;
}

export interface DonorStatusPrediction {
  is_inactive: 0 | 1;
  status_label: "Active" | "Inactive";
  probabilities: { active: number; inactive: number };
  model_version: string;
}

export type PredictionUnavailableReason =
  | "features_missing"
  | "url_unconfigured"
  | "key_unconfigured"
  | "url_invalid"
  | "timeout"
  | "authentication_rejected"
  | "input_rejected"
  | "service_unavailable"
  | "upstream_error"
  | "invalid_response";

export type PredictionResult =
  | { ok: true; prediction: DonorStatusPrediction }
  | { ok: false; reason: PredictionUnavailableReason };

const BLOOD_GROUP_NAMES: Record<string, string> = {
  "O+": "O Positive", "O-": "O Negative", "A+": "A Positive", "A-": "A Negative",
  "B+": "B Positive", "B-": "B Negative", "AB+": "AB Positive", "AB-": "AB Negative",
};

function nonNegativeNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** Build model features only from fields stored on the donor record. */
export function buildDonorStatusFeatures(
  donor: Record<string, unknown>,
  nowMs = Date.now(),
): DonorStatusFeatures | null {
  const cycle = nonNegativeNumber(donor.cycle_of_donations);
  const frequency = nonNegativeNumber(donor.frequency_in_days ?? donor.frequencyInDays);
  const registrationValue = donor.registrationDate ?? donor.registration_date ?? donor.createdAt;
  const registrationMs = registrationValue instanceof Date
    ? registrationValue.getTime()
    : typeof registrationValue === "string" || typeof registrationValue === "number"
      ? new Date(registrationValue).getTime()
      : Number.NaN;
  const registrationDays = Number.isFinite(registrationMs) && registrationMs <= nowMs
    ? Number(((nowMs - registrationMs) / 86_400_000).toFixed(1))
    : null;
  const role = nonEmptyString(donor.role);
  const bloodValue = nonEmptyString(donor.blood_group ?? donor.bloodGroup ?? donor.bloodType);
  const bloodGroup = bloodValue ? (BLOOD_GROUP_NAMES[bloodValue.toUpperCase()] ?? bloodValue) : null;
  const genderValue = nonEmptyString(donor.gender);
  const gender = genderValue?.toLowerCase() === "m" || genderValue?.toLowerCase() === "male"
    ? "Male"
    : genderValue?.toLowerCase() === "f" || genderValue?.toLowerCase() === "female"
      ? "Female"
      : null;
  const donorType = nonEmptyString(donor.donor_type ?? donor.donorType);
  const eligibility = nonEmptyString(donor.eligibility_status ?? donor.eligibilityStatus);

  if (
    cycle === null || frequency === null || registrationDays === null || !role || !bloodGroup || !gender || !donorType ||
    !eligibility || eligibility.toLowerCase() !== "eligible"
  ) return null;

  return {
    cycle_of_donations: cycle,
    frequency_in_days: frequency,
    registration_days: registrationDays,
    role,
    blood_group: bloodGroup,
    gender,
    donor_type: donorType,
    eligibility_status: eligibility.toLowerCase(),
  };
}

function validatePrediction(value: any): DonorStatusPrediction | null {
  const active = value?.probabilities?.active;
  const inactive = value?.probabilities?.inactive;
  if (
    ![0, 1].includes(value?.is_inactive) ||
    !["Active", "Inactive"].includes(value?.status_label) ||
    (value.is_inactive === 1) !== (value.status_label === "Inactive") ||
    typeof value?.model_version !== "string" || !value.model_version.trim() ||
    typeof active !== "number" || !Number.isFinite(active) || active < 0 || active > 1 ||
    typeof inactive !== "number" || !Number.isFinite(inactive) || inactive < 0 || inactive > 1 ||
    Math.abs(active + inactive - 1) > 0.001 ||
    (value.is_inactive === 1) !== (inactive >= 0.5)
  ) return null;

  return {
    is_inactive: value.is_inactive,
    status_label: value.status_label,
    probabilities: { active, inactive },
    model_version: value.model_version,
  };
}

/** Server-only client for the single deployed donor-status inference contract. */
export async function predictDonorStatus(
  features: DonorStatusFeatures,
  timeoutMs = 65_000,
): Promise<PredictionResult> {
  const serviceUrl = process.env.FASTAPI_BACKEND_URL?.trim();
  const apiKey = process.env.RAKSHAI_ML_API_KEY;
  if (!serviceUrl) return { ok: false, reason: "url_unconfigured" };
  if (!apiKey) return { ok: false, reason: "key_unconfigured" };

  let predictionUrl: URL;
  try {
    const baseUrl = new URL(serviceUrl);
    if (
      !["https:", "http:"].includes(baseUrl.protocol) || baseUrl.username || baseUrl.password ||
      (process.env.NODE_ENV === "production" && baseUrl.protocol !== "https:")
    ) return { ok: false, reason: "url_invalid" };
    predictionUrl = new URL("/predict/donor-status", baseUrl);
  } catch {
    return { ok: false, reason: "url_invalid" };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(predictionUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-Key": apiKey },
      body: JSON.stringify(features),
      signal: controller.signal,
    });
    if (response.status === 401) return { ok: false, reason: "authentication_rejected" };
    if (response.status === 422) return { ok: false, reason: "input_rejected" };
    if (response.status === 503) return { ok: false, reason: "service_unavailable" };
    if (!response.ok) return { ok: false, reason: "upstream_error" };

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      return { ok: false, reason: "invalid_response" };
    }
    const prediction = validatePrediction(payload);
    return prediction ? { ok: true, prediction } : { ok: false, reason: "invalid_response" };
  } catch (error: any) {
    return { ok: false, reason: error?.name === "AbortError" ? "timeout" : "upstream_error" };
  } finally {
    clearTimeout(timeout);
  }
}

