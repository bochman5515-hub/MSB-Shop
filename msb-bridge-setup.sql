-- MS Builders: Minecraft profile + MSB Bridge
-- Run once in Supabase SQL Editor. Additive migration; does not alter economy tables.

create table if not exists public.minecraft_links (
  user_id uuid primary key references auth.users(id) on delete cascade,
  minecraft_uuid text not null unique
    check (minecraft_uuid ~ '^[0-9a-f]{32}$'),
  minecraft_username text not null
    check (minecraft_username ~ '^[A-Za-z0-9_]{3,16}$'),
  linked_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.minecraft_link_codes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  code_hash text not null unique check (code_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists minecraft_link_codes_user_created_idx
  on public.minecraft_link_codes(user_id, created_at desc);
create index if not exists minecraft_link_codes_expiry_idx
  on public.minecraft_link_codes(expires_at)
  where used_at is null;

create table if not exists public.minecraft_stats (
  user_id uuid primary key references auth.users(id) on delete cascade,
  minecraft_uuid text not null unique
    check (minecraft_uuid ~ '^[0-9a-f]{32}$'),
  minecraft_username text not null
    check (minecraft_username ~ '^[A-Za-z0-9_]{3,16}$'),
  player_points bigint not null default 0 check (player_points >= 0),
  vault_balance numeric(20, 4) not null default 0,
  playtime_seconds bigint not null default 0 check (playtime_seconds >= 0),
  advancements_completed integer not null default 0 check (advancements_completed >= 0),
  advancements_total integer not null default 0
    check (advancements_total >= advancements_completed),
  last_seen timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.minecraft_links enable row level security;
alter table public.minecraft_link_codes enable row level security;
alter table public.minecraft_stats enable row level security;

-- A user can inspect their own link and stats. Public stats follow profile visibility.
drop policy if exists "Users read own Minecraft link" on public.minecraft_links;
create policy "Users read own Minecraft link"
  on public.minecraft_links for select to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists "Users read own or public Minecraft stats" on public.minecraft_stats;
create policy "Users read own or public Minecraft stats"
  on public.minecraft_stats for select to anon, authenticated
  using (
    user_id = (select auth.uid())
    or exists (
      select 1 from public.profiles p
      where p.id = minecraft_stats.user_id and p.is_public = true
    )
  );

-- No client-side insert/update/delete policies for link codes, links or stats.
revoke all on public.minecraft_link_codes from anon, authenticated;
revoke insert, update, delete on public.minecraft_links from anon, authenticated;
revoke insert, update, delete on public.minecraft_stats from anon, authenticated;
grant select on public.minecraft_links to authenticated;
grant select on public.minecraft_stats to anon, authenticated;

-- Prevent users from manually setting a Minecraft name in their profile.
revoke update (minecraft_username) on public.profiles from authenticated;

-- Atomically consume a one-time code and bind the Minecraft UUID.
create or replace function public.msb_claim_minecraft_link(
  p_code_hash text,
  p_minecraft_uuid text,
  p_minecraft_username text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_code public.minecraft_link_codes%rowtype;
  v_existing public.minecraft_links%rowtype;
begin
  if p_code_hash !~ '^[0-9a-f]{64}$'
     or p_minecraft_uuid !~ '^[0-9a-f]{32}$'
     or p_minecraft_username !~ '^[A-Za-z0-9_]{3,16}$' then
    raise exception 'invalid_link_data';
  end if;

  select * into v_code
  from public.minecraft_link_codes
  where code_hash = p_code_hash
  for update;

  if not found or v_code.used_at is not null or v_code.expires_at <= now() then
    raise exception 'link_code_invalid_or_expired';
  end if;

  select * into v_existing
  from public.minecraft_links
  where user_id = v_code.user_id
  for update;

  if found and v_existing.minecraft_uuid <> p_minecraft_uuid then
    raise exception 'site_account_already_linked';
  end if;

  if exists (
    select 1 from public.minecraft_links
    where minecraft_uuid = p_minecraft_uuid and user_id <> v_code.user_id
  ) then
    raise exception 'minecraft_account_already_linked';
  end if;

  insert into public.minecraft_links(user_id, minecraft_uuid, minecraft_username)
  values (v_code.user_id, p_minecraft_uuid, p_minecraft_username)
  on conflict (user_id) do update
    set minecraft_username = excluded.minecraft_username,
        updated_at = now();

  update public.profiles
  set minecraft_username = p_minecraft_username,
      updated_at = now()
  where id = v_code.user_id;

  update public.minecraft_link_codes
  set used_at = now()
  where id = v_code.id;

  return jsonb_build_object('user_id', v_code.user_id);
end;
$$;

revoke all on function public.msb_claim_minecraft_link(text, text, text) from public, anon, authenticated;
grant execute on function public.msb_claim_minecraft_link(text, text, text) to service_role;

-- Expired/used codes can be removed periodically; no scheduled job is required for launch.
