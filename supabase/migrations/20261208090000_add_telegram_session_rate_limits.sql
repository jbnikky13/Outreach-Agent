-- Shared, database-backed fixed-window rate limiting for Telegram session exchange.
-- Only a keyed hash of the client address is stored; raw IP addresses are never persisted.

create table if not exists public.telegram_session_rate_limits (
  key_hash text primary key check (key_hash ~ '^[a-f0-9]{64}$'),
  window_started_at timestamptz not null,
  hit_count integer not null check (hit_count > 0),
  updated_at timestamptz not null default now()
);

alter table public.telegram_session_rate_limits enable row level security;
revoke all on public.telegram_session_rate_limits from anon, authenticated;
grant all on public.telegram_session_rate_limits to service_role;

create or replace function public.consume_telegram_session_rate_limit(
  p_key_hash text,
  p_limit integer default 10,
  p_window_seconds integer default 60
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_count integer;
  v_now timestamptz := now();
begin
  if p_key_hash !~ '^[a-f0-9]{64}$' or p_limit < 1 or p_limit > 1000
     or p_window_seconds < 1 or p_window_seconds > 3600 then
    raise exception 'Invalid Telegram rate-limit parameters';
  end if;

  insert into public.telegram_session_rate_limits(key_hash, window_started_at, hit_count, updated_at)
  values (p_key_hash, v_now, 1, v_now)
  on conflict (key_hash) do update
    set window_started_at = case
          when public.telegram_session_rate_limits.window_started_at + make_interval(secs => p_window_seconds) <= v_now
          then v_now else public.telegram_session_rate_limits.window_started_at end,
        hit_count = case
          when public.telegram_session_rate_limits.window_started_at + make_interval(secs => p_window_seconds) <= v_now
          then 1 else public.telegram_session_rate_limits.hit_count + 1 end,
        updated_at = v_now
  returning hit_count into v_count;

  return v_count <= p_limit;
end;
$function$;

revoke all on function public.consume_telegram_session_rate_limit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.consume_telegram_session_rate_limit(text, integer, integer) to service_role;
