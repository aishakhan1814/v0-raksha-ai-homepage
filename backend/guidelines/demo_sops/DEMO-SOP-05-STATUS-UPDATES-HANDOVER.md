# Request Status Updates and Coordinator Handover SOP (Synthetic Demonstration Policy)
**Issuing Organization:** RakshAI Academic Demo Organization (`ORG-DEMO-LOCAL` / `SITE-DEMO-01`) — Synthetic Operational Policy Only
**Version:** 1.0
**Publication Date:** 2026-12-13 | **Effective Date:** 2026-12-13
**Category:** Synthetic Demonstration Operational SOP

---

## DEMO-SOP-5.1: C1 to C3 Stage Handover and Audit Trail (Page 1)
During a shift handover in `ORG-DEMO-LOCAL` (`SITE-DEMO-01`), the outgoing coordinator verifies the request's current status (`CREATED`, `ACCEPTED_FULFILLED`, or `ESCALATED`), C2 Blood Centre screening/donation events, and C3 Laboratory crossmatch/authorization events. Every stage transition writes an immutable audit event to `coordination_audit_logs`.

*Keywords: coordinator handover, status updates, C2 blood centre, C3 laboratory, audit trail*

---

## DEMO-SOP-5.2: Request Closure Requirements (Page 2)
A coordinator transitions a fulfilled request to `COMPLETED` (`POST /api/coordination/requests/[requestId]/complete`) only after Blood Centre donation recording and Laboratory compatible crossmatch plus unit authorization have been recorded.

*Keywords: request completion, unit authorization, handover checklist, C3 closure*
