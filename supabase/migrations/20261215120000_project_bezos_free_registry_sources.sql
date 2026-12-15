-- Add free public registry sources without changing existing candidate records.
alter table public.project_bezos_company_candidates
  drop constraint if exists project_bezos_company_candidates_source_check;
alter table public.project_bezos_company_candidates
  add constraint project_bezos_company_candidates_source_check
  check (source in ('opencorporates','cac_vas','manual','gleif','brreg','companies_house'));
