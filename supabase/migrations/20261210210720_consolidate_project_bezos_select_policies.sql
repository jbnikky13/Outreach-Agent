-- Consolidate overlapping PROJECT BEZOS SELECT policies while preserving
-- reviewer read access and contributor-only writes.
drop policy if exists "workspace contributors manage contact profiles" on public.contact_profiles;
drop policy if exists "workspace members read contact profiles" on public.contact_profiles;
create policy "workspace members read contact profiles"
  on public.contact_profiles for select to authenticated
  using (private.has_workspace_role(workspace_id, ARRAY['owner'::text, 'admin'::text, 'member'::text, 'reviewer'::text]));
create policy "workspace contributors insert contact profiles"
  on public.contact_profiles for insert to authenticated
  with check (private.has_workspace_role(workspace_id, ARRAY['owner'::text, 'admin'::text, 'member'::text]));
create policy "workspace contributors update contact profiles"
  on public.contact_profiles for update to authenticated
  using (private.has_workspace_role(workspace_id, ARRAY['owner'::text, 'admin'::text, 'member'::text]))
  with check (private.has_workspace_role(workspace_id, ARRAY['owner'::text, 'admin'::text, 'member'::text]));
create policy "workspace contributors delete contact profiles"
  on public.contact_profiles for delete to authenticated
  using (private.has_workspace_role(workspace_id, ARRAY['owner'::text, 'admin'::text, 'member'::text]));

drop policy if exists "workspace contributors manage geo target batches" on public.geo_target_batches;
drop policy if exists "workspace members read geo target batches" on public.geo_target_batches;
create policy "workspace members read geo target batches"
  on public.geo_target_batches for select to authenticated
  using (private.has_workspace_role(workspace_id, ARRAY['owner'::text, 'admin'::text, 'member'::text, 'reviewer'::text]));
create policy "workspace contributors insert geo target batches"
  on public.geo_target_batches for insert to authenticated
  with check (private.has_workspace_role(workspace_id, ARRAY['owner'::text, 'admin'::text, 'member'::text]));
create policy "workspace contributors update geo target batches"
  on public.geo_target_batches for update to authenticated
  using (private.has_workspace_role(workspace_id, ARRAY['owner'::text, 'admin'::text, 'member'::text]))
  with check (private.has_workspace_role(workspace_id, ARRAY['owner'::text, 'admin'::text, 'member'::text]));
create policy "workspace contributors delete geo target batches"
  on public.geo_target_batches for delete to authenticated
  using (private.has_workspace_role(workspace_id, ARRAY['owner'::text, 'admin'::text, 'member'::text]));
