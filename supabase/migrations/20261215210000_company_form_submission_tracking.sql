-- Durable, workspace-scoped record of approved contact-form submissions.
-- This migration is additive: it does not submit forms or change existing task rows.

create table public.company_form_submissions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  contact_form_task_id uuid not null references public.contact_form_tasks(id) on delete cascade,
  company_research_id uuid not null references public.company_research(id) on delete cascade,
  form_url text not null check (form_url ~ '^https://'),
  form_action_url text check (form_action_url is null or form_action_url ~ '^https://'),
  draft_version integer not null default 1 check (draft_version > 0),
  draft_snapshot jsonb not null,
  draft_sha256 text not null check (draft_sha256 ~ '^[0-9a-f]{64}$'),
  status text not null default 'pending_approval'
    check (status in ('pending_approval','approved','queued','submitting','submitted','attempted','failed','manual_required','cancelled')),
  approved_by uuid references auth.users(id) on delete set null,
  approved_at timestamptz,
  approval_channel text check (approval_channel in ('telegram','mini_app')),
  approval_nonce_hash text,
  idempotency_key text not null,
  attempt_count integer not null default 0 check (attempt_count >= 0),
  last_attempt_at timestamptz,
  submitted_at timestamptz,
  confirmation_evidence jsonb,
  last_error_code text,
  last_error_message text,
  worker_job_id text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, idempotency_key),
  unique (workspace_id, contact_form_task_id, draft_sha256)
);

create index company_form_submissions_workspace_status_idx
  on public.company_form_submissions(workspace_id, status, created_at desc);
create index company_form_submissions_task_idx
  on public.company_form_submissions(contact_form_task_id, created_at desc);

create table public.company_form_submission_attempts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  submission_id uuid not null references public.company_form_submissions(id) on delete cascade,
  attempt_no integer not null check (attempt_no > 0),
  status text not null check (status in ('queued','submitting','submitted','attempted','failed','manual_required')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  http_status integer,
  confirmation_evidence jsonb,
  error_code text,
  error_message text,
  worker_job_id text,
  unique (submission_id, attempt_no)
);

create index company_form_submission_attempts_workspace_idx
  on public.company_form_submission_attempts(workspace_id, submission_id, attempt_no desc);

alter table public.company_form_submissions enable row level security;
alter table public.company_form_submission_attempts enable row level security;

create policy "workspace members read form submissions" on public.company_form_submissions
for select to authenticated using (
  private.has_workspace_role(workspace_id, array['owner','admin','member','reviewer'])
);
create policy "workspace members read form submission attempts" on public.company_form_submission_attempts
for select to authenticated using (
  private.has_workspace_role(workspace_id, array['owner','admin','member','reviewer'])
);

-- All writes are performed by trusted server-side handlers after Telegram/Mini App
-- identity checks. Browser clients can only read rows permitted by workspace RLS.
revoke all on public.company_form_submissions, public.company_form_submission_attempts from anon, authenticated;
grant select on public.company_form_submissions, public.company_form_submission_attempts to authenticated;
grant all on public.company_form_submissions, public.company_form_submission_attempts to service_role;

create or replace function private.guard_company_form_submission_evidence()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  if new.workspace_id is distinct from old.workspace_id
     or new.contact_form_task_id is distinct from old.contact_form_task_id
     or new.company_research_id is distinct from old.company_research_id
     or new.form_url is distinct from old.form_url
     or new.form_action_url is distinct from old.form_action_url
     or new.idempotency_key is distinct from old.idempotency_key
     or new.draft_snapshot is distinct from old.draft_snapshot
     or new.draft_sha256 is distinct from old.draft_sha256
     or new.draft_version is distinct from old.draft_version then
    raise exception 'Approved form submission identity and draft snapshot are immutable';
  end if;

  if old.status in ('submitted','cancelled') and new.status is distinct from old.status then
    raise exception 'Completed or cancelled form submissions cannot be reopened';
  end if;

  if new.status = 'submitted' and (
    new.submitted_at is null or new.confirmation_evidence is null
    or new.confirmation_evidence = '{}'::jsonb
  ) then
    raise exception 'A submission can only be marked submitted with timestamp and confirmation evidence';
  end if;

  if new.approved_at is not null and new.approved_by is null then
    raise exception 'Approval actor is required';
  end if;

  new.updated_at := now();
  return new;
end;
$function$;

create trigger company_form_submissions_guard
before update on public.company_form_submissions
for each row execute function private.guard_company_form_submission_evidence();

comment on table public.company_form_submissions is
  'Immutable approved draft snapshots and truthful end-to-end contact-form submission state; success requires recorded confirmation evidence.';
comment on table public.company_form_submission_attempts is
  'Append-only attempt history for company contact-form submissions.';

-- Attempt history is append-only: trusted services may insert an outcome but
-- cannot rewrite or erase evidence after the fact.
create or replace function private.reject_company_form_submission_attempt_mutation()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  raise exception 'Company form submission attempt history is append-only';
end;
$function$;

create trigger company_form_submission_attempts_append_only
before update or delete on public.company_form_submission_attempts
for each row execute function private.reject_company_form_submission_attempt_mutation();
