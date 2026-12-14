-- Project Bezos marine contract intelligence: workspace-scoped opportunity pipeline.
create table if not exists public.marine_contract_opportunities (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  company_research_id uuid references public.company_research(id) on delete set null,
  company_name text not null,
  title text not null,
  service_category text not null default 'Marine services',
  contract_type text not null default 'unknown'
    check (contract_type in ('tender','rfq','eoi','vendor_registration','subcontract','partnership','direct_outreach','unknown')),
  location text,
  summary text,
  source_url text not null,
  source_domain text,
  published_at timestamptz,
  deadline_at timestamptz,
  status text not null default 'new'
    check (status in ('new','monitoring','qualified','not_qualified','proposal_preparing','submitted','won','lost','closed')),
  qualification_notes text,
  evidence jsonb not null default '{}'::jsonb,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint marine_contract_source_https check (source_url ~ '^https://')
);
create index if not exists marine_contract_workspace_status_idx
  on public.marine_contract_opportunities(workspace_id, status, created_at desc);
create index if not exists marine_contract_company_idx
  on public.marine_contract_opportunities(workspace_id, company_name);
create unique index if not exists marine_contract_source_unique_idx
  on public.marine_contract_opportunities(workspace_id, source_url);

alter table public.marine_contract_opportunities enable row level security;
create policy "workspace members read marine contracts" on public.marine_contract_opportunities
for select to authenticated using (
  private.has_workspace_role(workspace_id, array['owner','admin','member','reviewer'])
);
create policy "workspace contributors insert marine contracts" on public.marine_contract_opportunities
for insert to authenticated with check (
  private.has_workspace_role(workspace_id, array['owner','admin','member'])
);
create policy "workspace contributors update marine contracts" on public.marine_contract_opportunities
for update to authenticated using (
  private.has_workspace_role(workspace_id, array['owner','admin','member'])
) with check (
  private.has_workspace_role(workspace_id, array['owner','admin','member'])
);
create policy "workspace admins delete marine contracts" on public.marine_contract_opportunities
for delete to authenticated using (
  private.has_workspace_role(workspace_id, array['owner','admin'])
);
grant select, insert, update, delete on public.marine_contract_opportunities to authenticated;
grant all on public.marine_contract_opportunities to service_role;
revoke all on public.marine_contract_opportunities from anon;
