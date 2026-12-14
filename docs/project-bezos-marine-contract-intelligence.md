# Project Bezos — Marine Contract Intelligence

Project Bezos is now a marine business-development workspace, not a job-seeker application workflow.

## Primary use

Discover companies that may buy, subcontract or partner for marine services, then identify procurement opportunities and maintain an evidence-backed contract pipeline.

Initial geography: Nigeria and the Gulf of Guinea, with Port Harcourt, Bonny, Onne and Lagos included as suggested search terms. The geography and service category remain editable.

## Discovery modes

- **Company prospects:** operators, offshore EPC contractors, vessel owners/operators, ports, terminals, shipyards and marine logistics companies. Prioritize official company websites and supplier/procurement pages.
- **Tenders and contracts:** tender notices, RFQs, EOIs, supplier registration, vessel charter, offshore support, marine logistics and subcontracting opportunities.

Search uses the server-side `TAVILY_API_KEY` variable. Never expose this key through a `NEXT_PUBLIC_` variable or client bundle. Basic search depth is used to limit cost; searches are user initiated.

## Evidence and qualification

Search results are research leads only. They are not proof that a tender is currently open, that a company is the buyer, or that the user is eligible. Each saved record retains its source URL. Users must verify the buyer, source authenticity, scope, deadlines, location, vendor requirements, insurance/certification, capacity and commercial terms before qualifying a lead.

The contract pipeline statuses are: new, monitoring, qualified, not qualified, proposal preparing, submitted, won, lost and closed.

## Safety

Project Bezos does not automatically submit tenders, register vendors, send outreach emails, make representations about vessel ownership/capacity/certifications, or sign declarations. Proposal and outreach automation must remain draft-only until the user explicitly reviews and approves the content.

## Database

Company prospects reuse the existing workspace-scoped `company_research` table. Contract leads use `marine_contract_opportunities`, protected by workspace-role RLS policies. Apply the new migration to staging and verify the table/policies before any production release.
