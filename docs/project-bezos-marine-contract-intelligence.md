# Project Bezos — Marine Contact Forms and Contract Intelligence

Project Bezos is a marine business-development assistant. Its primary workflow is to discover prospective client companies and prepare tailored contact-form answers for their official websites. A secondary workflow tracks tenders, RFQs, EOIs, vendor registration and subcontract opportunities.

## Primary workflow: company contact forms

1. Search for marine operators, offshore EPCs, vessel operators, ports, terminals, shipyards and marine logistics companies.
2. Save a prospect with its original research source and confirm the official company website and contact/procurement form URL.
3. Maintain a reusable marine business profile on the user's device. Only user-entered facts are used.
4. Prepare an editable contact-form draft with name, business, email, phone, subject, services, operating area and message.
5. Save the draft to the workspace-scoped `contact_form_tasks` table, review/edit the fields, and copy them into the company's form manually.

The contact-form generator inserts explicit placeholders where profile information is missing. It must not invent vessel ownership, fleet size, certifications, insurance, registrations, staff, project history, capacity, client relationships or service availability. Additional capability claims are included only when the user enters them.

The iPhone/Telegram Mini App workflow is copy-and-paste. It does not claim to inspect or auto-fill arbitrary third-party pages in iOS Safari. The user opens the official form, copies each reviewed field from Project Bezos, pastes it into the matching form field and submits it themselves.

## Secondary workflow: contract pipeline

Initial geography: Nigeria and the Gulf of Guinea, with Port Harcourt, Bonny, Onne and Lagos as suggested terms. Geography and service category are editable.

- **Company prospects:** operators, offshore EPC contractors, vessel owners/operators, ports, terminals, shipyards and marine logistics firms.
- **Contract leads:** tender notices, RFQs, EOIs, supplier registration, vessel charter, offshore support, marine logistics and subcontracting.

Search uses the server-side `TAVILY_API_KEY`. Never expose this key through a `NEXT_PUBLIC_` variable or client bundle. Basic search depth is used; searches are user initiated.

## Evidence and qualification

Search results are research leads only. They are not proof that a tender is currently open, that a company is the buyer, or that the user is eligible. Each saved record retains its source URL. Users must verify the buyer, source authenticity, scope, deadlines, location, vendor requirements, insurance/certification, capacity and commercial terms before qualifying a lead.

## Safety

Project Bezos does not automatically submit contact forms, send outreach emails, register vendors, submit bids, make representations about vessel ownership/capacity/certifications, or sign declarations. Contact-form drafts remain editable and require human review and manual submission. Search results and source-page text are treated as untrusted research data.

## Database

Company prospects reuse the workspace-scoped `company_research` table. Contact-form drafts use the existing workspace-scoped `contact_form_tasks` table. Contract leads use `marine_contract_opportunities`, protected by workspace-role RLS policies. Apply and verify migrations in staging before any production release.
