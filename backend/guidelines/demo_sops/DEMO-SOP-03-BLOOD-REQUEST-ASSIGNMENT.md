# Blood Request Assignment SOP (Synthetic Demonstration Policy)
**Issuing Organization:** RakshAI Academic Demo Organization (`ORG-DEMO-LOCAL` / `SITE-DEMO-01`) — Synthetic Operational Policy Only
**Version:** 1.0
**Publication Date:** 2026-12-13 | **Effective Date:** 2026-12-13
**Category:** Synthetic Demonstration Operational SOP

---

## DEMO-SOP-3.1: C1 Queue Claiming and Ownership (Page 1)
To prevent duplicate outreach, a coordinator claims an active blood request through the C1 assignment endpoint (`POST /api/coordination/requests/[requestId]/assign`). Compare-and-set ownership ensures only one coordinator claims an unassigned request at a time; repeated claims by the same coordinator are idempotent, while claims by another coordinator return `409 Conflict` unless `reassign=true` is explicitly authorized.

*Keywords: C1 assignment, queue claim, coordinator ownership, idempotency, reassignment*

---

## DEMO-SOP-3.2: Terminal Request Guard (Page 2)
Requests in terminal status (`COMPLETED` or `CANCELLED`) cannot be reassigned to a coordinator and return HTTP `400`. In the local academic demo, `POST /api/demo/prepare-walkthrough` resets only `REQ-DEMO-C1C4-001` when replaying a completed demonstration.

*Keywords: terminal status, completed request, demo walkthrough, C1 guard*
