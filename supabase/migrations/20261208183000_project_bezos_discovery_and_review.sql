-- PROJECT BEZOS phase 2: discovery provenance and explicit form-review approval metadata.
alter table public.company_research
  add column if not exists geo_target_batch_id uuid references public.geo_target_batches(id) on delete set null,
  add column if not exists normalized_domain text,
  add column if not exists last_discovered_at timestamptz;
create index if not exists company_research_batch_idx
  on public.company_research(workspace_id, geo_target_batch_id, created_at desc);
create index if not exists company_research_domain_idx
  on public.company_research(workspace_id, normalized_domain);

alter table public.contact_form_tasks
  add column if not exists contact_profile_id uuid references public.contact_profiles(id) on delete set null,
  add column if not exists approval_token_hash text,
  add column if not exists idempotency_key text,
  add column if not exists approved_values jsonb not null default '{}'::jsonb,
  add column if not exists reviewed_by uuid references auth.users(id) on delete set null,
  add column if not exists reviewed_at timestamptz,
  add column if not exists form_fields jsonb not null default '[]'::jsonb;
create unique index if not exists contact_form_tasks_idempotency_idx
  on public.contact_form_tasks(workspace_id, idempotency_key)
  where idempotency_key is not null;
