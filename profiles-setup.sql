-- MS Builders: публичные профили игроков
-- Выполнить целиком в Supabase → SQL Editor → New query.

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text,
  display_name text not null default 'Игрок',
  minecraft_username text,
  bio text not null default '',
  avatar_path text,
  is_public boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint profiles_username_format check (
    username is null or username ~ '^[a-zA-Z0-9_]{3,20}$'
  ),
  constraint profiles_display_name_length check (
    char_length(display_name) between 1 and 40
  ),
  constraint profiles_minecraft_username_length check (
    minecraft_username is null or char_length(minecraft_username) between 3 and 16
  ),
  constraint profiles_bio_length check (char_length(bio) <= 300)
);

create unique index if not exists profiles_username_lower_unique
  on public.profiles (lower(username))
  where username is not null;

create index if not exists profiles_public_created_at_idx
  on public.profiles (created_at desc)
  where is_public = true;

alter table public.profiles enable row level security;

-- Публично доступны только поля, предназначенные для профиля.
-- Email и данные авторизации в этой таблице не хранятся.
drop policy if exists "Public profiles are viewable" on public.profiles;
create policy "Public profiles are viewable"
  on public.profiles for select
  to anon, authenticated
  using (is_public = true or auth.uid() = id);

drop policy if exists "Users can update their own profile" on public.profiles;
create policy "Users can update their own profile"
  on public.profiles for update
  to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

grant select on public.profiles to anon, authenticated;
grant update (username, display_name, minecraft_username, bio, avatar_path, is_public)
  on public.profiles to authenticated;

-- Создание профиля при регистрации нового пользователя.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, 'Игрок')
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- Создать профили для аккаунтов, зарегистрированных до установки триггера.
insert into public.profiles (id, display_name)
select id, 'Игрок'
from auth.users
on conflict (id) do nothing;

-- Публичное хранилище аватаров. Каждый пользователь может менять только файл
-- внутри собственной папки с именем своего UUID.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'profile-avatars',
  'profile-avatars',
  true,
  2097152,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Public avatar images are viewable" on storage.objects;
create policy "Public avatar images are viewable"
  on storage.objects for select
  to anon, authenticated
  using (bucket_id = 'profile-avatars');

drop policy if exists "Users upload their own avatar" on storage.objects;
create policy "Users upload their own avatar"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'profile-avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "Users update their own avatar" on storage.objects;
create policy "Users update their own avatar"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'profile-avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  )
  with check (
    bucket_id = 'profile-avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "Users delete their own avatar" on storage.objects;
create policy "Users delete their own avatar"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'profile-avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
