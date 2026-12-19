-- MS Builders: разрешить администратору удалять обращения целиком.
-- Worker сначала удаляет вложения из R2, затем удаляет строку обращения.
alter table public.chat_conversations enable row level security;
drop policy if exists "Admins delete conversations" on public.chat_conversations;
create policy "Admins delete conversations"
on public.chat_conversations for delete to authenticated
using (public.msb_has_role(array['admin']));
grant delete on public.chat_conversations to authenticated;
