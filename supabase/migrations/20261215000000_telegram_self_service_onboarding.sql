-- Telegram-first self-service onboarding and persistent company profiles.
-- Additive only: existing users, workspaces, Telegram links and profile rows are preserved.

alter table public.company_profiles
  add column if not exists contact_person text,
  add column if not exists contact_phone text,
  add column if not exists products_services text,
  add column if not exists operating_regions text,
  add column if not exists manufacturing_categories text[] not null default '{}';

comment on column public.company_profiles.products_services is
  'User-entered products and services used to prepare editable company contact-form drafts.';
comment on column public.company_profiles.manufacturing_categories is
  'Manufacturing sectors selected by the workspace owner.';

create or replace function public.provision_telegram_workspace(
  p_user_id uuid,
  p_telegram_user_id bigint,
  p_telegram_chat_id bigint
)
returns table(user_id uuid, workspace_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid;
  v_workspace_id uuid;
begin
  if p_user_id is null or p_telegram_user_id is null or p_telegram_user_id <= 0
     or p_telegram_chat_id is null or p_telegram_chat_id <= 0 then
    raise exception 'Invalid Telegram workspace identity';
  end if;

  -- Serialize first-launch requests for one Telegram identity.
  perform pg_catalog.pg_advisory_xact_lock(p_telegram_user_id);

  select ta.user_id, ta.workspace_id
    into v_user_id, v_workspace_id
    from public.telegram_accounts ta
   where ta.telegram_user_id = p_telegram_user_id;

  if found then
    return query select v_user_id, v_workspace_id;
    return;
  end if;

  insert into public.workspaces(name, created_by, legacy_owner_id)
  values ('Project Bezos Workspace', p_user_id, p_user_id)
  returning id into v_workspace_id;

  insert into public.workspace_members(workspace_id, user_id, role)
  values (v_workspace_id, p_user_id, 'owner');

  insert into public.telegram_accounts(workspace_id, user_id, telegram_user_id, telegram_chat_id)
  values (v_workspace_id, p_user_id, p_telegram_user_id, p_telegram_chat_id);

  return query select p_user_id, v_workspace_id;
end;
$$;

revoke all on function public.provision_telegram_workspace(uuid, bigint, bigint) from public, anon, authenticated;
grant execute on function public.provision_telegram_workspace(uuid, bigint, bigint) to service_role;
