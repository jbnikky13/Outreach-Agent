-- Project Bezos: reusable default contact-form profile fields.
-- Additive only; existing company profile values and workspace ownership remain unchanged.
alter table public.company_profiles
  add column if not exists contact_country text,
  add column if not exists contact_street_address text,
  add column if not exists contact_city text,
  add column if not exists contact_state text,
  add column if not exists contact_zip_code text,
  add column if not exists default_contact_message text;

comment on column public.company_profiles.default_contact_message is
  'Workspace-editable default inquiry text reused in Project Bezos contact-form drafts.';
