-- Project Bezos: job discovery, immutable application versions, and one-time form-fill handoffs.
-- Additive workspace-scoped schema. Apply to staging only; never enable automatic form submission.

create table public.job_opportunities (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  source_key text not null,
  source_name text not null,
  source_job_id text not null,
  title text not null,
  company_name text not null,
  location text,
  remote boolean not null default false,
  employment_type text,
  industry text,
  salary_text text,
  description text not null default '',
  source_url text not null,
  application_url text,
  published_at timestamptz,
  fetched_at timestamptz not null default now(),
  provider_active boolean not null default true,
  verification_status text not null default 'provider_active'
    check (verification_status in ('provider_active','employer_verified','needs_manual_check','expired')),
  match_score smallint not null default 0 check (match_score between 0 and 100),
  match_reasons text[] not null default '{}',
  match_status text not null default 'review' check (match_status in ('matched','review','excluded')),
  dedupe_key text not null,
  raw_data jsonb not null default '{}'::jsonb,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint job_opportunities_title_length check (char_length(title) between 1 and 300),
  constraint job_opportunities_company_length check (char_length(company_name) between 1 and 240),
  constraint job_opportunities_source_url_https check (source_url ~ '^https://'),
  constraint job_opportunities_application_url_https check (application_url is null or application_url ~ '^https://')
);
create unique index job_opportunities_dedupe_idx on public.job_opportunities(workspace_id, dedupe_key);
create index job_opportunities_workspace_match_idx on public.job_opportunities(workspace_id, match_status, match_score desc, fetched_at desc);

create table public.job_applications (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  opportunity_id uuid not null references public.job_opportunities(id) on delete restrict,
  candidate_profile_id uuid not null references public.candidate_profiles(id) on delete restrict,
  status text not null default 'needs_review'
    check (status in ('draft','needs_review','changes_requested','approved','rejected','manual_action_required','submitted','submission_failed')),
  current_version integer not null default 1 check (current_version > 0),
  approved_version_id uuid,
  approved_version_hash text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(workspace_id, opportunity_id, candidate_profile_id)
);

create table public.application_versions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  application_id uuid not null references public.job_applications(id) on delete cascade,
  version_no integer not null check (version_no > 0),
  content jsonb not null,
  content_hash text not null,
  status text not null default 'needs_review'
    check (status in ('draft','needs_review','approved','rejected','superseded')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  approved_by uuid references auth.users(id) on delete set null,
  approved_at timestamptz,
  unique(application_id, version_no),
  unique(application_id, content_hash)
);
alter table public.job_applications
  add constraint job_applications_approved_version_fk
  foreign key (approved_version_id) references public.application_versions(id) on delete set null;

create table public.application_form_sessions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  application_id uuid not null references public.job_applications(id) on delete cascade,
  version_id uuid not null references public.application_versions(id) on delete cascade,
  target_url text not null check (target_url ~ '^https://'),
  token_hash text not null unique,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index application_versions_workspace_idx on public.application_versions(workspace_id, application_id, version_no desc);
create index application_form_sessions_workspace_idx on public.application_form_sessions(workspace_id, application_id, expires_at desc);

alter table public.job_opportunities enable row level security;
alter table public.job_applications enable row level security;
alter table public.application_versions enable row level security;
alter table public.application_form_sessions enable row level security;

create policy "workspace members read job opportunities" on public.job_opportunities
for select to authenticated using (private.has_workspace_role(workspace_id, array['owner','admin','member','reviewer']));
create policy "workspace contributors manage job opportunities" on public.job_opportunities
for all to authenticated using (private.has_workspace_role(workspace_id, array['owner','admin','member']))
with check (private.has_workspace_role(workspace_id, array['owner','admin','member']));

create policy "workspace members read job applications" on public.job_applications
for select to authenticated using (private.has_workspace_role(workspace_id, array['owner','admin','member','reviewer']));
create policy "workspace contributors manage job applications" on public.job_applications
for all to authenticated using (private.has_workspace_role(workspace_id, array['owner','admin','member']))
with check (private.has_workspace_role(workspace_id, array['owner','admin','member']));

create policy "workspace members read application versions" on public.application_versions
for select to authenticated using (private.has_workspace_role(workspace_id, array['owner','admin','member','reviewer']));
create policy "workspace contributors manage application versions" on public.application_versions
for all to authenticated using (private.has_workspace_role(workspace_id, array['owner','admin','member']))
with check (private.has_workspace_role(workspace_id, array['owner','admin','member']));

create policy "workspace members read application form sessions" on public.application_form_sessions
for select to authenticated using (private.has_workspace_role(workspace_id, array['owner','admin','member','reviewer']));
create policy "workspace contributors manage application form sessions" on public.application_form_sessions
for all to authenticated using (private.has_workspace_role(workspace_id, array['owner','admin','member']))
with check (private.has_workspace_role(workspace_id, array['owner','admin','member']));

grant select, insert, update, delete on public.job_opportunities, public.job_applications, public.application_versions, public.application_form_sessions to authenticated;
grant all on public.job_opportunities, public.job_applications, public.application_versions, public.application_form_sessions to service_role;
revoke all on public.job_opportunities, public.job_applications, public.application_versions, public.application_form_sessions from anon;

-- Shared provider cache keeps the free Remotive feed to at most one fetch per six hours.
create table public.job_source_cache (
  provider_key text primary key,
  payload jsonb not null,
  fetched_at timestamptz not null default now()
);
alter table public.job_source_cache enable row level security;
revoke all on public.job_source_cache from anon, authenticated;
grant all on public.job_source_cache to service_role;

-- Atomic exact-version approval: a stale Telegram button cannot approve a newer draft.
create or replace function public.approve_job_application_version(
  p_application_id uuid,
  p_version_id uuid,
  p_content_hash text,
  p_actor_id uuid
) returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_app public.job_applications%rowtype;
  v_version public.application_versions%rowtype;
begin
  select * into v_app
  from public.job_applications
  where id = p_application_id
  for update;
  if not found or v_app.status not in ('needs_review','changes_requested') then
    return false;
  end if;

  select * into v_version
  from public.application_versions
  where id = p_version_id
    and application_id = p_application_id
    and workspace_id = v_app.workspace_id
  for update;
  if not found
    or v_version.version_no <> v_app.current_version
    or v_version.content_hash <> p_content_hash
    or v_version.status not in ('needs_review','draft') then
    return false;
  end if;

  update public.application_versions
  set status = 'approved', approved_by = p_actor_id, approved_at = now()
  where id = p_version_id;

  update public.job_applications
  set status = 'approved', approved_version_id = p_version_id,
      approved_version_hash = p_content_hash, updated_at = now()
  where id = p_application_id;
  return true;
end;
$$;
revoke all on function public.approve_job_application_version(uuid,uuid,text,uuid) from public, anon, authenticated;
grant execute on function public.approve_job_application_version(uuid,uuid,text,uuid) to service_role;
