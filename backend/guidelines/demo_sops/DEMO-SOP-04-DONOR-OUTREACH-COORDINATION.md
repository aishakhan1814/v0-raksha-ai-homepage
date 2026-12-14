# Donor Outreach Coordination SOP (Synthetic Demonstration Policy)
**Issuing Organization:** RakshAI Academic Demo Organization (`ORG-DEMO-LOCAL` / `SITE-DEMO-01`) — Synthetic Operational Policy Only
**Version:** 1.0
**Publication Date:** 2026-12-13 | **Effective Date:** 2026-12-13
**Category:** Synthetic Demonstration Operational SOP

---

## DEMO-SOP-4.1: Human-Approved Outreach and Notification Safeguards (Page 1)
Automated donor outreach without prior coordinator approval is blocked. Once candidates are approved, `POST /api/coordination/requests/[requestId]/outreach` dispatches notifications using an idempotency key. In academic demo mode, `ENABLE_LIVE_NOTIFICATIONS` remains `false` (using `MockNotificationProvider`) and all demo donors have `consentNotify: false`.

*Keywords: donor outreach, human approval, idempotency key, mock notification, consentNotify*

---

## DEMO-SOP-4.2: Donor Response and Opt-Out Handling (Page 2)
Donor responses (`ACCEPTED`, `DECLINED`, or `DEFER`) update accepted counts and request status (`AWAITING_RESPONSES`, `PARTIALLY_ACCEPTED`, `ACCEPTED_FULFILLED`). Inbound `STOP` opt-out requests are persisted in `donor_opt_outs` so opted-out donors are excluded from future outreach.

*Keywords: donor response, opt-out, STOP compliance, accepted fulfilled*
