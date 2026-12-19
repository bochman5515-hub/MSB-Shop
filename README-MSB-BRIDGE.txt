# MS Builders — пакет 1: Supabase + Cloudflare Worker API

Пакет добавляет серверную основу для будущего плагина MSB Bridge на Purpur.
Он не содержит Java-плагин и не меняет PlayerPoints, Vault, DiscordSRV или XP-бота.

## Состав

- `msb-bridge-setup.sql` — аддитивная миграция Supabase.
- `worker/src/index.js` — полный Worker с существующими R2 маршрутами и новыми MSB Bridge API.
- `README-MSB-BRIDGE.txt` — эта инструкция.

## 1. Supabase

1. Открой Supabase → SQL Editor.
2. Создай New query.
3. Вставь `msb-bridge-setup.sql`.
4. Выполни один раз.
5. Проверь, что созданы таблицы:
   - `minecraft_links`
   - `minecraft_link_codes`
   - `minecraft_stats`

Миграция рассчитана на текущую схему `profiles` из проекта MSB-Shop, где уже существуют `id`, `minecraft_username` и `updated_at`.
Если фактическая таблица отличается, сначала остановись и проверь схему, не запускай SQL вслепую.

## 2. Cloudflare Worker

Файл `worker/src/index.js` заменяет текущий Worker целиком, сохраняя действующие R2 endpoints:
- `POST /upload`
- `GET /public/...`
- `GET /file/...`
- `DELETE /object/...`

И добавляет:
- `POST /msb/link/request`
- `POST /msb/link/claim`
- `POST /msb/player/sync`
- `GET /msb/player/me`

### Обязательные Worker secrets

Cloudflare → Workers & Pages → `msbuilders-files` → Settings → Variables and Secrets:

| Имя | Тип | Значение |
|---|---|---|
| `SUPABASE_SERVICE_ROLE_KEY` | Secret | Supabase service_role secret key |
| `MSB_BRIDGE_SECRET` | Secret | Случайная длинная строка для связи Purpur ↔ Worker |

Оставь уже существующие:
- `SUPABASE_URL`
- `SUPABASE_ANON_KEY`
- R2 binding `MSB_FILES`

`SUPABASE_SERVICE_ROLE_KEY` нельзя добавлять в GitHub, HTML, JS сайта, конфиги плагина или сообщения. Он хранится только как Worker secret.
`MSB_BRIDGE_SECRET` будет храниться как Worker secret и в конфиге только на сервере Purpur. Не используй его в браузере.

После добавления секретов Worker должен быть опубликован новым deployment. Так как у вас Cloudflare Workers подключён к GitHub, обычный push/commit в подключённую ветку может запускать сборку автоматически. Проверь, что новый deployment имеет статус Ready.

## 3. API-контракт

### 3.1 Создать код привязки

Запрос из авторизованного браузера:

`POST /msb/link/request`

Headers:
`Authorization: Bearer <Supabase access_token>`

Body не требуется.

Ответ:
```json
{
  "code": "MSB-ABCDE",
  "expires_at": "2026-12-19T20:05:00.000Z",
  "command": "/link MSB-ABCDE"
}
```

Код одноразовый, срок действия — 5 минут. В базе хранится только SHA-256 hash кода.

### 3.2 Подтвердить привязку

Запрос только от плагина Purpur:

`POST /msb/link/claim`

Headers:
`X-MSB-Bridge-Key: <MSB_BRIDGE_SECRET>`

Body:
```json
{
  "code": "MSB-ABCDE",
  "minecraft_uuid": "0123456789abcdef0123456789abcdef",
  "minecraft_username": "PlayerName"
}
```

UUID передаётся без дефисов. Worker вызывает SQL RPC `msb_claim_minecraft_link`, который атомарно проверяет срок, одноразовость и уникальность привязки.

### 3.3 Синхронизация статистики

`POST /msb/player/sync`

Headers:
`X-MSB-Bridge-Key: <MSB_BRIDGE_SECRET>`

Body:
```json
{
  "minecraft_uuid": "0123456789abcdef0123456789abcdef",
  "minecraft_username": "PlayerName",
  "player_points": 1250,
  "vault_balance": 4500.0,
  "playtime_seconds": 123456,
  "advancements_completed": 42,
  "advancements_total": 120
}
```

Worker принимает статистику только для уже привязанного UUID. Данные записываются в `minecraft_stats`; имя также синхронизируется в `profiles.minecraft_username`.

### 3.4 Прочитать статистику своего аккаунта

`GET /msb/player/me`

Headers:
`Authorization: Bearer <Supabase access_token>`

Возвращает только статистику текущего авторизованного пользователя.

## 4. Схема синхронизации: только вход и выход

Выбранный режим:
- При входе: плагин отправляет текущий snapshot (балансы, накопленное время, достижения).
- При выходе: плагин добавляет длительность текущей сессии к локальному итогу и отправляет новый snapshot.

Ограничение выбранного режима: если сервер аварийно завершится до PlayerQuitEvent, время последней незакрытой сессии может быть потеряно. Для первого релиза это принятое упрощение; позднее можно добавить периодический checkpoint.

## 5. Важные замечания перед запуском

1. В `minecraft_stats` Vault хранится отдельным числовым значением, поскольку вы подтвердили вторую валюту.
2. Worker API не подключается напрямую к MySQL PlayerPoints. Значения получает MSB Bridge через API плагинов.
3. Worker не содержит API XP-бота в этом пакете. Discord будет следующим этапом.
4. На этом этапе `/msb/player/sync` должен вызываться только плагином; не вызывай его из публичного сайта.
5. Не запускай тесты привязки на реальном аккаунте до установки плагина: без `/link` код не будет подтверждён сервером.
6. Проверь RLS и результаты SQL в Supabase перед публикацией публичного профиля.

## 6. Проверка после публикации

- `POST /msb/link/request` без токена должен вернуть 401.
- `POST /msb/link/claim` без `X-MSB-Bridge-Key` должен вернуть 401.
- `POST /msb/player/sync` без bridge key должен вернуть 401.
- `GET /msb/player/me` без токена должен вернуть 401.
- Главный адрес Worker может возвращать `Not found` — это нормально.
- Существующие загрузки и скачивания R2 должны продолжить работать.

Пока не запускай sync тестовым UUID: сначала соберём MSB Bridge и проверим реальные данные Purpur.
