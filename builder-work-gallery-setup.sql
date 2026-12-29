-- Галерея «Мои работы» билдера (до 6 фото). Выполнить один раз в Supabase SQL Editor.
alter table public.profiles
  add column if not exists builder_work_photos text[] not null default '{}';
grant update (builder_work_photos) on public.profiles to authenticated;
