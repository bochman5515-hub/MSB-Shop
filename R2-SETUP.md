# MS Builders — Cloudflare R2 integration (v1)

## Что включено
- Cloudflare Worker с R2 binding `MSB_FILES` к bucket `msbuilders-files`.
- Проверка Supabase access token через `/auth/v1/user`.
- Загрузка аватаров до 512 KiB, фотографий портфолио и вложений до 5 MiB, архивов до 30 MiB.
- Публичная выдача только `avatars/` и `portfolio/`.
- Удаление только собственных объектов.
- Обновлённые страницы профиля и отображения аватаров.

## Важно
1. Bucket остаётся приватным. Не включайте `r2.dev` Public Access.
2. `SUPABASE_ANON_KEY` задаётся как Worker Secret, не хранится в HTML.
3. Этот этап добавляет файловые API и переводит аватары на R2. Вложения и архивы можно прикреплять к сообщениям в чатах игрока и панели сотрудников. Worker проверяет доступ к обращению через Supabase RLS.
4. Перед публикацией замените `REPLACE-WITH-WORKER-SUBDOMAIN` в `msb-files.js` на адрес развёрнутого Worker.
5. Удаление старого аватара происходит после сохранения профиля и является best-effort. Старые объекты Supabase Storage не удаляются автоматически.

## Развёртывание
В Cloudflare Workers & Pages:
- Create Worker / upload project из папки `worker`.
- Установите R2 bucket binding: variable name `MSB_FILES`, bucket `msbuilders-files`.
- Добавьте Variables & Secrets:
  - `SUPABASE_URL` = `https://gabbwwgvepmiyoktlzzb.supabase.co`
  - Secret `SUPABASE_ANON_KEY` = публичный publishable/anon key из `supabase-config.js`.
- Разверните Worker и скопируйте его `https://<worker>.<subdomain>.workers.dev`.
- В `msb-files.js` замените placeholder на этот URL.
- Загрузите обновлённые файлы сайта на GitHub Pages.

## CORS
Worker разрешает `https://msbuilders.site` и `https://www.msbuilders.site`. Если сайт использует другой hostname, обновите CORS allowlist в `worker/src/index.js`.

## Ограничения первой версии
- Файлы чатов хранятся в R2, а в `chat_messages` записываются только метаданные и ключ объекта. Скачивание проверяет авторизацию и доступ к обращению. Ответы защищённых файлов имеют `Cache-Control: private, max-age=2592000` (30 дней) для кэша браузера. Это не удаляет файлы из R2 и не удаляет строки сообщений из PostgreSQL.
- Для архивов размером до 300 MiB в дальнейшем рекомендуется multipart upload, если потребуется надёжная загрузка больших файлов.


## Миграция чатов
После обновления сайта выполните обновлённый `chats-setup.sql` в Supabase SQL Editor. Он добавляет поле `attachments` к существующей таблице `chat_messages` без удаления сообщений.
