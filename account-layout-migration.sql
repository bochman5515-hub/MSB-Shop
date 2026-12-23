-- MS Builders: social links displayed on the ID card
alter table public.profiles
  add column if not exists telegram_url text not null default '',
  add column if not exists youtube_url text not null default '';

grant update (telegram_url, youtube_url) on public.profiles to authenticated;
