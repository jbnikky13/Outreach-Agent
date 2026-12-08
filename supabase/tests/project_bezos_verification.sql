-- PROJECT BEZOS staging verification.
-- Run only after the full migration chain has been applied to the isolated staging project.
-- Read-only: validates required columns, RLS, workspace policies, and uniqueness guards.

do $$
declare
  required_table text;
  missing_columns text;
  rls_enabled boolean;
begin
  foreach required_table in array array[
    'contact_profiles','geo_target_batches','company_research','contact_form_tasks'
  ] loop
    if to_regclass('public.' || required_table) is null then
      raise exception 'FAIL: required table public.% is missing', required_table;
    end if;
    select c.relrowsecurity into rls_enabled
      from pg_class c where c.oid = to_regclass('public.' || required_table);
    if not coalesce(rls_enabled,false) then
      raise exception 'FAIL: row-level security is not enabled on public.%', required_table;
    end if;
    if not exists (
      select 1 from pg_policies p
      where p.schemaname='public' and p.tablename=required_table
        and p.roles @> array['authenticated']::name[]
        and (p.qual ilike '%has_workspace_role%' or p.with_check ilike '%has_workspace_role%')
    ) then
      raise exception 'FAIL: workspace-scoped authenticated policy missing on public.%', required_table;
    end if;
    if has_table_privilege('anon','public.' || required_table,'SELECT') then
      raise exception 'FAIL: anon has SELECT on public.%', required_table;
    end if;
  end loop;

  select string_agg(required.column_name, ', ')
    into missing_columns
  from (values
    ('contact_profiles','sender_email'),
    ('contact_profiles','postal_address'),
    ('contact_profiles','personnel_name'),
    ('contact_profiles','inquiry_message'),
    ('geo_target_batches','country_code'),
    ('geo_target_batches','region'),
    ('geo_target_batches','sample_limit'),
    ('company_research','geo_target_batch_id'),
    ('company_research','normalized_domain'),
    ('contact_form_tasks','contact_profile_id'),
    ('contact_form_tasks','approved_values'),
    ('contact_form_tasks','reviewed_by'),
    ('contact_form_tasks','reviewed_at'),
    ('contact_form_tasks','idempotency_key'),
    ('contact_form_tasks','form_fields')
  ) as required(table_name,column_name)
  where not exists (
    select 1 from information_schema.columns c
    where c.table_schema='public'
      and c.table_name=required.table_name
      and c.column_name=required.column_name
  );
  if missing_columns is not null then
    raise exception 'FAIL: missing PROJECT BEZOS columns: %', missing_columns;
  end if;

  if not exists (
    select 1 from pg_indexes
    where schemaname='public' and tablename='contact_profiles'
      and indexdef ilike '%unique%' and indexdef ilike '%is_default%'
  ) then
    raise exception 'FAIL: one-default-profile-per-workspace index missing';
  end if;
  if not exists (
    select 1 from pg_indexes
    where schemaname='public' and tablename='company_research'
      and indexdef ilike '%normalized_domain%'
  ) then
    raise exception 'FAIL: company domain deduplication index missing';
  end if;
  if not exists (
    select 1 from pg_indexes
    where schemaname='public' and tablename='contact_form_tasks'
      and indexdef ilike '%idempotency_key%'
  ) then
    raise exception 'FAIL: form task idempotency index missing';
  end if;
end
$$;

select
  c.relname as table_name,
  c.relrowsecurity as rls_enabled,
  (select count(*) from pg_policies p where p.schemaname='public' and p.tablename=c.relname) as policy_count
from pg_class c
join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public'
  and c.relname in ('contact_profiles','geo_target_batches','company_research','contact_form_tasks')
order by c.relname;
