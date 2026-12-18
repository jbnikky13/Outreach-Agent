-- Permit one immutable terminal outcome update for each submission attempt.
-- Attempt identity and terminal evidence remain protected; DELETE is never permitted.
create or replace function private.reject_company_form_submission_attempt_mutation()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  if tg_op = 'DELETE' then
    raise exception 'Company form submission attempt history cannot be deleted';
  end if;

  if new.id is distinct from old.id
     or new.workspace_id is distinct from old.workspace_id
     or new.submission_id is distinct from old.submission_id
     or new.attempt_no is distinct from old.attempt_no
     or new.started_at is distinct from old.started_at
     or new.worker_job_id is distinct from old.worker_job_id then
    raise exception 'Company form submission attempt identity is immutable';
  end if;

  if old.status not in ('queued','submitting') then
    raise exception 'A finalized submission attempt cannot be changed';
  end if;

  if new.status not in ('submitted','attempted','failed','manual_required') or new.finished_at is null then
    raise exception 'A submission attempt may only transition once to a finalized outcome';
  end if;

  return new;
end;
$function$;

comment on table public.company_form_submission_attempts is
  'Submission attempt identity is immutable; each queued attempt may receive one terminal outcome update and cannot be changed or deleted afterward.';
