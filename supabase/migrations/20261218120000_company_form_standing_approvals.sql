-- Standing approval for automatic contact-form submission.
-- One row per workspace. Automatic dispatch is off until a workspace owner enables it.
-- Service role only: browsers have no access to this table.

create table public.company_form_standing_approvals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null unique references public.workspaces(id) on delete cascade,
  enabled boolean not null default false,
  daily_limit integer not null default 5 check (daily_limit between 1 and 50),
  enabled_by uuid references auth.users(id) on delete set null,
  enabled_at timestamptz,
  stopped_by uuid references auth.users(id) on delete set null,
  stopped_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.company_form_standing_approvals enable row level security;
revoke all on public.company_form_standing_approvals from anon, authenticated;
