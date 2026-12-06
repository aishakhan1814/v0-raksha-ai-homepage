"use client";

import React from "react";

export interface PatientTimelineEvent {
  eventId: string;
  milestone: string;
  label: string;
  description: string;
  timestamp: string;
}

export interface PatientTimelineRequest {
  requestId: string;
  bloodGroup: string;
  hospital: string;
  urgency: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  transfusionScheduledAt?: string;
  events: PatientTimelineEvent[];
}

export function PatientProgressTimeline({
  requests,
  state,
  errorMessage,
}: {
  requests: PatientTimelineRequest[];
  state: "loading" | "ready" | "empty" | "error";
  errorMessage?: string;
}) {
  return (
    <section
      aria-label="Blood request progress timeline"
      style={{
        background: "#0B1626",
        border: "1px solid rgba(44, 168, 160, 0.25)",
        borderRadius: 12,
        padding: "20px 22px",
        marginTop: 22,
      }}
    >
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: 14,
          gap: 12,
          flexWrap: "wrap",
        }}
      >
        <div>
          <div
            style={{
              fontSize: 11,
              textTransform: "uppercase",
              letterSpacing: "0.14em",
              color: "#2CA8A0",
              fontWeight: 700,
            }}
          >
            Request Progress
          </div>
          <h3 style={{ fontSize: 18, fontWeight: 700, color: "#FAF9F7", marginTop: 2 }}>
            Longitudinal Care Timeline
          </h3>
        </div>
      </div>

      {state === "loading" && (
        <p style={{ fontSize: 13.5, color: "#9CA3AF" }}>Loading persisted timeline...</p>
      )}

      {state === "error" && (
        <div
          role="alert"
          style={{
            background: "rgba(192, 21, 42, 0.12)",
            border: "1px solid #C0152A",
            borderRadius: 8,
            padding: "10px 12px",
            fontSize: 13,
            color: "#FCA5A5",
          }}
        >
          {errorMessage || "Unable to load request timeline right now."}
        </div>
      )}

      {state === "empty" && (
        <p style={{ fontSize: 13.5, color: "#9CA3AF" }}>
          No persisted blood request timeline records found yet.
        </p>
      )}

      {state === "ready" && requests.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {requests.map((req) => (
            <div
              key={req.requestId}
              style={{
                background: "#07111E",
                border: "1px solid #1E293B",
                borderRadius: 10,
                padding: "14px 16px",
              }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 8,
                  marginBottom: 12,
                }}
              >
                <div style={{ fontSize: 13.5, fontWeight: 700, color: "#FAF9F7" }}>
                  {req.requestId}
                  {req.bloodGroup ? ` · ${req.bloodGroup}` : ""}
                  {req.hospital ? ` · ${req.hospital}` : ""}
                </div>
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 600,
                    padding: "3px 8px",
                    borderRadius: 999,
                    background: "rgba(44, 168, 160, 0.14)",
                    color: "#99F6E4",
                    border: "1px solid rgba(44, 168, 160, 0.35)",
                  }}
                >
                  {req.status}
                </span>
              </div>

              {req.events.length === 0 ? (
                <p style={{ fontSize: 12.5, color: "#9CA3AF" }}>
                  No milestone events recorded for this request yet.
                </p>
              ) : (
                <ol
                  style={{
                    listStyle: "none",
                    padding: 0,
                    margin: 0,
                    display: "flex",
                    flexDirection: "column",
                    gap: 10,
                  }}
                >
                  {req.events.map((ev) => (
                    <li
                      key={ev.eventId}
                      style={{
                        borderLeft: "2px solid #2CA8A0",
                        paddingLeft: 12,
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          gap: 8,
                          flexWrap: "wrap",
                        }}
                      >
                        <span style={{ fontSize: 13, fontWeight: 600, color: "#FAF9F7" }}>
                          {ev.label}
                        </span>
                        <span
                          style={{
                            fontSize: 11.5,
                            color: "#9CA3AF",
                            fontFamily: "monospace",
                          }}
                        >
                          {ev.timestamp && Number.isFinite(Date.parse(ev.timestamp))
                            ? new Date(ev.timestamp).toLocaleString()
                            : "Timestamp not recorded"}
                        </span>
                      </div>
                      <p style={{ fontSize: 12.5, color: "#CBD5E1", marginTop: 2 }}>
                        {ev.description}
                      </p>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
