-- MS Builders: статус доступности билдера в личном кабинете.
-- Выполнить один раз в Supabase → SQL Editor.
alter table public.profiles
  add column if not exists builder_status text not null default 'available';

alter table public.profiles
  drop constraint if exists profiles_builder_status_check;

alter table public.profiles
  add constraint profiles_builder_status_check
  check (builder_status in ('available', 'busy'));

grant update (builder_status) on public.profiles to authenticated;
