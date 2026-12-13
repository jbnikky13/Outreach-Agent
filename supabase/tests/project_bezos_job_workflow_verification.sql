-- Read-only staging verification for Project Bezos job discovery and application workflow.
do $$
declare
  table_name text;
  missing text[] := '{}';
  enabled boolean;
  policy_count integer;
begin
  foreach table_name in array array[
    'job_opportunities','job_applications','application_versions','application_form_sessions','job_source_cache'
  ] loop
    if to_regclass('public.' || table_name) is null then
      missing := array_append(missing, table_name);
    end if;
  end loop;
  if cardinality(missing) > 0 then
    raise exception 'Missing Project Bezos workflow tables: %', array_to_string(missing, ', ');
  end if;

  foreach table_name in array array[
    'job_opportunities','job_applications','application_versions','application_form_sessions'
  ] loop
    select relrowsecurity into enabled
    from pg_class where oid = to_regclass('public.' || table_name);
    if enabled is distinct from true then
      raise exception 'RLS is not enabled on public.%', table_name;
    end if;
    select count(*) into policy_count
    from pg_policies where schemaname = 'public' and tablename = table_name;
    if policy_count < 2 then
      raise exception 'Expected workspace read and contributor policies on public.%', table_name;
    end if;
  end loop;

  if has_table_privilege('anon','public.job_opportunities','SELECT')
    or has_table_privilege('anon','public.job_applications','SELECT')
    or has_table_privilege('anon','public.application_versions','SELECT')
    or has_table_privilege('anon','public.application_form_sessions','SELECT') then
    raise exception 'Anonymous role unexpectedly has access to Project Bezos workflow tables.';
  end if;

  if has_table_privilege('authenticated','public.job_source_cache','SELECT') then
    raise exception 'Authenticated role must not read the shared provider cache.';
  end if;

  if to_regclass('public.contact_profiles') is null then
    raise exception 'Existing contact_profiles table is missing.';
  end if;
  if not (select relrowsecurity from pg_class where oid='public.contact_profiles'::regclass) then
    raise exception 'Existing contact_profiles RLS was disabled.';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where information_schema.columns.table_schema='public' and information_schema.columns.table_name='contact_profiles' and information_schema.columns.column_name='sender_email'
  ) then
    raise exception 'Existing contact_profiles sender_email column is missing.';
  end if;
end $$;

select
  (select count(*) from public.job_opportunities) as job_opportunity_rows,
  (select count(*) from public.job_applications) as job_application_rows,
  (select count(*) from public.application_versions) as application_version_rows,
  (select count(*) from public.application_form_sessions) as form_session_rows,
  (select count(*) from public.contact_profiles) as existing_contact_profile_rows,
  (select count(*) from pg_policies where schemaname='public' and tablename in
    ('job_opportunities','job_applications','application_versions','application_form_sessions')) as workflow_policy_count;
