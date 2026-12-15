-- Project Bezos registry-first candidate queue.
-- Existing company, workspace, profile and draft rows are not modified or deleted.
create table if not exists public.project_bezos_company_candidates (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  source text not null check (source in ('opencorporates','cac_vas','manual')),
  jurisdiction_code text not null,
  registration_number text not null,
  company_name text not null,
  company_status text,
  company_type text,
  registered_location text,
  registry_url text,
  status text not null default 'pending'
    check (status in ('pending','processing','verified','draft_created','contact_found','no_contact_form','rejected','failed')),
  official_website text,
  rejection_reason text,
  last_error text,
  verification_evidence jsonb not null default '{}'::jsonb,
  attempts integer not null default 0 check (attempts >= 0),
  processed_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint project_bezos_candidate_name_length check (char_length(company_name) between 2 and 240),
  constraint project_bezos_candidate_registration_length check (char_length(registration_number) between 1 and 100)
);

create unique index if not exists project_bezos_candidate_registry_identity_idx
  on public.project_bezos_company_candidates(workspace_id, source, jurisdiction_code, registration_number);
create index if not exists project_bezos_candidate_queue_idx
  on public.project_bezos_company_candidates(workspace_id, status, created_at);
create index if not exists project_bezos_candidate_stats_idx
  on public.project_bezos_company_candidates(workspace_id, status, rejection_reason);

alter table public.project_bezos_company_candidates enable row level security;
revoke all on public.project_bezos_company_candidates from anon, authenticated;
grant all on public.project_bezos_company_candidates to service_role;

comment on table public.project_bezos_company_candidates is
  'Workspace-isolated registry candidates. Candidate records remain separate from verified company_research records until official-site verification passes.';
