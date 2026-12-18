-- Project Bezos durable human-in-the-loop checkpoints.
-- Additive only: existing submissions and production data are not modified.
create table public.project_bezos_workflow_runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  submission_id uuid references public.company_form_submissions(id) on delete restrict,
  company_research_id uuid references public.company_research(id) on delete restrict,
  stage text not null check (stage in (
    'company_discovery','company_verification','form_inspection','draft_preparation',
    'awaiting_human_review','approved','browser_fill','awaiting_human_intervention',
    'submission_confirmation','completed','rejected','cancelled','failed'
  )),
  status text not null default 'running' check (status in (
    'running','waiting_for_human','queued','completed','rejected','cancelled','failed'
  )),
  checkpoint jsonb not null default '{}'::jsonb,
  pending_reason text,
  decision jsonb,
  decision_by uuid references auth.users(id) on delete set null,
  decision_at timestamptz,
  resume_count integer not null default 0 check (resume_count >= 0),
  version integer not null default 1 check (version > 0),
  idempotency_key text not null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, idempotency_key),
  constraint project_bezos_workflow_wait_reason check (
    status <> 'waiting_for_human' or nullif(trim(pending_reason), '') is not null
  )
);

create index project_bezos_workflow_workspace_status_idx
  on public.project_bezos_workflow_runs(workspace_id, status, updated_at desc);
create index project_bezos_workflow_submission_idx
  on public.project_bezos_workflow_runs(submission_id, updated_at desc)
  where submission_id is not null;

alter table public.project_bezos_workflow_runs enable row level security;
create policy "workspace members read Project Bezos workflow runs"
  on public.project_bezos_workflow_runs for select to authenticated
  using (private.has_workspace_role(workspace_id, array['owner','admin','member','reviewer']));

revoke all on public.project_bezos_workflow_runs from anon, authenticated;
grant select on public.project_bezos_workflow_runs to authenticated;
grant all on public.project_bezos_workflow_runs to service_role;

create or replace function private.guard_project_bezos_workflow_run()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  if new.workspace_id is distinct from old.workspace_id
     or new.submission_id is distinct from old.submission_id
     or new.company_research_id is distinct from old.company_research_id
     or new.idempotency_key is distinct from old.idempotency_key
     or new.created_by is distinct from old.created_by
     or new.created_at is distinct from old.created_at then
    raise exception 'Project Bezos workflow identity is immutable';
  end if;
  if new.version <> old.version + 1 then
    raise exception 'Workflow checkpoint version must increment exactly once';
  end if;
  if old.status in ('completed','rejected','cancelled','failed')
     and new.status is distinct from old.status then
    raise exception 'Terminal workflow runs cannot be reopened';
  end if;
  if old.status = 'waiting_for_human' and new.status = 'queued'
     and (new.decision is null or new.decision_by is null or new.decision_at is null) then
    raise exception 'Resuming a human checkpoint requires an attributable decision';
  end if;
  new.updated_at := now();
  return new;
end;
$function$;

create trigger project_bezos_workflow_runs_guard
before update on public.project_bezos_workflow_runs
for each row execute function private.guard_project_bezos_workflow_run();

comment on table public.project_bezos_workflow_runs is
  'Durable, workspace-scoped Project Bezos workflow checkpoints. Human waits persist in the database; workers must exit and resume from a later event.';
