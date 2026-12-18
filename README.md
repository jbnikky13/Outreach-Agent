# Project Bezos

Project Bezos is a Telegram-first B2B lead discovery and contact-form outreach workspace for JFK Marine Services, built with Next.js, Supabase, Telegram and a secured browser worker.

## Primary workflow

1. Configure a target market, country or region, and industry such as marine operators, ship chandlers, vessel managers, offshore companies, ports, terminals and shipyards.
2. Discover individual companies through Google Places, Tavily and supported public company registries.
3. Treat Maps and registry results as candidates until the official company website is independently verified.
4. Inspect official contact, procurement and supplier-registration pages and identify the actual form fields.
5. Prepare a separate editable inquiry for each company. When `GEMINI_API_KEY` is configured, Gemini creates a company-aware message from verified public website context; otherwise the saved default inquiry is used.
6. Review and edit each draft, then send the exact version to the user's private Telegram chat for explicit approval.
7. Submit only supported forms after approval. CAPTCHA, anti-bot, dynamic forms, hidden verification/session fields and unsupported controls remain manual.
8. Record immutable submission snapshots, individual attempts and confirmation evidence. A click alone is never recorded as a successful submission.

## Outreach facts and safeguards

- JFK Marine Services may be described as providing or arranging ship chandelling, vessel supplies, technical marine services, marine documentation and charter support.
- Do not claim vessel ownership, fleet size, certifications, insurance, equipment ownership, contracts, customers or experience unless the user has supplied and verified those facts.
- Google Places results are leads to investigate, not proof of legal registration or official website identity.
- Gemini is optional and its key stays server-side. If unavailable or rate-limited, draft generation falls back to the saved editable message.
- No CAPTCHA or anti-bot bypass, no duplicate approval execution, and no automatic outreach without explicit user approval.

## Architecture

- Telegram bot and Mini App: user interface and approval controls.
- Next.js server routes: authenticated workspace operations and provider orchestration.
- Google Places and Tavily: company discovery and website discovery.
- Public registries: candidate sourcing and jurisdiction-specific evidence.
- Supabase: workspace-isolated companies, editable drafts and immutable submission ledger.
- Cloudflare Browser Worker: constrained browser submission for supported public HTTPS forms.

## Environment

See `.env.example`. Relevant server-only keys include `GOOGLE_MAPS_API_KEY`, `TAVILY_API_KEY`, optional `GEMINI_API_KEY`, Supabase service-role credentials, and the Telegram/Worker secrets. Never expose these in client code or commit their values.

## Development checks

- `npm run typecheck`
- `npm test`
- `npm run build`

Production changes are made from reviewed pull requests on `main`. Do not use a Preview Mini App for user acceptance testing.
