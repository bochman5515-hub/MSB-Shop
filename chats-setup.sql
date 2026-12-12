-- MS Builders: чат обращений и роли сотрудников.
-- Безопасная миграция: не удаляет существующие профили и аккаунты.
-- Перед запуском замените ADMIN_EMAIL на email вашего аккаунта в последнем блоке.

create table if not exists public.msb_staff_roles (
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('admin','support','manager','architect')),
  granted_by uuid references auth.users(id) on delete set null,
  granted_at timestamptz not null default now(),
  primary key (user_id, role)
);

create table if not exists public.chat_conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  category text not null check (category in ('support','order','builder')),
  subject text not null default '',
  status text not null default 'open' check (status in ('open','closed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  closed_at timestamptz
);

create unique index if not exists chat_one_open_per_category
  on public.chat_conversations(user_id, category) where status='open';
create index if not exists chat_conversations_updated_idx
  on public.chat_conversations(updated_at desc);

create table if not exists public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.chat_conversations(id) on delete cascade,
  sender_id uuid not null references auth.users(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 4000),
  created_at timestamptz not null default now()
);
create index if not exists chat_messages_conversation_created_idx
  on public.chat_messages(conversation_id, created_at);

create table if not exists public.chat_read_states (
  conversation_id uuid not null references public.chat_conversations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  last_read_at timestamptz not null default now(),
  primary key (conversation_id, user_id)
);

create or replace function public.msb_has_role(p_roles text[])
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.msb_staff_roles r
    where r.user_id = (select auth.uid()) and r.role = any(p_roles)
  );
$$;

create or replace function public.msb_can_access_category(p_category text)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select case p_category
    when 'support' then public.msb_has_role(array['admin','support'])
    when 'order' then public.msb_has_role(array['admin','manager'])
    when 'builder' then public.msb_has_role(array['admin','architect'])
    else false
  end;
$$;

create or replace function public.msb_is_conversation_member(p_conversation uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.chat_conversations c
    where c.id=p_conversation
      and (c.user_id=(select auth.uid()) or public.msb_can_access_category(c.category))
  );
$$;

alter table public.msb_staff_roles enable row level security;
alter table public.chat_conversations enable row level security;
alter table public.chat_messages enable row level security;
alter table public.chat_read_states enable row level security;

drop policy if exists "Read own staff roles" on public.msb_staff_roles;
create policy "Read own staff roles" on public.msb_staff_roles
for select to authenticated
using (user_id=(select auth.uid()) or public.msb_has_role(array['admin']));

drop policy if exists "Admins manage staff roles" on public.msb_staff_roles;
create policy "Admins manage staff roles" on public.msb_staff_roles
for all to authenticated
using (public.msb_has_role(array['admin']))
with check (public.msb_has_role(array['admin']));

drop policy if exists "Members read conversations" on public.chat_conversations;
create policy "Members read conversations" on public.chat_conversations
for select to authenticated
using (user_id=(select auth.uid()) or public.msb_can_access_category(category));

drop policy if exists "Players create conversations" on public.chat_conversations;
create policy "Players create conversations" on public.chat_conversations
for insert to authenticated
with check (user_id=(select auth.uid()) and status='open');

drop policy if exists "Members read messages" on public.chat_messages;
create policy "Members read messages" on public.chat_messages
for select to authenticated
using (public.msb_is_conversation_member(conversation_id));

drop policy if exists "Members send messages" on public.chat_messages;
create policy "Members send messages" on public.chat_messages
for insert to authenticated
with check (
  sender_id=(select auth.uid())
  and exists (
    select 1 from public.chat_conversations c
    where c.id=conversation_id and c.status='open'
      and (c.user_id=(select auth.uid()) or public.msb_can_access_category(c.category))
  )
);

drop policy if exists "Members read chat read states" on public.chat_read_states;
create policy "Members read chat read states" on public.chat_read_states
for select to authenticated
using (user_id=(select auth.uid()) or public.msb_is_conversation_member(conversation_id));

drop policy if exists "Users manage own read state" on public.chat_read_states;
create policy "Users manage own read state" on public.chat_read_states
for all to authenticated
using (user_id=(select auth.uid()))
with check (user_id=(select auth.uid()));

grant select, insert on public.chat_conversations to authenticated;
grant select, insert on public.chat_messages to authenticated;
grant select, insert, update on public.chat_read_states to authenticated;
grant select, insert, update, delete on public.msb_staff_roles to authenticated;
grant execute on function public.msb_has_role(text[]) to authenticated;
grant execute on function public.msb_can_access_category(text) to authenticated;
grant execute on function public.msb_is_conversation_member(uuid) to authenticated;

-- Ограничить аватары 512 КБ и оставить только поддерживаемые форматы.
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('profile-avatars','profile-avatars',true,524288,array['image/webp','image/jpeg','image/png'])
on conflict(id) do update set
  public=true,
  file_size_limit=524288,
  allowed_mime_types=array['image/webp','image/jpeg','image/png'];

-- Первоначальная выдача admin: замените email и выполните отдельно после создания аккаунта.
-- insert into public.msb_staff_roles(user_id, role)
-- select id, 'admin' from auth.users where lower(email)=lower('ADMIN_EMAIL')
-- on conflict(user_id,role) do nothing;


-- Показывать публичные служебные роли в профилях (без публикации admin).
create or replace view public.public_profile_staff_roles
with (security_invoker = false) as
select user_id, role
from public.msb_staff_roles
where role in ('support','manager','architect');
grant select on public.public_profile_staff_roles to anon, authenticated;

-- Сотрудники видят профиль участника, если у них есть доступ к его обращению.
drop policy if exists "Staff can view profiles in assigned conversations" on public.profiles;
create policy "Staff can view profiles in assigned conversations"
on public.profiles for select to authenticated
using (
  public.msb_has_role(array['admin'])
  or public.msb_has_role(array['support','manager','architect'])
  and exists (
    select 1 from public.chat_conversations c
    where c.user_id = profiles.id
      and public.msb_can_access_category(c.category)
  )
);


-- Поднимать обращение вверх списка после каждого нового сообщения.
create or replace function public.msb_touch_conversation()
returns trigger language plpgsql security definer
set search_path = ''
as $$
begin
  update public.chat_conversations
  set updated_at = now()
  where id = new.conversation_id;
  return new;
end;
$$;
drop trigger if exists chat_message_touch_conversation on public.chat_messages;
create trigger chat_message_touch_conversation
after insert on public.chat_messages
for each row execute procedure public.msb_touch_conversation();


-- Вложения сообщений хранятся в R2; в PostgreSQL сохраняются только ссылки и метаданные.
alter table public.chat_messages
  add column if not exists attachments jsonb not null default '[]'::jsonb;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'chat_messages_attachments_array'
      and conrelid = 'public.chat_messages'::regclass
  ) then
    alter table public.chat_messages
      add constraint chat_messages_attachments_array
      check (jsonb_typeof(attachments) = 'array');
  end if;
end $$;
