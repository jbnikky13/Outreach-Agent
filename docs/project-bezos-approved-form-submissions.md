# Project Bezos: approved contact-form submission workflow

## User-facing flow

1. Discover candidate companies, then verify each company from its official website and available registry evidence.
2. Inspect the official contact/supplier form and its actual fields. Keep CAPTCHA, anti-bot, dynamic/session-dependent, upload, and unsupported forms in the manual queue.
3. Generate a separate editable draft for each company from the saved workspace profile.
4. Send the exact draft and target form to the linked Telegram user. The approval action must say **Approve & Submit** and identify the company and form URL.
5. Bind approval to an immutable draft snapshot and SHA-256 hash. Any edit creates a new version and requires a fresh approval.
6. A trusted browser worker may fill and submit only supported public forms after checking the approval, workspace, form origin, draft hash, and idempotency key.
7. Record the worker result. Only mark `submitted` when a real confirmation page, receipt/reference, or equivalent response evidence is captured. A click or HTTP request alone is only `attempted`.
8. Keep a workspace-scoped history of every attempt. Never silently retry an ambiguous attempt; require reconciliation or fresh user approval to avoid duplicate enquiries.

## Telegram-first controls

The Telegram bot is the primary control surface. It should support:
- Review draft and target form
- Edit draft (opens the Mini App editor)
- Approve & Submit (explicitly authorizes one immutable draft to one form)
- Cancel
- /submissions (recent status/history)

The Mini App remains an optional editor and history view. Both interfaces must use the same workspace-scoped records.

## Browser execution boundary

The current Vercel webhook is a Node.js route and the existing browser extension only fills supported controls; it does not submit forms and is not available on iPhone Safari. A server-side browser runtime is therefore a separate deployment prerequisite. Do not claim end-to-end auto-submit is live until a worker has been deployed, authenticated, tested against controlled fixtures, and configured.

The worker must:
- Accept only a short-lived, signed, single-use job from the application backend.
- Resolve and validate public HTTPS hosts and redirects; block private, loopback, link-local, and metadata IP ranges at every navigation/request boundary.
- Never bypass CAPTCHA, MFA, consent, anti-bot controls, or access restrictions.
- Never submit hidden legal attestations, payment fields, credentials, or file uploads.
- Check the approved content hash and form origin immediately before submit.
- Use idempotency/claim locking to prevent concurrent duplicate attempts.
- Return structured evidence; do not return success merely because a submit button was clicked.

## Status meanings

- `pending_approval`: editable draft exists; no submission permission.
- `approved`: exact draft approved; awaiting dispatch.
- `queued` / `submitting`: worker accepted / is processing the approved job.
- `submitted`: confirmation evidence recorded.
- `attempted`: request may have reached the site, but confirmation is inconclusive; do not retry automatically.
- `failed`: worker or form rejected the attempt before successful submission.
- `manual_required`: CAPTCHA, anti-bot, dynamic/session, unsupported field, or human action is required.
- `cancelled`: user cancelled before completion.

## Rollout gates

- Apply the additive migration to staging first; production data must remain untouched until separately approved.
- Implement Telegram callback authorization and a read-only /submissions command.
- Deploy and secure the browser worker separately; no secrets in client code or Telegram callback data.
- Test supported forms against local/controlled fixtures, including success confirmation, rejection, timeout-after-submit, duplicate callbacks, stale approvals, workspace isolation, and CAPTCHA/manual fallback.
- Verify CI, preview deployment, and Telegram tests before any production rollout.
