-- PROJECT BEZOS candidate/job-preference schema verification.
-- Run after migrations on isolated staging only. Read-only checks.

do $$
declare
  candidate_table_name text;
  missing_columns text;
  rls_enabled boolean;
begin
  foreach candidate_candidate_table_name in array array['candidate_profiles','job_preferences'] loop
    if to_regclass('public.' || candidate_candidate_table_name) is null then
      raise exception 'FAIL: required table public.% is missing', candidate_table_name;
    end if;
    select c.relrowsecurity into rls_enabled
      from pg_class c where c.oid = to_regclass('public.' || candidate_table_name);
    if not coalesce(rls_enabled,false) then
      raise exception 'FAIL: RLS is not enabled on public.%', candidate_candidate_table_name;
    end if;
    if not exists (
      select 1 from pg_policies p
      where p.schemaname='public' and p.tablename=candidate_candidate_table_name
        and p.roles @> array['authenticated']::name[]
        and (p.qual ilike '%has_workspace_role%' or p.with_check ilike '%has_workspace_role%')
    ) then
      raise exception 'FAIL: workspace-scoped authenticated policy missing on public.%', candidate_table_name;
    end if;
    if has_table_privilege('anon','public.' || candidate_table_name,'SELECT') then
      raise exception 'FAIL: anon has SELECT on public.%', candidate_table_name;
    end if;
    if not exists (
      select 1 from pg_indexes
      where schemaname='public' and tablename=candidate_table_name
        and indexdef ilike '%unique%' and indexdef ilike '%workspace_id%'
    ) then
      raise exception 'FAIL: one-row-per-workspace unique index missing on public.%', candidate_table_name;
    end if;
  end loop;

  select string_agg(required.table_name || '.' || required.column_name, ', ')
    into missing_columns
  from (values
    ('candidate_profiles','full_name'),
    ('candidate_profiles','professional_summary'),
    ('candidate_profiles','skills'),
    ('candidate_profiles','work_history'),
    ('candidate_profiles','education'),
    ('candidate_profiles','work_authorization'),
    ('job_preferences','target_titles'),
    ('job_preferences','preferred_locations'),
    ('job_preferences','work_modes'),
    ('job_preferences','employment_types'),
    ('job_preferences','salary_min'),
    ('job_preferences','remote_only'),
    ('job_preferences','sponsorship_required'),
    ('job_preferences','exclude_keywords')
  ) as required(table_name,column_name)
  where not exists (
    select 1 from information_schema.columns c
    where c.table_schema='public' and c.table_name=required.table_name
      and c.column_name=required.column_name
  );
  if missing_columns is not null then
    raise exception 'FAIL: missing candidate/job-preference columns: %', missing_columns;
  end if;

  -- The pre-existing contact-profile schema must remain present and independent.
  if not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='contact_profiles' and column_name='sender_email'
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='contact_profiles' and column_name='inquiry_message'
  ) then
    raise exception 'FAIL: existing contact_profiles fields were unexpectedly changed or removed';
  end if;
end
$$;

select c.relname as table_name, c.relrowsecurity as rls_enabled,
  (select count(*) from pg_policies p where p.schemaname='public' and p.tablename=c.relname) as policy_count
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public' and c.relname in ('candidate_profiles','job_preferences','contact_profiles')
order by c.relname;
