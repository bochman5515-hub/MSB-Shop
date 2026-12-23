-- MS Builders: разделение игрового и билдерского профилей.
-- Выполнить один раз в Supabase SQL Editor после базовых profiles/chats migrations.

alter table public.profiles
  add column if not exists builder_available boolean not null default false,
  add column if not exists build_photos text[] not null default '{}';

-- Добавляем роль builder в существующую таблицу ролей, сохраняя текущие роли.
do $$
declare c record;
begin
  for c in
    select conname from pg_constraint
    where conrelid='public.msb_staff_roles'::regclass
      and contype='c'
      and pg_get_constraintdef(oid) ilike '%role%'
  loop
    execute format('alter table public.msb_staff_roles drop constraint %I', c.conname);
  end loop;
end $$;

alter table public.msb_staff_roles
  add constraint msb_staff_roles_role_check
  check (role in ('admin','support','manager','architect','builder'));

-- Публично выдаём только факт наличия роли билдера для публичных профилей.
-- Саму таблицу msb_staff_roles не открываем для чтения всем пользователям.
create or replace view public.public_builder_roles as
select r.user_id, r.role
from public.msb_staff_roles r
join public.profiles p on p.id=r.user_id
where r.role='builder' and p.is_public=true;

grant select on public.public_builder_roles to anon, authenticated;

-- Владельцу разрешено менять только собственный статус доступности и галерею.
grant update (builder_available, build_photos) on public.profiles to authenticated;

create index if not exists msb_builder_profiles_idx
  on public.profiles (builder_available, updated_at desc)
  where is_public=true;
