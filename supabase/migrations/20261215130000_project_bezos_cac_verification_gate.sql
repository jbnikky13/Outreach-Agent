-- Keep Nigerian candidates out of verified company research until a CAC public-search check is documented.
alter table public.project_bezos_company_candidates
  add column if not exists cac_verified_at timestamptz,
  add column if not exists cac_verification_url text,
  add column if not exists cac_registration_reference text;
alter table public.project_bezos_company_candidates
  drop constraint if exists project_bezos_company_candidates_status_check;
alter table public.project_bezos_company_candidates
  add constraint project_bezos_company_candidates_status_check
  check (status in ('pending','processing','awaiting_verification','verified','draft_created','contact_found','no_contact_form','rejected','failed'));
create index if not exists project_bezos_candidate_cac_review_idx
  on public.project_bezos_company_candidates(workspace_id,status,created_at);
