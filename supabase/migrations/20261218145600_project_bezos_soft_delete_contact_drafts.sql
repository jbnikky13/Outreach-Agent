-- Keep immutable submission records while allowing users to remove drafts from their workspace view.
alter table public.contact_form_tasks
  add column if not exists deleted_at timestamptz;

create index if not exists contact_form_tasks_workspace_active_created_idx
  on public.contact_form_tasks(workspace_id, created_at desc)
  where deleted_at is null;

comment on column public.contact_form_tasks.deleted_at is
  'Soft-delete timestamp. Submission and audit history remains intact.';
