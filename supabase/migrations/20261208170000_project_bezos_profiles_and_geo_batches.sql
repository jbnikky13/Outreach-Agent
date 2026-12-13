-- PROJECT BEZOS phase 1: reusable sender profiles and bounded regional batches.
-- Forward-only; review and apply on staging only after explicit approval.

create table public.contact_profiles (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  sender_email text not null,
  postal_address text,
  personnel_name text,
  inquiry_message text not null default '',
  address_source text not null default 'manual'
    check (address_source in ('manual','mailbox_profile','mailbox_signature')),
  source_mailbox_id uuid references public.mailboxes(id) on delete set null,
  is_default boolean not null default false,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint contact_profiles_name_length check (char_length(name) between 1 and 100),
  constraint contact_profiles_email_length check (char_length(sender_email) between 3 and 320),
  constraint contact_profiles_address_length check (postal_address is null or char_length(postal_address) <= 1000),
  constraint contact_profiles_personnel_length check (personnel_name is null or char_length(personnel_name) <= 160),
  constraint contact_profiles_message_length check (char_length(inquiry_message) <= 5000)
);
create index contact_profiles_workspace_created_idx
  on public.contact_profiles(workspace_id, created_at desc);
create unique index contact_profiles_one_default_per_workspace_idx
  on public.contact_profiles(workspace_id) where is_default;

create table public.geo_target_batches (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  campaign_id uuid references public.campaigns(id) on delete set null,
  country_code text not null,
  country_name text not null,
  region text not null,
  city text,
  industry text not null,
  sample_limit integer not null default 25 check (sample_limit between 1 and 50),
  status text not null default 'draft'
    check (status in ('draft','queued','researching','completed','paused','cancelled')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint geo_target_country_code check (country_code ~ '^[A-Z]{2}$'),
  constraint geo_target_country_name_length check (char_length(country_name) between 2 and 100),
  constraint geo_target_region_length check (char_length(region) between 1 and 120),
  constraint geo_target_city_length check (city is null or char_length(city) <= 120),
  constraint geo_target_industry_length check (char_length(industry) between 2 and 160)
);
create index geo_target_batches_workspace_created_idx
  on public.geo_target_batches(workspace_id, created_at desc);
create index geo_target_batches_workspace_region_idx
  on public.geo_target_batches(workspace_id, country_code, region);

alter table public.contact_profiles enable row level security;
alter table public.geo_target_batches enable row level security;

create policy "workspace members read contact profiles" on public.contact_profiles
for select to authenticated using (
  private.has_workspace_role(workspace_id, array['owner','admin','member','reviewer'])
);
create policy "workspace contributors manage contact profiles" on public.contact_profiles
for all to authenticated
using (private.has_workspace_role(workspace_id, array['owner','admin','member']))
with check (private.has_workspace_role(workspace_id, array['owner','admin','member']));

create policy "workspace members read geo target batches" on public.geo_target_batches
for select to authenticated using (
  private.has_workspace_role(workspace_id, array['owner','admin','member','reviewer'])
);
create policy "workspace contributors manage geo target batches" on public.geo_target_batches
for all to authenticated
using (private.has_workspace_role(workspace_id, array['owner','admin','member']))
with check (private.has_workspace_role(workspace_id, array['owner','admin','member']));

grant select, insert, update, delete on public.contact_profiles, public.geo_target_batches to authenticated;
grant all on public.contact_profiles, public.geo_target_batches to service_role;
revoke all on public.contact_profiles, public.geo_target_batches from anon;
