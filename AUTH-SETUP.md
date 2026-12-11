# Подключение страницы авторизации MS Builders

## Файлы
- `auth.html` — регистрация, вход и восстановление пароля.
- `supabase-config.js` — публичные параметры проекта Supabase.
- `account.html` — временная защищённая страница после входа (профиль добавим отдельно).

## 1. Добавить в репозиторий
Скопируйте все три HTML/JS-файла в корень репозитория `MSB-Shop` рядом с `index.html`.

После публикации страница будет доступна по адресу:
`https://msbuilders.site/auth.html`

## 2. Заполнить конфигурацию
В Supabase откройте Project Settings → API (или Data API / API Keys в зависимости от интерфейса).

Скопируйте:
- Project URL;
- publishable key (предпочтительно) или legacy `anon` key.

Вставьте их в `supabase-config.js`. Это публичные клиентские значения. Не вставляйте `service_role`, secret key, Resend API key или SMTP-пароль.

## 3. Настроить URL в Supabase
В Authentication → URL Configuration:
- Site URL: `https://msbuilders.site`
- Redirect URLs: `https://msbuilders.site/auth.html`
- Redirect URLs: `https://msbuilders.site/account.html`

## 4. Настроить Confirm sign up
В Authentication → Emails → Templates → Confirm sign up оставьте переменную `{{ .ConfirmationURL }}` в ссылке подтверждения.

## 5. Важно
Форма регистрации использует Supabase Auth. При подтверждении почты пользователь возвращается на `auth.html?verified=1`.
После успешного входа или регистрации с активной сессией выполняется переход на временную защищённую страницу `account.html`. Полноценный профиль и настройки добавим следующим этапом.

До публикации файлов и заполнения конфигурации авторизация не заработает.
