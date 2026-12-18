-- Hide removed prospects without deleting company records or related contact/submission history.
alter table public.company_research
  add column if not exists deleted_at timestamptz;

create index if not exists company_research_workspace_active_created_idx
  on public.company_research(workspace_id, created_at desc)
  where deleted_at is null;

comment on column public.company_research.deleted_at is
  'Soft-delete timestamp for a workspace prospect. Related contact drafts, submissions, and audit history remain intact.';
