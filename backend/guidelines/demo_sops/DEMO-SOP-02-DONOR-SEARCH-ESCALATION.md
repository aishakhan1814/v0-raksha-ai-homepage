# Donor Search and Escalation Workflow SOP (Synthetic Demonstration Policy)
**Issuing Organization:** RakshAI Academic Demo Organization (`ORG-DEMO-LOCAL` / `SITE-DEMO-01`) — Synthetic Operational Policy Only
**Version:** 1.0
**Publication Date:** 2026-12-13 | **Effective Date:** 2026-12-13
**Category:** Synthetic Demonstration Operational SOP

---

## DEMO-SOP-2.1: Deterministic Matching and Candidate Review (Page 1)
When a coordinator triggers candidate matching (`POST /api/coordination/requests/[requestId]/matches`), deterministic clinical filters run before any assistive ranking is applied. Coordinators must review the generated primary and backup donor tiers (`CANDIDATE_REVIEW`) and explicitly approve candidates (`APPROVE`) before outreach can be dispatched.

*Keywords: donor search, candidate review, primary tier, backup tier, matching workflow*

---

## DEMO-SOP-2.2: SLA Expiry and Backup Escalation (Page 2)
If primary donor outreach expires without sufficient confirmations or a screened donor is deferred (`FAILED` screening or incompatible crossmatch), RakshAI transitions or escalates the request (`ESCALATED`) and promotes eligible backup-tier donors (`POST /api/coordination/requests/[requestId]/promote`) for coordinator follow-up.

*Keywords: escalation workflow, backup donor promotion, SLA deadline, deferral*
