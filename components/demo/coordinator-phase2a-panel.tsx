"use client";

import React, { useState } from "react";
import { Calendar, CheckCircle, FileText, Lock, ShieldCheck } from "lucide-react";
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
    <div className="border border-teal-500/30 bg-[#07111E] rounded-lg p-4 space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-semibold text-teal-200">
          <Calendar className="w-4 h-4" />
          <span>Appointment Details & Hospital-Approved Preparation ({requestId})</span>
        </div>
        {existingAppointment && (
          <span className="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-200 font-semibold">
            {existingAppointment.donorConfirmed ? "Donor Confirmed" : "Scheduled · Notified Donor"}
          </span>
        )}
      </div>

      <form onSubmit={handleSubmit} className="space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-slate-400 mb-1">Accepted Donor</label>
            <select
              value={activeDonorId}
              onChange={(e) => setDonorId(e.target.value)}
              className="w-full rounded border border-slate-700 bg-[#0B1626] px-2.5 py-1.5 text-white"
            >
              {acceptedDonors.map((d) => (
                <option key={d.donorId} value={d.donorId}>
                  {d.donorId} — {d.donorName || "Accepted Donor"} ({d.bloodGroup || "—"})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Scheduled Date & Time</label>
            <input
              type="datetime-local"
              required
              value={scheduledLocal}
              onChange={(e) => setScheduledLocal(e.target.value)}
              className="w-full rounded border border-slate-700 bg-[#0B1626] px-2.5 py-1.5 text-white"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Hospital</label>
            <input
              type="text"
              required
              value={hospitalName}
              onChange={(e) => setHospitalName(e.target.value)}
              className="w-full rounded border border-slate-700 bg-[#0B1626] px-2.5 py-1.5 text-white"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Reporting Desk / Blood Centre Bay</label>
            <input
              type="text"
              required
              value={reportingLocation}
              onChange={(e) => setReportingLocation(e.target.value)}
              className="w-full rounded border border-slate-700 bg-[#0B1626] px-2.5 py-1.5 text-white"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="text-slate-300 font-semibold">
            Hospital-Approved Preparation Checklist (Sent to Accepted Donor):
          </div>
          <div className="grid grid-cols-1 gap-1.5">
            {HOSPITAL_APPROVED_PREP_GUIDANCE.map((item) => (
              <label
                key={item.id}
                className="flex items-start gap-2 rounded border border-slate-800 bg-[#0B1626] p-2 cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={selectedGuideIds.includes(item.id)}
                  onChange={() => toggleGuide(item.id)}
                  className="mt-0.5"
                />
                <span>
                  <strong className="text-white">{item.label}:</strong>{" "}
                  <span className="text-slate-300">{item.instruction}</span>
                </span>
              </label>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-slate-400 mb-1">Additional Hospital Note (Optional)</label>
            <input
              type="text"
              value={customInstruction}
              onChange={(e) => setCustomInstruction(e.target.value)}
              placeholder="e.g. Gate 2 visitor pass issued at reception"
              className="w-full rounded border border-slate-700 bg-[#0B1626] px-2.5 py-1.5 text-white"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Coordinator Remarks (Optional)</label>
            <input
              type="text"
              value={coordinatorNotes}
              onChange={(e) => setCoordinatorNotes(e.target.value)}
              placeholder="e.g. Confirmed slot with Blood Centre reception"
              className="w-full rounded border border-slate-700 bg-[#0B1626] px-2.5 py-1.5 text-white"
            />
          </div>
        </div>

        <button
          type="submit"
          disabled={busy}
          className="px-3 py-1.5 rounded-lg bg-[#2CA8A0] text-[#07111E] font-semibold disabled:opacity-50"
        >
          {busy ? "Saving & Notifying Donor..." : "Send Appointment & Preparation Instructions"}
        </button>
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
