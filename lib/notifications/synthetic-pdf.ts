import crypto from "crypto";

export interface SyntheticPreLabPdfInput {
  reportId: string;
  requestId: string;
  donorId: string;
  unitId?: string;
  preLabOutcome: string;
  aboConfirmed: string;
  antibodyScreen: string;
  crossmatchStatus: string;
  findingsSummary: string;
  submittedBy: string;
  submittedAt: string;
  organizationId?: string;
  siteId?: string;
}

const MAX_PDF_BYTES = 1024 * 1024; // 1 MB cap for simulated demo PDFs

function escapePdfText(value: string): string {
  return String(value || "")
    .replace(/[^\x20-\x7E]/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
}

function wrapLine(text: string, maxLen = 78): string[] {
  const clean = String(text || "").trim();
  if (!clean) return [""];
  const words = clean.split(/\s+/);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    if (!current) {
      current = word;
    } else if (current.length + 1 + word.length <= maxLen) {
      current += " " + word;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

/**
 * Generates a valid, self-contained synthetic PDF 1.4 report for simulated academic lab workflows.
 * Contains zero real clinical or patient PII.
 */
export function buildSyntheticPreLabPdf(input: SyntheticPreLabPdfInput): {
  fileName: string;
  mimeType: "application/pdf";
  sizeBytes: number;
  sha256: string;
  base64Data: string;
} {
  const safeReportId = escapePdfText(input.reportId);
  const safeRequestId = escapePdfText(input.requestId);
  const safeDonorId = escapePdfText(input.donorId);
  const safeUnitId = escapePdfText(input.unitId || "N/A (Pre-Collection Assessment)");
  const safeOutcome = escapePdfText(input.preLabOutcome);
  const safeAbo = escapePdfText(input.aboConfirmed);
  const safeAbScreen = escapePdfText(input.antibodyScreen);
  const safeCrossmatch = escapePdfText(input.crossmatchStatus);
  const safeSubmittedBy = escapePdfText(input.submittedBy);
  const safeSubmittedAt = escapePdfText(input.submittedAt);
  const safeScope = escapePdfText(`${input.organizationId || "ORG-DEMO-LOCAL"} / ${input.siteId || "SITE-DEMO-01"}`);

  const lines = [
    "RAKSHAI SIMULATED PRE-LAB RESULT REPORT",
    "DEMO MODE - SIMULATED ACADEMIC RECORD ONLY (NOT FOR CLINICAL USE)",
    "----------------------------------------------------------------------",
    `Report ID:          ${safeReportId}`,
    `Blood Request ID:   ${safeRequestId}`,
    `Organization/Site:  ${safeScope}`,
    `Donor Reference:    ${safeDonorId}`,
    `Simulated Unit ID:  ${safeUnitId}`,
    `Pre-Lab Outcome:    ${safeOutcome}`,
    `ABO/Rh Confirmed:   ${safeAbo}`,
    `Antibody Screen:    ${safeAbScreen}`,
    `Crossmatch Status:  ${safeCrossmatch}`,
    `Submitted By (Lab): ${safeSubmittedBy}`,
    `Submitted At (UTC): ${safeSubmittedAt}`,
    "----------------------------------------------------------------------",
    "Laboratory Findings Summary:",
    ...wrapLine(escapePdfText(input.findingsSummary || "Simulated pre-lab parameters within demo tolerance.")),
    "----------------------------------------------------------------------",
    "This synthetic PDF is read-only for coordinator inspection and separate clinical decision.",
  ];

  const streamOps = [
    "BT",
    "/F1 11 Tf",
    "54 750 Td",
    "16 TL",
    ...lines.map((line, idx) => (idx === 0 ? `(${line}) Tj` : `T* (${line}) Tj`)),
    "ET",
  ].join("\n");

  const objects: string[] = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>\nendobj\n",
    `5 0 obj\n<< /Length ${Buffer.byteLength(streamOps, "ascii")} >>\nstream\n${streamOps}\nendstream\nendobj\n`,
  ];

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, "ascii"));
    pdf += obj;
  }
  const xrefStart = Buffer.byteLength(pdf, "ascii");
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;

  const buf = Buffer.from(pdf, "ascii");
  const base64Data = buf.toString("base64");
  const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
  const fileName = `rakshai-prelab-${input.requestId}-${input.donorId}.pdf`.replace(/[^A-Za-z0-9._-]/g, "_");

  return {
    fileName,
    mimeType: "application/pdf",
    sizeBytes: buf.length,
    sha256,
    base64Data,
  };
}

export function validateUploadedSyntheticPdf(
  base64Data: string,
  fileName?: string
): {
  fileName: string;
  mimeType: "application/pdf";
  sizeBytes: number;
  sha256: string;
  base64Data: string;
} {
  if (typeof base64Data !== "string" || !base64Data.trim()) {
    throw new Error("PDF content must be a non-empty base64 string");
  }
  const cleaned = base64Data.replace(/^data:application\/pdf;base64,/i, "").trim();
  const buf = Buffer.from(cleaned, "base64");
  if (buf.length === 0 || buf.length > MAX_PDF_BYTES) {
    throw new Error(`Synthetic PDF size must be between 1 byte and ${MAX_PDF_BYTES} bytes`);
  }
  if (!buf.subarray(0, 5).toString("ascii").startsWith("%PDF-")) {
    throw new Error("Uploaded file is not a valid PDF document (missing %PDF- header)");
  }
  const safeName = (typeof fileName === "string" && fileName.trim() ? fileName.trim() : "synthetic-prelab-report.pdf")
    .replace(/[^A-Za-z0-9._-]/g, "_");
  const normalizedName = safeName.toLowerCase().endsWith(".pdf") ? safeName : `${safeName}.pdf`;
  return {
    fileName: normalizedName,
    mimeType: "application/pdf",
    sizeBytes: buf.length,
    sha256: crypto.createHash("sha256").update(buf).digest("hex"),
    base64Data: buf.toString("base64"),
  };
}
