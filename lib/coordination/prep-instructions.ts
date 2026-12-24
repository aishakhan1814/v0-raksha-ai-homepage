export interface HospitalPrepTemplate {
  id: string;
  label: string;
  instruction: string;
}

/**
 * Standard simulated pre-donation logistical preparation checklist for demo display.
 * Does not override clinician/blood-bank medical screening at check-in.
 */
export const HOSPITAL_APPROVED_PREP_GUIDANCE: readonly HospitalPrepTemplate[] = [
  {
    id: "photo-id",
    label: "Government Photo ID",
    instruction: "Carry a valid government-issued photo ID and your RakshAI Donor Reference ID for blood-centre verification.",
  },
  {
    id: "hydration-meal",
    label: "Hydration & Light Meal",
    instruction: "Eat a light, non-fatty meal 2–3 hours before arrival and stay well hydrated with water or oral fluids.",
  },
  {
    id: "rest-arrival",
    label: "Rest & Check-in",
    instruction: "Ensure adequate sleep the night prior and report 15 minutes before your scheduled slot for clinician pre-donation screening.",
  },
  {
    id: "clinical-disclosure",
    label: "Clinical Screening Disclosure",
    instruction: "Inform the blood-centre physician and nursing team of any recent medications, fever, or travel during on-site eligibility screening.",
  },
] as const;

export function normalizePreparationInstructions(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw
      .map((item) => (typeof item === "string" ? item.trim() : ""))
      .filter((item) => item.length > 0)
      .slice(0, 12);
  }
  if (typeof raw === "string") {
    return raw
      .split(/\r?\n/)
      .map((line) => line.replace(/^[-*•\d.)\s]+/, "").trim())
      .filter((line) => line.length > 0)
      .slice(0, 12);
  }
  return [];
}
