# MS Builders — Cloudflare R2 integration (v1)

## Что включено
- Cloudflare Worker с R2 binding `MSB_FILES` к bucket `msbuilders-files`.
- Проверка Supabase access token через `/auth/v1/user`.
- Загрузка аватаров до 512 KiB, фотографий портфолио до 10 MiB, вложений до 25 MiB, архивов до 300 MiB.
- Публичная выдача только `avatars/` и `portfolio/`.
- Удаление только собственных объектов.
- Обновлённые страницы профиля и отображения аватаров.

## Важно
1. Bucket остаётся приватным. Не включайте `r2.dev` Public Access.
2. `SUPABASE_ANON_KEY` задаётся как Worker Secret, не хранится в HTML.
3. Этот этап добавляет файловые API и переводит аватары на R2. Интерфейс прикрепления архивов/вложений к обращениям ещё не добавлен; для этого потребуется отдельная интеграция с проверкой прав по категориям обращений.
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
- `attachment` и `archive` сейчас доступны владельцу объекта через API; скачивание защищённых файлов и делегированный доступ сотрудникам/участникам обращения будут добавлены вместе с UI и проверкой `chat_conversations`.
- Для архивов размером до 300 MiB в дальнейшем рекомендуется multipart upload, если потребуется надёжная загрузка больших файлов.
