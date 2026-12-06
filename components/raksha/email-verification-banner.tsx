"use client";

import { useEffect, useState } from "react";

interface EmailVerificationBannerProps {
  email: string;
  emailVerified: boolean | null;
  onVerified: () => void | Promise<void>;
}

const RESEND_COOLDOWN_SECONDS = 60;

export function EmailVerificationBanner({
  email,
  emailVerified,
  onVerified,
}: EmailVerificationBannerProps) {
  const [modalOpen, setModalOpen] = useState(false);
  const [code, setCode] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [resending, setResending] = useState(false);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);
  const [errorMessage, setErrorMessage] = useState("");
  const [statusMessage, setStatusMessage] = useState("");

  useEffect(() => {
    if (cooldownSeconds <= 0) return;
    const timer = setTimeout(() => {
      setCooldownSeconds((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => clearTimeout(timer);
  }, [cooldownSeconds]);

  useEffect(() => {
    if (emailVerified === true) {
      setModalOpen(false);
      setCode("");
      setErrorMessage("");
      setStatusMessage("");
    }
  }, [emailVerified]);

  if (emailVerified !== false || !email) {
    return null;
  }

  async function handleVerifySubmit(e: React.FormEvent) {
    e.preventDefault();
    if (verifying || resending) return;

    const cleanedCode = code.replace(/\D/g, "").slice(0, 6);
    if (cleanedCode.length !== 6) {
      setErrorMessage("Please enter the 6-digit verification code.");
      return;
    }

    setVerifying(true);
    setErrorMessage("");
    setStatusMessage("");

    try {
      const res = await fetch("/api/auth/verify-email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ code: cleanedCode }),
      });

      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.success && data?.emailVerified === true) {
        setStatusMessage("Email verified successfully.");
        setCode("");
        await onVerified();
        setModalOpen(false);
      } else {
        const remainingNote =
          typeof data?.attemptsRemaining === "number" && data.attemptsRemaining > 0
            ? ` (${data.attemptsRemaining} attempt${data.attemptsRemaining === 1 ? "" : "s"} remaining)`
            : "";
        setErrorMessage(`${data?.error || "Verification failed. Please check the code and try again."}${remainingNote}`);
      }
    } catch {
      setErrorMessage("Unable to reach verification service. Please try again.");
    } finally {
      setVerifying(false);
    }
  }

  async function handleResend() {
    if (resending || verifying || cooldownSeconds > 0) return;

    setResending(true);
    setErrorMessage("");
    setStatusMessage("");

    try {
      const res = await fetch("/api/auth/resend-verification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({}),
      });

      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.success) {
        if (data?.emailVerified === true || data?.alreadyVerified === true) {
          setStatusMessage("Your email is already verified.");
          await onVerified();
          setModalOpen(false);
          return;
        }
        setCooldownSeconds(RESEND_COOLDOWN_SECONDS);
        setStatusMessage("A new 6-digit verification code has been sent to your email.");
      } else {
        const retryHeader = Number(res.headers.get("retry-after"));
        const retryAfter = Number.isFinite(data?.retryAfterSeconds)
          ? Number(data.retryAfterSeconds)
          : Number.isFinite(retryHeader) && retryHeader > 0
          ? retryHeader
          : 0;
        if (res.status === 429 && retryAfter > 0) {
          setCooldownSeconds(Math.ceil(retryAfter));
        }
        setErrorMessage(data?.error || "Could not resend verification code. Please try again.");
      }
    } catch {
      setErrorMessage("Unable to resend verification code right now.");
    } finally {
      setResending(false);
    }
  }

  return (
    <>
      <div
        role="region"
        aria-label="Email verification required"
        style={{
          background: "rgba(212, 168, 71, 0.12)",
          border: "1px solid rgba(212, 168, 71, 0.55)",
          borderRadius: 10,
          padding: "14px 18px",
          marginBottom: 20,
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
        }}
      >
        <div style={{ minWidth: 220, flex: "1 1 280px" }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: "#F5ECD7", marginBottom: 3 }}>
            Verify your email address
          </div>
          <div style={{ fontSize: 12.5, color: "#D1D5DB", lineHeight: 1.45 }}>
            Your account email (<span style={{ color: "#FAF9F7", fontWeight: 600 }}>{email}</span>) is not yet verified. Enter your 6-digit code to confirm ownership.
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            setErrorMessage("");
            setStatusMessage("");
            setModalOpen(true);
          }}
          style={{
            background: "#D4A847",
            color: "#0A1628",
            border: "none",
            borderRadius: 6,
            padding: "9px 16px",
            fontSize: 12.5,
            fontWeight: 700,
            cursor: "pointer",
            whiteSpace: "nowrap",
          }}
        >
          Verify Email
        </button>
      </div>

      {modalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="verify-email-modal-title"
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 9999,
            background: "rgba(6, 12, 22, 0.78)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 16,
          }}
        >
          <div
            style={{
              width: "100%",
              maxWidth: 420,
              background: "#0D1B2E",
              border: "1px solid #2CA8A0",
              borderRadius: 12,
              padding: 24,
              color: "#FAF9F7",
              boxShadow: "0 20px 50px rgba(0,0,0,0.6)",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
              <h2 id="verify-email-modal-title" style={{ fontSize: 18, fontWeight: 700, margin: 0 }}>
                Verify your email
              </h2>
              <button
                type="button"
                aria-label="Close verification modal"
                disabled={verifying || resending}
                onClick={() => setModalOpen(false)}
                style={{
                  background: "transparent",
                  border: "none",
                  color: "#9CA3AF",
                  fontSize: 18,
                  cursor: verifying || resending ? "not-allowed" : "pointer",
                }}
              >
                ✕
              </button>
            </div>

            <p style={{ fontSize: 13, color: "#9CA3AF", lineHeight: 1.5, marginBottom: 16 }}>
              Enter the 6-digit verification code sent to <strong style={{ color: "#FAF9F7" }}>{email}</strong>.
            </p>

            <form onSubmit={handleVerifySubmit}>
              <label
                htmlFor="raksha-email-verif-code"
                style={{ display: "block", fontSize: 12, fontWeight: 600, color: "#D1D5DB", marginBottom: 6 }}
              >
                6-digit verification code
              </label>
              <input
                id="raksha-email-verif-code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                placeholder="000000"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                disabled={verifying || resending}
                style={{
                  width: "100%",
                  background: "#07111E",
                  border: "1px solid #334155",
                  borderRadius: 8,
                  padding: "12px 14px",
                  color: "#FAF9F7",
                  fontSize: 20,
                  letterSpacing: "0.3em",
                  textAlign: "center",
                  fontFamily: "monospace",
                  marginBottom: 12,
                }}
              />

              {errorMessage && (
                <div
                  role="alert"
                  style={{
                    background: "rgba(192, 21, 42, 0.14)",
                    border: "1px solid #C0152A",
                    color: "#FCA5A5",
                    borderRadius: 6,
                    padding: "9px 12px",
                    fontSize: 12.5,
                    marginBottom: 12,
                  }}
                >
                  {errorMessage}
                </div>
              )}

              {statusMessage && (
                <div
                  role="status"
                  style={{
                    background: "rgba(44, 168, 160, 0.14)",
                    border: "1px solid #2CA8A0",
                    color: "#99F6E4",
                    borderRadius: 6,
                    padding: "9px 12px",
                    fontSize: 12.5,
                    marginBottom: 12,
                  }}
                >
                  {statusMessage}
                </div>
              )}

              <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 4 }}>
                <button
                  type="submit"
                  disabled={verifying || resending || code.length !== 6}
                  style={{
                    flex: "1 1 160px",
                    background: verifying || resending || code.length !== 6 ? "#1E293B" : "#2CA8A0",
                    color: verifying || resending || code.length !== 6 ? "#9CA3AF" : "#07111E",
                    border: "none",
                    borderRadius: 8,
                    padding: "10px 14px",
                    fontSize: 13,
                    fontWeight: 700,
                    cursor: verifying || resending || code.length !== 6 ? "not-allowed" : "pointer",
                  }}
                >
                  {verifying ? "Verifying..." : "Verify Code"}
                </button>

                <button
                  type="button"
                  onClick={handleResend}
                  disabled={resending || verifying || cooldownSeconds > 0}
                  style={{
                    flex: "1 1 140px",
                    background: "transparent",
                    border: "1px solid #334155",
                    color: resending || verifying || cooldownSeconds > 0 ? "#6B7280" : "#FAF9F7",
                    borderRadius: 8,
                    padding: "10px 14px",
                    fontSize: 13,
                    fontWeight: 600,
                    cursor: resending || verifying || cooldownSeconds > 0 ? "not-allowed" : "pointer",
                  }}
                >
                  {resending
                    ? "Sending..."
                    : cooldownSeconds > 0
                    ? `Resend (${cooldownSeconds}s)`
                    : "Resend Code"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
