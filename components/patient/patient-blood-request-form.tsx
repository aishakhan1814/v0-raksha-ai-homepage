"use client";

import React, { useEffect, useState } from "react";
import { ABO_COMPATIBILITY_TABLE, UrgencyLevel } from "@/lib/coordination/types";

export interface PatientProfilePrefill {
  patientId?: string;
  firstName?: string;
  lastName?: string;
  name?: string;
  bloodGroup?: string;
  city?: string;
  latitude?: number;
  longitude?: number;
  hospital?: string;
  diagnosis?: string;
  hematologist?: string;
  antibodyHistoryStatus?: string;
  antibodyHistorySource?: string;
  isDemo?: boolean;
}

export interface PatientBloodRequestFormProps {
  patientId: string;
  patientName: string;
  profile?: PatientProfilePrefill | null;
  isDemo?: boolean;
  onCancel?: () => void;
  onSuccess?: (createdRequest: any) => Promise<void> | void;
}

const BLOOD_GROUPS = Object.keys(ABO_COMPATIBILITY_TABLE);

const DIAGNOSIS_OPTIONS = [
  "Beta Thalassemia Major",
  "Beta Thalassemia Intermedia",
  "Alpha Thalassemia Major (Hb Bart's)",
  "Hemoglobin E/Beta Thalassemia",
  "Other / Awaiting diagnosis",
];

const LOCATION_PRESETS: Array<{
  id: string;
  label: string;
  city: string;
  hospital: string;
  latitude?: number;
  longitude?: number;
}> = [
  {
    id: "jubilee_hills_hyderabad",
    label: "Jubilee Hills, Hyderabad (Apollo Hospitals)",
    city: "Jubilee Hills, Hyderabad",
    hospital: "Apollo Hospitals Jubilee Hills",
    latitude: 17.4165,
    longitude: 78.4382,
  },
  {
    id: "hyderabad_center",
    label: "Hyderabad (Central)",
    city: "Hyderabad",
    hospital: "Nizam's Institute of Medical Sciences, Hyderabad",
    latitude: 17.385,
    longitude: 78.4867,
  },
  {
    id: "banjara_hills_hyderabad",
    label: "Banjara Hills, Hyderabad",
    city: "Banjara Hills, Hyderabad",
    hospital: "Rainbow Children's Hospital, Banjara Hills",
    latitude: 17.4126,
    longitude: 78.4398,
  },
  {
    id: "kukatpally_hyderabad",
    label: "Kukatpally, Hyderabad",
    city: "Kukatpally, Hyderabad",
    hospital: "Apollo Clinic Kukatpally",
    latitude: 17.4948,
    longitude: 78.3996,
  },
  {
    id: "secunderabad",
    label: "Secunderabad",
    city: "Secunderabad",
    hospital: "Yashoda Hospital Secunderabad",
    latitude: 17.4399,
    longitude: 78.4983,
  },
  {
    id: "custom",
    label: "Custom Supported City / Coordinates",
    city: "",
    hospital: "",
  },
];

function resolveInitialLocation(profile?: PatientProfilePrefill | null, isDemo?: boolean) {
  const rawCity = typeof profile?.city === "string" ? profile.city.trim() : "";
  const hasExplicitCoords =
    typeof profile?.latitude === "number" &&
    typeof profile?.longitude === "number" &&
    Number.isFinite(profile.latitude) &&
    Number.isFinite(profile.longitude) &&
    (profile.latitude !== 0 || profile.longitude !== 0);

  if (rawCity && rawCity.toLowerCase() !== "demo city") {
    const matchedPreset = LOCATION_PRESETS.find(
      (p) => p.id !== "custom" && p.city.toLowerCase() === rawCity.toLowerCase()
    );
    if (matchedPreset) {
      return {
        presetId: matchedPreset.id,
        city: rawCity,
        latitude: hasExplicitCoords ? String(profile!.latitude) : String(matchedPreset.latitude ?? ""),
        longitude: hasExplicitCoords ? String(profile!.longitude) : String(matchedPreset.longitude ?? ""),
        hospital: profile?.hospital?.trim() || matchedPreset.hospital,
      };
    }
    return {
      presetId: "custom",
      city: rawCity,
      latitude: hasExplicitCoords ? String(profile!.latitude) : "",
      longitude: hasExplicitCoords ? String(profile!.longitude) : "",
      hospital: profile?.hospital?.trim() || "",
    };
  }

  // Seeded demo patient uses "Demo City" without coordinates; default to Apollo Hospitals Jubilee Hills
  // so the request matches the isolated Hyderabad synthetic donor pool cleanly.
  if (isDemo || profile?.isDemo) {
    const defaultPreset = LOCATION_PRESETS[0];
    return {
      presetId: defaultPreset.id,
      city: defaultPreset.city,
      latitude: String(defaultPreset.latitude),
      longitude: String(defaultPreset.longitude),
      hospital: defaultPreset.hospital,
    };
  }

  return {
    presetId: LOCATION_PRESETS[1].id,
    city: LOCATION_PRESETS[1].city,
    latitude: String(LOCATION_PRESETS[1].latitude),
    longitude: String(LOCATION_PRESETS[1].longitude),
    hospital: profile?.hospital?.trim() || "",
  };
}

export function PatientBloodRequestForm({
  patientId,
  patientName,
  profile,
  isDemo = false,
  onCancel,
  onSuccess,
}: PatientBloodRequestFormProps) {
  const initialLoc = resolveInitialLocation(profile, isDemo);

  const [formName, setFormName] = useState(
    `${profile?.firstName || ""} ${profile?.lastName || ""}`.trim() ||
      profile?.name ||
      patientName ||
      ""
  );
  const [bloodGroup, setBloodGroup] = useState(
    profile?.bloodGroup && BLOOD_GROUPS.includes(profile.bloodGroup.toUpperCase())
      ? profile.bloodGroup.toUpperCase()
      : "B+"
  );
  const [unitsRequired, setUnitsRequired] = useState("1");
  const [urgency, setUrgency] = useState<UrgencyLevel>("URGENT");
  const [targetTransfusionDate, setTargetTransfusionDate] = useState("");
  const [locationPresetId, setLocationPresetId] = useState(initialLoc.presetId);
  const [city, setCity] = useState(initialLoc.city);
  const [latitude, setLatitude] = useState(initialLoc.latitude);
  const [longitude, setLongitude] = useState(initialLoc.longitude);
  const [hospital, setHospital] = useState(initialLoc.hospital);
  const [diagnosis, setDiagnosis] = useState(
    profile?.diagnosis || (isDemo ? "Beta Thalassemia Major" : "")
  );
  const [hematologist, setHematologist] = useState(profile?.hematologist || "");

  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Update prefills once profile finishes loading asynchronously if user hasn't modified fields
  useEffect(() => {
    if (!profile) return;
    const derivedName = `${profile.firstName || ""} ${profile.lastName || ""}`.trim() || profile.name;
    if (derivedName) setFormName((prev) => prev || derivedName);
    if (profile.bloodGroup && BLOOD_GROUPS.includes(profile.bloodGroup.toUpperCase())) {
      setBloodGroup(profile.bloodGroup.toUpperCase());
    }
    if (profile.diagnosis) {
      setDiagnosis((prev) => prev || profile.diagnosis || "");
    }
    if (profile.hematologist) {
      setHematologist((prev) => prev || profile.hematologist || "");
    }
  }, [profile]);

  const handlePresetChange = (nextPresetId: string) => {
    setLocationPresetId(nextPresetId);
    setFieldErrors((prev) => ({ ...prev, city: "", hospital: "", coordinates: "" }));
    const preset = LOCATION_PRESETS.find((p) => p.id === nextPresetId);
    if (!preset || preset.id === "custom") return;
    setCity(preset.city);
    setHospital(preset.hospital);
    setLatitude(preset.latitude !== undefined ? String(preset.latitude) : "");
    setLongitude(preset.longitude !== undefined ? String(preset.longitude) : "");
  };

  const validate = (): boolean => {
    const errors: Record<string, string> = {};
    if (!formName.trim()) {
      errors.patientName = "Patient full name is required.";
    }
    if (!bloodGroup || !BLOOD_GROUPS.includes(bloodGroup.trim().toUpperCase())) {
      errors.bloodGroup = "Select one of the 8 valid ABO/RhD blood groups.";
    }
    const unitsNum = Number(unitsRequired);
    if (!Number.isInteger(unitsNum) || unitsNum < 1 || unitsNum > 10) {
      errors.unitsRequired = "Units required must be an integer between 1 and 10.";
    }
    if (!["ROUTINE", "URGENT", "CRITICAL"].includes(urgency)) {
      errors.urgency = "Select a valid urgency level.";
    }
    if (!city.trim()) {
      errors.city = "City / care location is required for donor distance matching.";
    }
    if (!hospital.trim()) {
      errors.hospital = "Treatment hospital is required.";
    }
    const hasLat = latitude.trim().length > 0;
    const hasLon = longitude.trim().length > 0;
    if (hasLat !== hasLon) {
      errors.coordinates = "Provide both latitude and longitude, or leave both blank to use city lookup.";
    } else if (hasLat && hasLon) {
      const latNum = Number(latitude);
      const lonNum = Number(longitude);
      if (
        !Number.isFinite(latNum) ||
        !Number.isFinite(lonNum) ||
        latNum < -90 ||
        latNum > 90 ||
        lonNum < -180 ||
        lonNum > 180 ||
        (latNum === 0 && lonNum === 0)
      ) {
        errors.coordinates = "Enter valid latitude (-90..90) and longitude (-180..180).";
      }
    }

    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);
    if (!validate()) return;

    setSubmitting(true);
    try {
      const latNum = latitude.trim() ? Number(latitude) : undefined;
      const lonNum = longitude.trim() ? Number(longitude) : undefined;
      const payload = {
        patientId,
        patientName: formName.trim(),
        bloodGroup: bloodGroup.trim().toUpperCase(),
        city: city.trim(),
        ...(latNum !== undefined && lonNum !== undefined
          ? { latitude: latNum, longitude: lonNum }
          : {}),
        unitsRequired: Number(unitsRequired),
        urgency,
        hospital: hospital.trim(),
        ...(diagnosis.trim() ? { diagnosis: diagnosis.trim() } : {}),
        ...(hematologist.trim() ? { hematologist: hematologist.trim() } : {}),
        ...(targetTransfusionDate ? { targetTransfusionDate } : {}),
      };

      const res = await fetch("/api/coordination/requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        setSubmitError(data?.error || `Failed to create blood request (HTTP ${res.status})`);
        return;
      }

      if (onSuccess) {
        await onSuccess(data.request);
      }
    } catch (err: any) {
      setSubmitError(err?.message || "Network error submitting blood request");
    } finally {
      setSubmitting(false);
    }
  };

  const hasCoordinatorVerifiedAb =
    (profile?.antibodyHistorySource === "coordinator_recorded" ||
      profile?.antibodyHistorySource === "clinician_verified") &&
    profile?.antibodyHistoryStatus !== "not_recorded" &&
    profile?.antibodyHistoryStatus !== "unknown" &&
    profile?.antibodyHistoryStatus !== "unresolved";

  return (
    <section
      aria-labelledby="patient-create-request-heading"
      className="border-2 border-teal-500/50 bg-[#0B1626] rounded-xl p-5 sm:p-6 space-y-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-800 pb-4">
        <div>
          <div className="text-xs font-bold uppercase tracking-wider text-teal-300">
            New Blood Coordination Request
          </div>
          <h3 id="patient-create-request-heading" className="text-lg sm:text-xl font-bold text-white mt-0.5">
            Submit Blood Request to Coordinator Queue
          </h3>
          <p className="text-xs sm:text-sm text-slate-300 mt-1">
            Uses the standard coordination pipeline (<code>POST /api/coordination/requests</code>)
            scoped to your authenticated patient account (<code>{patientId}</code>).
          </p>
        </div>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            disabled={submitting}
            className="px-3 py-1.5 rounded-lg border border-slate-700 text-xs sm:text-sm font-semibold text-slate-200 hover:bg-slate-800 disabled:opacity-50"
          >
            Cancel
          </button>
        )}
      </div>

      {submitError && (
        <div
          role="alert"
          className="rounded-lg border border-red-500/50 bg-red-950/40 px-4 py-3 text-sm text-red-200"
        >
          {submitError}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <div>
            <label htmlFor="req-patient-name" className="block text-xs font-semibold text-slate-200 mb-1.5">
              Patient Name *
            </label>
            <input
              id="req-patient-name"
              type="text"
              required
              value={formName}
              onChange={(e) => {
                setFormName(e.target.value);
                setFieldErrors((p) => ({ ...p, patientName: "" }));
              }}
              className="w-full rounded-lg border border-slate-700 bg-[#07111E] px-3 py-2 text-sm text-white"
            />
            {fieldErrors.patientName && (
              <p className="text-xs text-rose-300 mt-1">{fieldErrors.patientName}</p>
            )}
          </div>

          <div>
            <label htmlFor="req-blood-group" className="block text-xs font-semibold text-slate-200 mb-1.5">
              Required Blood Group *
            </label>
            <select
              id="req-blood-group"
              required
              value={bloodGroup}
              onChange={(e) => {
                setBloodGroup(e.target.value);
                setFieldErrors((p) => ({ ...p, bloodGroup: "" }));
              }}
              className="w-full rounded-lg border border-slate-700 bg-[#07111E] px-3 py-2 text-sm text-white"
            >
              {BLOOD_GROUPS.map((bg) => (
                <option key={bg} value={bg}>
                  {bg}
                </option>
              ))}
            </select>
            {fieldErrors.bloodGroup && (
              <p className="text-xs text-rose-300 mt-1">{fieldErrors.bloodGroup}</p>
            )}
          </div>

          <div>
            <label htmlFor="req-units" className="block text-xs font-semibold text-slate-200 mb-1.5">
              Units Required *
            </label>
            <input
              id="req-units"
              type="number"
              min={1}
              max={10}
              step={1}
              required
              value={unitsRequired}
              onChange={(e) => {
                setUnitsRequired(e.target.value);
                setFieldErrors((p) => ({ ...p, unitsRequired: "" }));
              }}
              className="w-full rounded-lg border border-slate-700 bg-[#07111E] px-3 py-2 text-sm text-white"
            />
            {fieldErrors.unitsRequired && (
              <p className="text-xs text-rose-300 mt-1">{fieldErrors.unitsRequired}</p>
            )}
          </div>

          <div>
            <label htmlFor="req-urgency" className="block text-xs font-semibold text-slate-200 mb-1.5">
              Urgency *
            </label>
            <select
              id="req-urgency"
              value={urgency}
              onChange={(e) => setUrgency(e.target.value as UrgencyLevel)}
              className="w-full rounded-lg border border-slate-700 bg-[#07111E] px-3 py-2 text-sm text-white"
            >
              <option value="URGENT">URGENT</option>
              <option value="CRITICAL">CRITICAL</option>
              <option value="ROUTINE">ROUTINE</option>
            </select>
          </div>

          <div>
            <label htmlFor="req-target-date" className="block text-xs font-semibold text-slate-200 mb-1.5">
              Target Transfusion Date (Optional)
            </label>
            <input
              id="req-target-date"
              type="date"
              value={targetTransfusionDate}
              onChange={(e) => setTargetTransfusionDate(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-[#07111E] px-3 py-2 text-sm text-white"
            />
          </div>

          <div>
            <label htmlFor="req-diagnosis" className="block text-xs font-semibold text-slate-200 mb-1.5">
              Self-Reported Diagnosis
            </label>
            <select
              id="req-diagnosis"
              value={diagnosis}
              onChange={(e) => setDiagnosis(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-[#07111E] px-3 py-2 text-sm text-white"
            >
              <option value="">Select diagnosis (optional)…</option>
              {DIAGNOSIS_OPTIONS.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="req-location-preset" className="block text-xs font-semibold text-slate-200 mb-1.5">
              Care Location Preset (Hyderabad / City)
            </label>
            <select
              id="req-location-preset"
              value={locationPresetId}
              onChange={(e) => handlePresetChange(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-[#07111E] px-3 py-2 text-sm text-white"
            >
              {LOCATION_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="req-city" className="block text-xs font-semibold text-slate-200 mb-1.5">
              City / Locality *
            </label>
            <input
              id="req-city"
              type="text"
              required
              value={city}
              onChange={(e) => {
                setCity(e.target.value);
                setFieldErrors((p) => ({ ...p, city: "" }));
              }}
              placeholder="e.g. Jubilee Hills, Hyderabad"
              className="w-full rounded-lg border border-slate-700 bg-[#07111E] px-3 py-2 text-sm text-white"
            />
            {fieldErrors.city && <p className="text-xs text-rose-300 mt-1">{fieldErrors.city}</p>}
          </div>

          <div>
            <label htmlFor="req-hospital" className="block text-xs font-semibold text-slate-200 mb-1.5">
              Treatment Hospital *
            </label>
            <input
              id="req-hospital"
              type="text"
              required
              value={hospital}
              onChange={(e) => {
                setHospital(e.target.value);
                setFieldErrors((p) => ({ ...p, hospital: "" }));
              }}
              placeholder="e.g. Apollo Hospitals Jubilee Hills"
              className="w-full rounded-lg border border-slate-700 bg-[#07111E] px-3 py-2 text-sm text-white"
            />
            {fieldErrors.hospital && (
              <p className="text-xs text-rose-300 mt-1">{fieldErrors.hospital}</p>
            )}
          </div>

          <div>
            <label htmlFor="req-hematologist" className="block text-xs font-semibold text-slate-200 mb-1.5">
              Treating Hematologist (Optional)
            </label>
            <input
              id="req-hematologist"
              type="text"
              value={hematologist}
              onChange={(e) => setHematologist(e.target.value)}
              placeholder="e.g. Dr. Kavitha Rao"
              className="w-full rounded-lg border border-slate-700 bg-[#07111E] px-3 py-2 text-sm text-white"
            />
          </div>

          <div>
            <label htmlFor="req-lat" className="block text-xs font-semibold text-slate-200 mb-1.5">
              Latitude (Optional Coordinates)
            </label>
            <input
              id="req-lat"
              type="text"
              value={latitude}
              onChange={(e) => {
                setLatitude(e.target.value);
                setFieldErrors((p) => ({ ...p, coordinates: "" }));
              }}
              placeholder="17.4165"
              className="w-full rounded-lg border border-slate-700 bg-[#07111E] px-3 py-2 text-sm text-white font-mono"
            />
          </div>

          <div>
            <label htmlFor="req-lon" className="block text-xs font-semibold text-slate-200 mb-1.5">
              Longitude (Optional Coordinates)
            </label>
            <input
              id="req-lon"
              type="text"
              value={longitude}
              onChange={(e) => {
                setLongitude(e.target.value);
                setFieldErrors((p) => ({ ...p, coordinates: "" }));
              }}
              placeholder="78.4382"
              className="w-full rounded-lg border border-slate-700 bg-[#07111E] px-3 py-2 text-sm text-white font-mono"
            />
          </div>
        </div>

        {fieldErrors.coordinates && (
          <p className="text-xs text-rose-300">{fieldErrors.coordinates}</p>
        )}

        <div className="rounded-lg border border-slate-800 bg-[#07111E] px-3.5 py-2.5 text-xs text-slate-300 leading-relaxed">
          <strong className="text-teal-300">Clinical Antibody Verification (Gate 2):</strong>{" "}
          {hasCoordinatorVerifiedAb
            ? `Your persisted patient record carries ${profile?.antibodyHistorySource} antibody history and will proceed cleanly in Coordinator matching.`
            : "Per fail-closed clinical matching rules, patient-submitted requests start with unverified antibody history (`not_recorded`). Once submitted, a coordinator verifies the antibody screen in the Coordinator Portal before generating the donor shortlist."}
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <button
            type="submit"
            disabled={submitting}
            className="px-5 py-2.5 rounded-lg bg-[#2CA8A0] text-[#07111E] text-sm font-semibold hover:opacity-90 disabled:opacity-50"
          >
            {submitting ? "Submitting Blood Request..." : "Submit Blood Request"}
          </button>
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              disabled={submitting}
              className="px-4 py-2.5 rounded-lg border border-slate-700 text-sm font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
            >
              Cancel
            </button>
          )}
        </div>
      </form>
    </section>
  );
}
