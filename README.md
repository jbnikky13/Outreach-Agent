# Project Bezos

Project Bezos is a Telegram-first job discovery and application-preparation workspace built with Next.js, Supabase and Telegram.

## Supported workflow

1. A workspace owner invites a candidate. There is no public signup.
2. The candidate signs in to the invited account and links Telegram with a short-lived, single-use code.
3. The candidate maintains a verified profile and job preferences.
4. Project Bezos discovers vacancies from supported public job feeds and matches them against the candidate profile.
5. The candidate reviews vacancy sources and can confirm the employer's official vacancy URL.
6. The system prepares tailored application drafts and likely form answers.
7. The candidate edits, reviews and explicitly approves a specific draft version.
8. Approved drafts can be used to prepare a one-time browser form-fill handoff. The system does not submit applications automatically.

## Safety boundaries

- No mailbox connection is required for the job-search workflow.
- No application is submitted automatically.
- Approval is bound to an exact draft version; editing creates a new version and invalidates prior approval.
- Telegram webhook requests are validated using Telegram's configured secret token.
- Mini App sessions are created only after validating Telegram's signed initialization data and checking workspace membership.
- Candidate data and application records are workspace-scoped through Supabase access controls.

## Environment

See `.env.example` for the Project Bezos runtime configuration. Never commit Supabase service-role keys, Telegram bot tokens, webhook secrets or AI provider keys.

## Development checks

- `npm run typecheck`
- `npm test`
- `npm run build`

The pull-request workflow runs these checks. Production releases are made from reviewed changes on `main`.
