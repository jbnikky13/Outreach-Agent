-- PROJECT BEZOS: candidate facts and job-search preferences.
-- Additive only. Does not alter contact_profiles or geo_target_batches.
-- Apply to staging only after migration review; never run on production as part of this PR.

create table public.candidate_profiles (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null unique references public.workspaces(id) on delete cascade,
  full_name text not null default '',
  professional_title text not null default '',
  email text not null default '',
  phone text not null default '',
  location text not null default '',
  professional_summary text not null default '',
  skills text[] not null default '{}',
  work_history jsonb not null default '[]'::jsonb,
  education jsonb not null default '[]'::jsonb,
  certifications text[] not null default '{}',
  portfolio_url text not null default '',
  linkedin_url text not null default '',
  github_url text not null default '',
  work_authorization text not null default '',
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint candidate_full_name_length check (char_length(full_name) <= 160),
  constraint candidate_title_length check (char_length(professional_title) <= 200),
  constraint candidate_email_length check (char_length(email) <= 320),
  constraint candidate_phone_length check (char_length(phone) <= 80),
  constraint candidate_location_length check (char_length(location) <= 200),
  constraint candidate_summary_length check (char_length(professional_summary) <= 5000),
  constraint candidate_work_history_array check (case when jsonb_typeof(work_history) = 'array' then jsonb_array_length(work_history) <= 30 else false end),
  constraint candidate_education_array check (case when jsonb_typeof(education) = 'array' then jsonb_array_length(education) <= 20 else false end),
  constraint candidate_work_auth_length check (char_length(work_authorization) <= 500)
);
create index candidate_profiles_workspace_idx on public.candidate_profiles(workspace_id);

create table public.job_preferences (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null unique references public.workspaces(id) on delete cascade,
  target_titles text[] not null default '{}',
  industries text[] not null default '{}',
  preferred_locations text[] not null default '{}',
  work_modes text[] not null default '{}',
  employment_types text[] not null default '{}',
  salary_min numeric(14,2),
  salary_currency text not null default 'USD',
  remote_only boolean not null default false,
  sponsorship_required boolean not null default false,
  exclude_keywords text[] not null default '{}',
  preferred_sources text[] not null default '{}',
  notes text not null default '',
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint job_preferences_salary_nonnegative check (salary_min is null or salary_min >= 0),
  constraint job_preferences_currency check (salary_currency ~ '^[A-Z]{3}$'),
  constraint job_preferences_notes_length check (char_length(notes) <= 3000)
);
create index job_preferences_workspace_idx on public.job_preferences(workspace_id);

alter table public.candidate_profiles enable row level security;
alter table public.job_preferences enable row level security;

create policy "workspace members read candidate profiles" on public.candidate_profiles
for select to authenticated using (
  private.has_workspace_role(workspace_id, array['owner','admin','member','reviewer'])
);
create policy "workspace contributors insert candidate profiles" on public.candidate_profiles
for insert to authenticated with check (
  private.has_workspace_role(workspace_id, array['owner','admin','member'])
);
create policy "workspace contributors update candidate profiles" on public.candidate_profiles
for update to authenticated
using (private.has_workspace_role(workspace_id, array['owner','admin','member']))
with check (private.has_workspace_role(workspace_id, array['owner','admin','member']));
create policy "workspace contributors delete candidate profiles" on public.candidate_profiles
for delete to authenticated using (
  private.has_workspace_role(workspace_id, array['owner','admin','member'])
);

create policy "workspace members read job preferences" on public.job_preferences
for select to authenticated using (
  private.has_workspace_role(workspace_id, array['owner','admin','member','reviewer'])
);
create policy "workspace contributors insert job preferences" on public.job_preferences
for insert to authenticated with check (
  private.has_workspace_role(workspace_id, array['owner','admin','member'])
);
create policy "workspace contributors update job preferences" on public.job_preferences
for update to authenticated
using (private.has_workspace_role(workspace_id, array['owner','admin','member']))
with check (private.has_workspace_role(workspace_id, array['owner','admin','member']));
create policy "workspace contributors delete job preferences" on public.job_preferences
for delete to authenticated using (
  private.has_workspace_role(workspace_id, array['owner','admin','member'])
);

grant select, insert, update, delete on public.candidate_profiles, public.job_preferences to authenticated;
grant all on public.candidate_profiles, public.job_preferences to service_role;
revoke all on public.candidate_profiles, public.job_preferences from anon;
