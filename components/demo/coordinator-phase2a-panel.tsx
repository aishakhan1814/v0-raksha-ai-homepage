"use client";

import React, { useState } from "react";
import { Calendar, Check, CheckCircle, FileText, Lock, ShieldCheck } from "lucide-react";
import { HOSPITAL_APPROVED_PREP_GUIDANCE } from "@/lib/coordination/prep-instructions";

export interface CoordinatorAppointmentSectionProps {
  requestId: string;
  acceptedDonors: Array<{ donorId: string; donorName?: string; bloodGroup?: string }>;
  defaultHospital: string;
  existingAppointment?: any;
  busy?: boolean;
  onSaveAppointment: (payload: {
    donorId: string;
    scheduledAt: string;
    hospitalName: string;
    reportingLocation: string;
    preparationInstructions: string[];
    coordinatorNotes?: string;
  }) => Promise<void> | void;
}

export function CoordinatorAppointmentSection({
  requestId,
  acceptedDonors,
  defaultHospital,
  existingAppointment,
  busy = false,
  onSaveAppointment,
}: CoordinatorAppointmentSectionProps) {
  const firstAccepted = acceptedDonors[0];
  const defaultLocalDt = new Date(Date.now() + 24 * 3600 * 1000).toISOString().slice(0, 16);

  const [donorId, setDonorId] = useState(firstAccepted?.donorId || "");
  const [scheduledLocal, setScheduledLocal] = useState(
    existingAppointment?.scheduledAt
      ? new Date(existingAppointment.scheduledAt).toISOString().slice(0, 16)
      : defaultLocalDt
  );
  const [hospitalName, setHospitalName] = useState(
    existingAppointment?.hospitalName || defaultHospital || "Apollo Hospitals Jubilee Hills"
  );
  const [reportingLocation, setReportingLocation] = useState(
    existingAppointment?.reportingLocation || `${defaultHospital || "Apollo Hospitals"} — Blood Bank Reception (Block B)`
  );
  const [selectedGuideIds, setSelectedGuideIds] = useState<string[]>(
    HOSPITAL_APPROVED_PREP_GUIDANCE.map((g) => g.id)
  );
  const [customInstruction, setCustomInstruction] = useState("");
  const [coordinatorNotes, setCoordinatorNotes] = useState(existingAppointment?.coordinatorNotes || "");

  if (acceptedDonors.length === 0) return null;

  const activeDonorId = donorId || firstAccepted.donorId;

  const toggleGuide = (id: string) => {
    setSelectedGuideIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const chosen = HOSPITAL_APPROVED_PREP_GUIDANCE.filter((g) =>
      selectedGuideIds.includes(g.id)
    ).map((g) => g.instruction);
    if (customInstruction.trim()) {
      chosen.push(customInstruction.trim());
    }
    const isoTimestamp = new Date(scheduledLocal).toISOString();
    await onSaveAppointment({
      donorId: activeDonorId,
      scheduledAt: isoTimestamp,
      hospitalName: hospitalName.trim(),
      reportingLocation: reportingLocation.trim(),
      preparationInstructions:
        chosen.length > 0 ? chosen : HOSPITAL_APPROVED_PREP_GUIDANCE.map((g) => g.instruction),
      coordinatorNotes: coordinatorNotes.trim() || undefined,
    });
  };

  return (
    <div className="border border-teal-500/30 bg-[#07111E] rounded-xl p-5 sm:p-6 space-y-5 text-xs sm:text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-800">
        <div className="flex items-center gap-2.5 font-semibold text-teal-200">
          <Calendar className="w-4 h-4 text-[#2CA8A0] shrink-0" />
          <span>Appointment Details &amp; Hospital-Approved Preparation ({requestId})</span>
        </div>
        {existingAppointment && (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-emerald-500/20 border border-emerald-500/35 text-emerald-200 text-xs font-semibold">
            <CheckCircle className="w-3.5 h-3.5 shrink-0" />
            {existingAppointment.donorConfirmed ? "Donor Confirmed" : "Scheduled · Notified Donor"}
          </span>
        )}
      </div>

      {existingAppointment && (
        <div
          role="status"
          className="rounded-lg border border-emerald-500/35 bg-emerald-950/25 px-4 py-3 text-xs sm:text-sm text-emerald-100 leading-relaxed"
        >
          <strong className="text-emerald-300">Saved Schedule:</strong>{" "}
          <span>
            <code>{existingAppointment.donorId}</code> scheduled for{" "}
            {existingAppointment.scheduledAt
              ? new Date(existingAppointment.scheduledAt).toLocaleString()
              : "upcoming slot"}{" "}
            at {existingAppointment.reportingLocation || existingAppointment.hospitalName}.{" "}
            {existingAppointment.donorConfirmed
              ? "Donor has confirmed attendance."
              : "Accepted donor has been notified in-app."}
          </span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        {/* Section 1 & 2: Accepted Donor + Appointment Date & Time */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <section className="rounded-lg border border-slate-800 bg-[#0B1626] p-4 space-y-2">
            <h4 className="text-[11px] font-bold uppercase tracking-wider text-[#2CA8A0]">
              1. Accepted Donor
            </h4>
            <div>
              <label
                htmlFor={`appt-donor-${requestId}`}
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Select Accepted Donor
              </label>
              <select
                id={`appt-donor-${requestId}`}
                value={activeDonorId}
                onChange={(e) => setDonorId(e.target.value)}
                style={{ colorScheme: "dark" }}
                className="w-full rounded-lg border border-slate-700 bg-[#07111E] px-3 py-2 text-xs sm:text-sm text-white outline-none focus-visible:ring-2 focus-visible:ring-[#2CA8A0] focus-visible:border-[#2CA8A0]"
              >
                {acceptedDonors.map((d) => (
                  <option key={d.donorId} value={d.donorId}>
                    {d.donorId} — {d.donorName || "Accepted Donor"} ({d.bloodGroup || "—"})
                  </option>
                ))}
              </select>
            </div>
          </section>

          <section className="rounded-lg border border-slate-800 bg-[#0B1626] p-4 space-y-2">
            <h4 className="text-[11px] font-bold uppercase tracking-wider text-[#2CA8A0]">
              2. Appointment Date &amp; Time
            </h4>
            <div>
              <label
                htmlFor={`appt-datetime-${requestId}`}
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Scheduled Date &amp; Time
              </label>
              <input
                id={`appt-datetime-${requestId}`}
                type="datetime-local"
                required
                value={scheduledLocal}
                onChange={(e) => setScheduledLocal(e.target.value)}
                style={{ colorScheme: "dark" }}
                className="w-full rounded-lg border border-slate-700 bg-[#07111E] px-3 py-2 text-xs sm:text-sm text-white outline-none focus-visible:ring-2 focus-visible:ring-[#2CA8A0] focus-visible:border-[#2CA8A0]"
              />
            </div>
          </section>
        </div>

        {/* Section 3: Reporting Location */}
        <section className="rounded-lg border border-slate-800 bg-[#0B1626] p-4 space-y-3">
          <h4 className="text-[11px] font-bold uppercase tracking-wider text-[#2CA8A0]">
            3. Reporting Location
          </h4>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor={`appt-hospital-${requestId}`}
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Hospital
              </label>
              <input
                id={`appt-hospital-${requestId}`}
                type="text"
                required
                value={hospitalName}
                onChange={(e) => setHospitalName(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-[#07111E] px-3 py-2 text-xs sm:text-sm text-white outline-none focus-visible:ring-2 focus-visible:ring-[#2CA8A0] focus-visible:border-[#2CA8A0]"
              />
            </div>
            <div>
              <label
                htmlFor={`appt-bay-${requestId}`}
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Reporting Desk / Blood Centre Bay
              </label>
              <input
                id={`appt-bay-${requestId}`}
                type="text"
                required
                value={reportingLocation}
                onChange={(e) => setReportingLocation(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-[#07111E] px-3 py-2 text-xs sm:text-sm text-white outline-none focus-visible:ring-2 focus-visible:ring-[#2CA8A0] focus-visible:border-[#2CA8A0]"
              />
            </div>
          </div>
        </section>

        {/* Section 4: Preparation Checklist */}
        <section className="rounded-lg border border-slate-800 bg-[#0B1626] p-4 space-y-3">
          <div>
            <h4 className="text-[11px] font-bold uppercase tracking-wider text-[#2CA8A0]">
              4. Hospital-Approved Preparation Checklist
            </h4>
            <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">
              Checked guidance items are sent to the accepted donor with their appointment notification.
            </p>
          </div>
          <div className="grid grid-cols-1 gap-2.5">
            {HOSPITAL_APPROVED_PREP_GUIDANCE.map((item) => (
              <label
                key={item.id}
                className="flex items-start gap-3 rounded-lg border border-slate-800 bg-[#07111E] hover:border-slate-700 p-3.5 cursor-pointer transition-colors"
              >
                <span className="relative inline-flex items-center justify-center mt-0.5 shrink-0">
                  <input
                    type="checkbox"
                    checked={selectedGuideIds.includes(item.id)}
                    onChange={() => toggleGuide(item.id)}
                    className="peer appearance-none h-4 w-4 rounded border border-slate-500 bg-[#0A1628] checked:bg-[#2CA8A0] checked:border-[#2CA8A0] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2CA8A0] focus-visible:ring-offset-2 focus-visible:ring-offset-[#07111E] disabled:opacity-45 cursor-pointer transition-colors"
                  />
                  <Check className="pointer-events-none absolute w-3 h-3 text-[#07111E] stroke-[3] opacity-0 peer-checked:opacity-100" />
                </span>
                <span className="text-xs sm:text-sm leading-relaxed text-slate-300">
                  <strong className="text-white font-semibold">{item.label}:</strong>{" "}
                  <span>{item.instruction}</span>
                </span>
              </label>
            ))}
          </div>
        </section>

        {/* Section 5: Optional Notes */}
        <section className="rounded-lg border border-slate-800 bg-[#0B1626] p-4 space-y-3">
          <h4 className="text-[11px] font-bold uppercase tracking-wider text-[#2CA8A0]">
            5. Optional Notes
          </h4>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor={`appt-hospital-note-${requestId}`}
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Additional Hospital Note (Optional)
              </label>
              <input
                id={`appt-hospital-note-${requestId}`}
                type="text"
                value={customInstruction}
                onChange={(e) => setCustomInstruction(e.target.value)}
                placeholder="e.g. Gate 2 visitor pass issued at reception"
                className="w-full rounded-lg border border-slate-700 bg-[#07111E] px-3 py-2 text-xs sm:text-sm text-white placeholder:text-slate-500 outline-none focus-visible:ring-2 focus-visible:ring-[#2CA8A0] focus-visible:border-[#2CA8A0]"
              />
            </div>
            <div>
              <label
                htmlFor={`appt-coord-remarks-${requestId}`}
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Coordinator Remarks (Optional)
              </label>
              <input
                id={`appt-coord-remarks-${requestId}`}
                type="text"
                value={coordinatorNotes}
                onChange={(e) => setCoordinatorNotes(e.target.value)}
                placeholder="e.g. Confirmed slot with Blood Centre reception"
                className="w-full rounded-lg border border-slate-700 bg-[#07111E] px-3 py-2 text-xs sm:text-sm text-white placeholder:text-slate-500 outline-none focus-visible:ring-2 focus-visible:ring-[#2CA8A0] focus-visible:border-[#2CA8A0]"
              />
            </div>
          </div>
        </section>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <span className="text-xs text-slate-400">
            {existingAppointment
              ? "Updating resends notification if needed; existing checklist items remain checked."
              : "Saves appointment and notifies the accepted donor immediately."}
          </span>
          <button
            type="submit"
            disabled={busy}
            className="px-5 py-2.5 rounded-lg bg-[#2CA8A0] text-[#07111E] text-xs sm:text-sm font-bold hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2CA8A0] focus-visible:ring-offset-2 focus-visible:ring-offset-[#07111E] disabled:opacity-50"
          >
            {busy ? "Saving & Notifying Donor..." : "Send Appointment & Preparation Instructions"}
          </button>
        </div>
      </form>
    </div>
  );
}

export interface CoordinatorPreLabReportsSectionProps {
  requestId: string;
  assignedCoordinatorId?: string;
  currentCoordinatorId: string;
  reports: any[];
  busy?: boolean;
  onSubmitDecision: (
    reportId: string,
    decision: "PROCEED" | "HOLD" | "REJECT",
    decisionNotes?: string
  ) => Promise<void> | void;
}

export function CoordinatorPreLabReportsSection({
  requestId,
  assignedCoordinatorId,
  currentCoordinatorId,
  reports,
  busy = false,
  onSubmitDecision,
}: CoordinatorPreLabReportsSectionProps) {
  const [notesByReport, setNotesByReport] = useState<Record<string, string>>({});
  const [previewPdfUrl, setPreviewPdfUrl] = useState<string | null>(null);
  const isOwner = !assignedCoordinatorId || assignedCoordinatorId === currentCoordinatorId;

  if (!reports || reports.length === 0) return null;

  return (
    <div className="border border-cyan-500/30 bg-[#07111E] rounded-lg p-4 space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-semibold text-cyan-200">
          <FileText className="w-4 h-4" />
          <span>Read-Only Pre-Lab Reports & Separate Coordinator Decision ({reports.length})</span>
        </div>
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-[10px]">
          <Lock className="w-3 h-3 text-cyan-300" />
          Lab Values Read-Only
        </span>
      </div>

      <div className="space-y-3">
        {reports.map((report) => {
          const decision = report.coordinatorDecision;
          const pdfUrl = report.syntheticPdf?.downloadUrl;
          return (
            <div
              key={report.reportId}
              className="rounded-lg border border-slate-800 bg-[#0B1626] p-3.5 space-y-3"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-bold text-white">{report.reportId}</span>
                    <span
                      className={`px-2 py-0.5 rounded font-semibold ${
                        report.preLabOutcome === "CLEARED"
                          ? "bg-emerald-500/20 text-emerald-200"
                          : report.preLabOutcome === "HOLD"
                          ? "bg-amber-500/20 text-amber-200"
                          : "bg-red-500/20 text-red-200"
                      }`}
                    >
                      {report.preLabOutcome}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono">
                      Read-Only Report
                    </span>
                  </div>
                  <p className="text-slate-300 mt-1">
                    Donor: <code>{report.donorId}</code> · ABO Confirmed:{" "}
                    <strong>{report.aboConfirmed}</strong> · Antibody Screen:{" "}
                    <strong>{report.antibodyScreen}</strong> · Crossmatch:{" "}
                    <strong>{report.crossmatchStatus}</strong>
                    {report.unitId ? ` · Unit: ${report.unitId}` : ""}
                  </p>
                  <p className="text-slate-400 mt-1">
                    Lab Findings: {report.findingsSummary} (Submitted by {report.submittedBy} at{" "}
                    {new Date(report.submittedAt).toLocaleString()})
                  </p>
                </div>

                {pdfUrl && (
                  <div className="flex flex-wrap gap-2">
                    <a
                      href={pdfUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-2.5 py-1 rounded border border-cyan-500/50 text-cyan-200 font-semibold hover:bg-cyan-950/40"
                    >
                      Open Synthetic PDF
                    </a>
                    <button
                      type="button"
                      onClick={() =>
                        setPreviewPdfUrl((prev) => (prev === pdfUrl ? null : pdfUrl))
                      }
                      className="px-2.5 py-1 rounded border border-slate-700 text-slate-200 hover:bg-slate-800"
                    >
                      {previewPdfUrl === pdfUrl ? "Hide Preview" : "Preview Inline"}
                    </button>
                  </div>
                )}
              </div>

              {previewPdfUrl === pdfUrl && pdfUrl && (
                <div className="border border-slate-700 rounded overflow-hidden bg-white">
                  <iframe
                    src={pdfUrl}
                    title={`Synthetic Pre-Lab PDF ${report.reportId}`}
                    className="w-full h-72"
                  />
                </div>
              )}

              <div className="border-t border-slate-800 pt-2.5">
                {decision ? (
                  <div className="flex flex-wrap items-center gap-2 text-emerald-200">
                    <CheckCircle className="w-4 h-4 text-emerald-400" />
                    <span className="font-semibold">
                      Separate Coordinator Decision: {decision.decision}
                    </span>
                    <span className="text-slate-400">
                      by {decision.decidedBy} at {new Date(decision.decidedAt).toLocaleString()}
                    </span>
                    {decision.decisionNotes && (
                      <span className="text-slate-300">— &quot;{decision.decisionNotes}&quot;</span>
                    )}
                  </div>
                ) : !isOwner ? (
                  <div className="text-amber-200">
                    Restricted: Only assigned coordinator <code>{assignedCoordinatorId}</code> may
                    record a decision for {requestId}.
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="flex items-center gap-1.5 font-semibold text-slate-200">
                      <ShieldCheck className="w-4 h-4 text-[#2CA8A0]" />
                      <span>Separate Coordinator Decision (Does Not Modify Lab Report)</span>
                    </div>
                    <input
                      type="text"
                      value={notesByReport[report.reportId] || ""}
                      onChange={(e) =>
                        setNotesByReport((prev) => ({ ...prev, [report.reportId]: e.target.value }))
                      }
                      placeholder="Optional coordinator decision rationale..."
                      className="w-full rounded border border-slate-700 bg-[#07111E] px-2.5 py-1.5 text-white"
                    />
                    <div className="flex flex-wrap gap-2">
                      {(["PROCEED", "HOLD", "REJECT"] as const).map((choice) => (
                        <button
                          key={choice}
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void onSubmitDecision(
                              report.reportId,
                              choice,
                              notesByReport[report.reportId]
                            )
                          }
                          className={`px-3 py-1 rounded font-semibold disabled:opacity-40 ${
                            choice === "PROCEED"
                              ? "bg-emerald-600 text-white hover:bg-emerald-500"
                              : choice === "HOLD"
                              ? "bg-amber-600 text-white hover:bg-amber-500"
                              : "bg-rose-700 text-white hover:bg-rose-600"
                          }`}
                        >
                          Decision: {choice}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
