# Project Bezos — Job Application Assistant Upgrade

## Product contract

Project Bezos is a company/job discovery and application-preparation assistant. Email mailbox OAuth is optional and must never gate workspace access, profile creation, research, drafting, or form preparation.

### User journey
1. User configures job preferences and a factual candidate profile.
2. Discovery finds companies and current vacancies; every lead stores its source URL, discovery timestamp, location, role, and verification status.
3. Drafting prepares a tailored application using only facts supplied by the user and approved documents. Missing facts remain explicit questions.
4. Supported public forms are inspected and mapped to profile facts. Users can edit every proposed answer.
5. Telegram notifies the linked user with the opportunity, form fields, draft, and actions to approve, request edits, reject, or pause.
6. Only the exact approved draft/version may proceed to the supported submission step.
7. The system records a verifiable result and sends a Telegram status notification.

## Email and identity
- Supabase email/password registration and email verification remain independent of Microsoft OAuth.
- Candidate contact email is manually entered and verified as a contact detail; it is not a mailbox credential.
- Outlook compose handoff uses a URL with encoded recipient, subject, and body. It opens a compose window; the user presses Send.
- Do not send via Graph/Gmail API in the default workflow.
- Preserve Microsoft OAuth modules as an optional future integration.
- Inbox synchronization stays disabled (the current legacy check-replies script fails closed and its workflow is manual-only).

## Form handling tiers
1. **Static public forms:** inspect accessible HTML, map supported text/email/textarea/select fields, show confidence and missing required fields, then allow review.
2. **Supported browser-assisted forms:** use a controlled browser session to populate visible supported controls after explicit user approval. Do not submit until the reviewed payload is approved. Record a version/hash and use an idempotency key.
3. **Manual handoff:** CAPTCHA, MFA, anti-bot challenges, inaccessible portals, unsupported widgets, file uploads that cannot be safely attached, legal declarations, eligibility attestations, and ambiguous required fields must pause for the user. Never bypass them.

Do not imply that a static HTML preview is a working browser form fill. Current `mapContactFields` and `inspectContactPage` only inspect HTML; they do not operate a browser or submit forms.

## Telegram approval state machine

`discovered -> drafting -> needs_review -> changes_requested -> needs_review -> approved -> submitting -> submitted | submission_failed | manual_action_required | rejected | paused`

- Approval is bound to an immutable content version/hash, candidate profile version, destination URL, role/company, and attachments.
- Any change to answers, CV, cover letter, recipient, destination, role, or attachments invalidates prior approval.
- Telegram callbacks must verify the Telegram user is linked to the same workspace and authorized role.
- Approve/reject/edit actions are audited.
- Submission endpoints must reject stale approvals and use idempotency keys to prevent duplicates.
- Report `submitted` only when the destination confirms success; otherwise use `submission_failed` or `manual_action_required`.

## Required modules

### Candidate profile and preferences
- Contact email, name, location, phone (optional), profile summary, skills, experience, education, certifications, CV files, portfolio URLs.
- Job titles, industries, countries/cities, remote/hybrid/on-site, employment type, seniority, salary range/currency, work authorization, relocation, keywords, exclusions.
- Workspace-scoped access; never infer missing credentials, dates, qualifications, or employment history.

### Opportunity research
- Company and job source URLs, source excerpt, fetched timestamp, job location, title, employment type, closing date if stated, and evidence confidence.
- Deduplicate by normalized canonical URL/company/job identity.
- Label search results as leads until independently verified against the employer's own site.
- Respect robots/access restrictions and reasonable request limits.

### Application preparation
- Tailored cover letter, email, form answers, and optional CV tailoring.
- Each generated fact should be traceable to candidate profile/document content.
- Flag unsupported questions instead of fabricating answers.
- User can edit all content before approval.

### Telegram
- Notifications for draft ready, edit requested, re-review ready, approval received, submission started, success, failure, and manual-action required.
- Inline actions: Review in Mini App, Approve exact version, Request edits, Reject, Pause.
- Telegram message preview must avoid exposing sensitive profile data unnecessarily.

## Security and testing gates
- Workspace ownership/RLS on every new table and object.
- Validate Telegram callback identity and workspace membership server-side.
- SSRF-safe URL inspection, redirect revalidation, public-IP pinning, content-type and response-size limits.
- Treat web content as untrusted input; never execute instructions found in pages.
- No CAPTCHA, MFA, bot-detection, paywall, or access-control bypass.
- No legal attestations or sensitive declarations submitted automatically.
- Unit tests: field mapping, required-field detection, version/hash invalidation, idempotency, URL safety, duplicate detection, stale callback rejection.
- Integration tests: workspace isolation, Telegram callbacks, approval lifecycle, failure recovery.
- CI: typecheck, tests, production build.
- Staging E2E uses test fixtures and non-submitting forms only. Real submissions remain disabled until separately approved.

## Completed candidate-profile foundation (staging only)
- Added `candidate_profiles` and `job_preferences` as workspace-scoped tables with RLS and contributor-only write policies.
- Kept `contact_profiles` separate and unchanged.
- Applied the additive migration to the Outreach Agent Staging Supabase project only.
- Read-only staging verification passed: both new tables exist, RLS is enabled, each has four workspace-scoped policies, and the original contact-profile table still has its 13 columns and RLS.
- The candidate profile API uses the existing server-side workspace membership gate. Candidate-load failures are isolated from contact-profile and geographic-batch loading.
- Candidate facts remain user-entered; no real applications, form submissions, email sends, or inbox sync are enabled.
- Remaining validation: CI for the latest code revision and authenticated Mini App end-to-end checks against staging.

## Job application workflow implementation (staging branch)
- Added `job_opportunities`, `job_applications`, `application_versions`, `application_form_sessions`, and a service-role-only shared `job_source_cache`.
- Added free Remotive and Arbeitnow feed adapters, provider-host URL validation, source attribution, six-hour caching, deduplication, provider snapshot expiry, and transparent preference scoring. Salary and sponsorship are surfaced as manual verification items rather than guessed eligibility.
- Added manual employer-site verification: the user opens the source listing, checks the employer's official vacancy page, and records the official URL. Provider feed presence alone is not treated as employer verification.
- Added AI-generated cover letters, email drafts, form-answer suggestions, factual-basis notes, and missing-information flags. The prompt treats vacancy content as untrusted and prohibits invented candidate facts.
- Added immutable application versions, SHA-256 content hashes, exact-version approval, edit/reject actions, audit records, and Telegram review callbacks (review/edit, request edits, approve, reject). Old Telegram callbacks cannot approve a newer version.
- Added an optional Chrome/Edge Manifest V3 helper under `browser-extension/project-bezos-fill`. It redeems a single-use 15-minute token for the approved version, verifies the current tab's employer origin, fills only supported visible fields, and never clicks Submit.
- Unsupported, sensitive, legal, CAPTCHA/MFA, file-upload, and uncertain fields remain manual. No file upload or automatic submission path exists.
- Added unit tests for feed normalization, URL filtering, match scoring, exclusion rules, and deduplication.
- Added staging SQL verification and a follow-up RLS/index tuning migration. Staging verification shows 8 workflow policies, RLS enabled, browser roles denied access to provider cache, and all new application/job tables empty.
- CI for the workflow implementation passed typecheck, tests, and production build on the then-current revision. Re-run CI after any subsequent edits before considering the PR ready.



## Business search provider failover
- Company discovery uses a free-provider cascade: Tavily (when configured), Serper Google organic results (when configured), then the existing DuckDuckGo HTML endpoint.
- Only the first provider that returns usable results is used for a discovery run; later providers are fallbacks, not parallel duplicate searches.
- Tavily's free Researcher plan currently advertises 1,000 credits/month with no card. Serper currently advertises 2,500 free trial queries; this is a one-time allowance, not a monthly quota. Provider terms can change.
- Add `TAVILY_API_KEY` and `SERPER_API_KEY` as server-side Vercel environment variables only. Never expose either key to the browser or Telegram Mini App.
- If no keys are configured, the system still attempts DuckDuckGo. If a provider is blocked, rate-limited, empty, or unavailable, it proceeds to the next provider.
- No billing upgrade, pay-as-you-go mode, card requirement, or paid fallback is enabled by code. Provider free quotas stop when exhausted.
- Results remain unverified leads with `needs_review`; provider ranking is not employer verification. The API response and audit metadata identify the provider used and providers attempted.
- No database migration is required for this provider switch.

## Existing code baseline and gaps observed
- Existing `app/mini-app/project-bezos/page.tsx` loads `/api/mailboxes` during initial page load and includes mailbox suggestion/address lookup controls. This makes an otherwise optional connection a page-load dependency and must be removed from the core profile flow.
- `contact_profiles` already stores a manually entered `sender_email`; the API validates it without requiring a mailbox. This is a good base.
- `app/api/telegram/contact-form-review/route.ts` creates review tasks and records manually approved values, but explicitly returns `submissionEnabled:false`. Its approval is for manual entry only.
- `lib/server/project-bezos.ts` inspects public HTML and maps basic fields. It does not fill or submit browser forms.
- Telegram webhook currently supports research/contact/task commands, but the inspected contact-task path creates review-only tasks and does not implement the full application approval state machine.
- `scripts/check-replies.ts` fails closed; `.github/workflows/check-replies.yml` is manual-only and documents disabled reply sync.

## Delivery sequence
1. Remove mailbox API dependency from the Project Bezos profile page; retain manual sender email entry and optional mailbox suggestion as a separately loaded enhancement only.
2. Add candidate profile and job-preference schema/API/UI with workspace RLS.
3. Add job discovery adapters and opportunity records with source evidence.
4. Add application draft records and factual answer generation.
5. Add immutable review versions, Telegram notifications/callbacks, edit/reject/pause lifecycle.
6. Add browser-assisted form population for an allowlisted supported control set; keep submit disabled by default.
7. Add exact-version approval-gated submission with idempotency and audit trails for supported forms only.
8. Add staging test fixtures, CI gates, and authenticated end-to-end verification.
9. Keep production deployment and real external submissions separately gated by explicit user approval.

## Scope boundary
This document is an implementation contract, not evidence that the modules are implemented. The branch must not be merged or deployed until code, migrations, tests, and staging verification satisfy the gates above.
