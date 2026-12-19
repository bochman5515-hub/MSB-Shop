-- MS Builders: метаданные файлов чата. Выполнять один раз после chats-setup.sql.
create table if not exists public.chat_attachments (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references public.chat_messages(id) on delete cascade,
  conversation_id uuid not null references public.chat_conversations(id) on delete cascade,
  uploaded_by uuid not null references auth.users(id) on delete cascade,
  object_key text not null unique,
  original_name text not null,
  content_type text not null default 'application/octet-stream',
  size_bytes bigint not null check (size_bytes > 0 and size_bytes <= 31457280),
  kind text not null check (kind in ('attachment','archive')),
  created_at timestamptz not null default now()
);
create index if not exists chat_attachments_message_idx on public.chat_attachments(message_id, created_at);
create index if not exists chat_attachments_conversation_idx on public.chat_attachments(conversation_id, created_at);
alter table public.chat_attachments enable row level security;
drop policy if exists "Members read chat attachments" on public.chat_attachments;
create policy "Members read chat attachments" on public.chat_attachments
for select to authenticated using (public.msb_is_conversation_member(conversation_id));
drop policy if exists "Members add own chat attachments" on public.chat_attachments;
create policy "Members add own chat attachments" on public.chat_attachments
for insert to authenticated with check (
  uploaded_by = (select auth.uid())
  and public.msb_is_conversation_member(conversation_id)
  and exists (
    select 1 from public.chat_messages m
    where m.id = message_id and m.conversation_id = chat_attachments.conversation_id
      and m.sender_id = (select auth.uid())
  )
);
grant select, insert on public.chat_attachments to authenticated;
