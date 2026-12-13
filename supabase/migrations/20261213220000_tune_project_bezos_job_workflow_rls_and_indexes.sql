-- Reduce overlapping permissive policies and cover workflow foreign keys.
do $$
declare
  table_name text;
begin
  foreach table_name in array array['job_opportunities','job_applications','application_versions','application_form_sessions'] loop
    execute format('drop policy if exists %I on public.%I',
      case table_name
        when 'job_opportunities' then 'workspace contributors manage job opportunities'
        when 'job_applications' then 'workspace contributors manage job applications'
        when 'application_versions' then 'workspace contributors manage application versions'
        else 'workspace contributors manage application form sessions'
      end, table_name);
  end loop;
end $$;

create policy "workspace contributors insert job opportunities" on public.job_opportunities
for insert to authenticated with check (private.has_workspace_role(workspace_id, array['owner','admin','member']));
create policy "workspace contributors update job opportunities" on public.job_opportunities
for update to authenticated using (private.has_workspace_role(workspace_id, array['owner','admin','member']))
with check (private.has_workspace_role(workspace_id, array['owner','admin','member']));
create policy "workspace contributors delete job opportunities" on public.job_opportunities
for delete to authenticated using (private.has_workspace_role(workspace_id, array['owner','admin','member']));

create policy "workspace contributors insert job applications" on public.job_applications
for insert to authenticated with check (private.has_workspace_role(workspace_id, array['owner','admin','member']));
create policy "workspace contributors update job applications" on public.job_applications
for update to authenticated using (private.has_workspace_role(workspace_id, array['owner','admin','member']))
with check (private.has_workspace_role(workspace_id, array['owner','admin','member']));
create policy "workspace contributors delete job applications" on public.job_applications
for delete to authenticated using (private.has_workspace_role(workspace_id, array['owner','admin','member']));

create policy "workspace contributors insert application versions" on public.application_versions
for insert to authenticated with check (private.has_workspace_role(workspace_id, array['owner','admin','member']));
create policy "workspace contributors update application versions" on public.application_versions
for update to authenticated using (private.has_workspace_role(workspace_id, array['owner','admin','member']))
with check (private.has_workspace_role(workspace_id, array['owner','admin','member']));
create policy "workspace contributors delete application versions" on public.application_versions
for delete to authenticated using (private.has_workspace_role(workspace_id, array['owner','admin','member']));

create policy "workspace contributors insert application form sessions" on public.application_form_sessions
for insert to authenticated with check (private.has_workspace_role(workspace_id, array['owner','admin','member']));
create policy "workspace contributors update application form sessions" on public.application_form_sessions
for update to authenticated using (private.has_workspace_role(workspace_id, array['owner','admin','member']))
with check (private.has_workspace_role(workspace_id, array['owner','admin','member']));
create policy "workspace contributors delete application form sessions" on public.application_form_sessions
for delete to authenticated using (private.has_workspace_role(workspace_id, array['owner','admin','member']));

create policy "deny browser access to job source cache" on public.job_source_cache
for all to anon, authenticated using (false) with check (false);

create index if not exists application_form_sessions_application_id_idx on public.application_form_sessions(application_id);
create index if not exists application_form_sessions_created_by_idx on public.application_form_sessions(created_by);
create index if not exists application_form_sessions_version_id_idx on public.application_form_sessions(version_id);
create index if not exists application_versions_approved_by_idx on public.application_versions(approved_by);
create index if not exists application_versions_created_by_idx on public.application_versions(created_by);
create index if not exists candidate_profiles_created_by_idx on public.candidate_profiles(created_by);
create index if not exists job_applications_approved_version_id_idx on public.job_applications(approved_version_id);
create index if not exists job_applications_candidate_profile_id_idx on public.job_applications(candidate_profile_id);
create index if not exists job_applications_created_by_idx on public.job_applications(created_by);
create index if not exists job_applications_opportunity_id_idx on public.job_applications(opportunity_id);
create index if not exists job_opportunities_created_by_idx on public.job_opportunities(created_by);
create index if not exists job_preferences_created_by_idx on public.job_preferences(created_by);
