# QuasarAPI

Приватный OpenAI-совместимый шлюз к нескольким LLM-провайдерам (в духе RouterAPI / New-API / One-API): один API-ключ, один endpoint, маршрутизация по каналам с fallback, circuit breaker и журнал использования.

```
клиент (Cursor, Cline, Cherry Studio, openai-python, …)
   │  Authorization: Bearer sk-qua-…   model: "claude-sonnet"
   ▼
QuasarAPI  ──► аутентификация ключа, бюджет, роутинг, usage/cost в SQLite
   │
   ├── channel "anthropic"  (Claude Messages API)     ─┐
   ├── channel "openrouter" (OpenAI-совместимый)       ├─► при 429/5xx/timeout — следующий канал
   ├── channel "gemini"     (generateContent API)     ─┘
   └── channel "local"      (vLLM / LiteLLM / …)
```

## Возможности

- **Единый OpenAI-формат**: `POST /v1/chat/completions` (обычный и `stream: true`), `GET /v1/models`, `GET /v1/models/:id`.
- **Три типа адаптеров** — `openai` (passthrough: OpenAI, OpenRouter, DeepSeek, vLLM, LiteLLM, ProxyAPI…), `anthropic`, `gemini`. Anthropic и Gemini конвертируются в OpenAI-формат и обратно: system, изображения, PDF (Anthropic), tools / tool_choice / tool-результаты, стриминг, usage.
- **Роутинг**: модель → каналы по glob-шаблонам (`claude-*`, `google/*`, `*`), приоритеты, до `maxAttempts` попыток, retry на 429/5xx/timeout, **circuit breaker** на канал.
- **Ключи и бюджет**: выпуск ключей через admin API, у каждого ключа опциональный лимит в USD; при исчерпании — `402 insufficient_quota`.
- **Usage и стоимость**: журнал каждого запроса (модель, канал, токены, стоимость, задержка, ошибка), сводка по моделям и каналам.
- **Ноль нативных зависимостей**: Fastify + `node:sqlite` (Node ≥ 22.13).

## Быстрый старт

```bash
npm install
cp .env.example .env        # вписать ключи провайдеров и QUASAR_ADMIN_TOKEN
npm run build && npm start  # или npm run dev (hot reload)
```

Шлюз поднимется на `http://127.0.0.1:8787`, base URL для клиентов — `http://127.0.0.1:8787/v1`.

Создайте ключ пользователю:

```bash
curl -X POST http://127.0.0.1:8787/admin/keys \
  -H "Authorization: Bearer $QUASAR_ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"artem","limitUsd":20}'
# → {"id":1,"name":"artem","key":"sk-qua-...","note":"Save this key now..."}
```

Первый запрос:

```bash
curl http://127.0.0.1:8787/v1/chat/completions \
  -H "Authorization: Bearer sk-qua-..." \
  -H "Content-Type: application/json" \
  -d '{"model":"claude-sonnet","messages":[{"role":"user","content":"Привет!"}]}'
```

```python
from openai import OpenAI
client = OpenAI(base_url="http://127.0.0.1:8787/v1", api_key="sk-qua-...")
r = client.chat.completions.create(model="gpt-4o", messages=[{"role":"user","content":"Привет!"}])
```

## Конфигурация — `config.yaml`

```yaml
server: { host: 127.0.0.1, port: 8787, prefix: /v1 }
database: ./data/quasar.db
adminToken: ${QUASAR_ADMIN_TOKEN}

routing:
  maxAttempts: 3                 # сколько каналов пробовать на запрос
  retryOnStatus: [429, 500, 502, 503, 504, 529]
  circuitBreaker: { failures: 3, cooldownSec: 60 }
  requestTimeoutSec: 300

channels:
  - id: openrouter
    type: openai                 # openai | anthropic | gemini
    baseUrl: https://openrouter.ai/api/v1
    apiKey: ${OPENROUTER_API_KEY}
    models: ["*"]                # какие имена моделей обслуживает канал (glob)
    priority: 10                 # меньше = раньше
    discoverModels: true         # каталог /models для GET /v1/models
  - id: anthropic
    type: anthropic
    baseUrl: https://api.anthropic.com
    apiKey: ${ANTHROPIC_API_KEY}
    models: ["anthropic/*", "claude*"]
    priority: 1
  - id: local
    type: openai
    baseUrl: http://127.0.0.1:8000/v1
    apiKey: ${CUSTOM_OPENAI_API_KEY}
    models: ["local/*"]
    modelMap: { "local/qwen": "Qwen/Qwen3-32B" }   # подмена имени для этого канала
    enabled: false

modelAliases:                    # публичное имя -> upstream-имя
  "claude-sonnet": "anthropic/claude-sonnet-4.5"

pricing:                         # $ за 1M токенов, только для статистики
  "anthropic/claude-sonnet-4.5": { prompt: 3.0, completion: 15.0 }
```

- `${VAR}` подставляется из окружения; `.env` загружается автоматически.
- Канал без `apiKey` или с `enabled: false` пропускается (видно в `GET /admin/channels`).
- Порядок попыток: сначала каналы с меньшим `priority`, затем по порядку в конфиге. Для канала с `*` ставьте больший priority, чтобы он был запасным.

## Admin API (`Authorization: Bearer <adminToken>`)

| Метод | Путь | Что делает |
|---|---|---|
| GET | `/admin/keys` | список ключей (лимит, потрачено, disabled) |
| POST | `/admin/keys` | `{name, limitUsd?}` → новый ключ (показывается один раз) |
| PATCH | `/admin/keys/:id` | `{disabled?, limitUsd?}` |
| DELETE | `/admin/keys/:id` | отключить ключ |
| GET | `/admin/keys/:id/usage` | журнал запросов ключа |
| GET | `/admin/usage?limit=100&keyId=&status=` | журнал всех запросов |
| GET | `/admin/summary?hours=24` | сводка: запросы, ошибки, токены, стоимость по моделям/каналам |
| GET | `/admin/channels` | каналы, состояние circuit breaker, алиасы |
| POST | `/admin/channels/:id/test` | `{model?, prompt?}` — пробный запрос через конкретный канал |
| GET | `/admin/config` | эффективная конфигурация |

## Ответы об ошибках

Всегда в формате OpenAI: `{"error":{"message","type","code","param"}}`.

| Код | Ситуация |
|---|---|
| 401 `invalid_api_key` | нет/неверный ключ |
| 402 `insufficient_quota` | исчерпан бюджет ключа |
| 404 `model_not_found` | модель не матчится ни одним каналом (в сообщении — почему каналы пропущены) |
| 400 / 413 / 422 | ошибка в запросе — пробрасывается от upstream без retry |
| 429 / 502 `upstream_error` | все каналы не ответили (в сообщении — список каналов и последняя ошибка) |

Заголовок ответа `X-Upstream-Channel` показывает, какой канал обслужил запрос.

## Разработка

```bash
npm run typecheck   # tsc --noEmit
npm test            # = npm run build && node scripts/smoke.mjs
```

`scripts/smoke.mjs` поднимает мок-upstream (OpenAI/Anthropic/Gemini), шлюз на портах 18080/18081 и проверяет 29 сценариев: auth, fallback, стриминг, tools, каталог моделей, бюджет, usage/стоимость.

### Структура

```
src/
  index.ts            запуск Fastify, обработчик ошибок
  config.ts           config.yaml + .env + ${VAR}
  db.ts               node:sqlite: ключи и usage
  auth.ts             Bearer-аутентификация (/v1 — ключи, /admin — adminToken)
  router.ts           модель -> каналы, glob, circuit breaker
  pricing.ts          оценка токенов и стоимость
  sse.ts              разбор/сборка SSE
  http.ts             fetch с таймаутом
  providers/          openai.ts (passthrough), anthropic.ts, gemini.ts
  routes/             chat.ts, models.ts, admin.ts
```

## Что дальше (roadmap)

- Оплаты и баланс в рублях (ЮKassa / Robokassa), самостоятельная регистрация
- `/v1/embeddings`, `/v1/responses`, изображения и аудио
- Веб-кабинет и админка
- Postgres вместо SQLite, несколько инстансов


## Веб-сервис и аккаунты

Публичные страницы: `/` — главная, `/models` — каталог, `/docs` — инструкция подключения. Они не требуют регистрации. `/app` — личная консоль, `/console` — админка. Интерфейсы поддерживают светлую и тёмную темы.

Регистрация по email и паролю выдаёт 10 000 токенов однократно (настройка `QUASAR_SIGNUP_TOKENS`, `0` отключает выдачу). Пользователь самостоятельно создаёт ключи с выбранными моделями. Все ключи имеют общий запас аккаунта. Подтверждение почты, восстановление пароля и платежи пока не подключены. Регистрация ограничена пятью попытками в час на IP; это базовое ограничение, а не гарантия уникальности человека. Вход ограничен 20 попытками за 15 минут на IP и на логин.

Первый запуск создаёт администратора `admin` / `admin`; можно заранее задать `QUASAR_ADMIN_LOGIN` и `QUASAR_ADMIN_PASSWORD`. Эти переменные не меняют пароль уже созданного аккаунта. Административный Bearer-токен из `config.yaml` сохранён для совместимости API. Тестовые данные входа и `qwerty` предназначены для локальной разработки.

Сессии хранятся на сервере, действуют семь дней, cookie имеет HttpOnly и SameSite=Lax. Для публикации задайте `QUASAR_PUBLIC_URL=https://ваш-домен` и используйте HTTPS. Изменяющие запросы веб-консоли передают `X-Quasar-Client: 1` и сессионный `X-CSRF-Token`. Секреты и session cookie нельзя включать в журналы внешнего reverse proxy.

### Google OAuth

Создайте OAuth-клиент типа Web Application в Google Cloud, задайте `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` и `QUASAR_PUBLIC_URL`. Разрешённый redirect URI — `${QUASAR_PUBLIC_URL}/auth/google/callback`. Затем перезапустите сервер. Пока конфигурация отсутствует, кнопка Google скрыта. Существующий аккаунт с тем же email автоматически не объединяется: войдите паролем и нажмите «Привязать Google». Реальный Google-вход требует ваших OAuth-данных; тесты проверяют обработчики с имитацией ответов Google.

### Ключи провайдеров и модели

Администратор создаёт канал в «Каналы», указывает тип, адрес API, официальный ключ, модели и приоритет. OpenAI использует базовый адрес с `/v1`, Anthropic — адрес сервера, Gemini — адрес сервера либо `/v1beta`. Каналы применяются сразу и сохраняются в SQLite. Приоритет меньше — канал пробуется раньше. В «Модели и цены» редактируются публичные алиасы и оценочные цены в USD за миллион токенов. Названия моделей должны совпадать с доступными у вашего провайдера; значения в начальном конфиге — примеры, а не проверенная текущая доступность.

Настройки провайдеров шифруются AES-256-GCM. Ключ шифрования берётся из `QUASAR_ENCRYPTION_KEY` либо создаётся в `quasar.secret` рядом с базой. Сделайте резервную копию базы **и** ключа; без ключа расшифровка невозможна. При миграции старые JSON-настройки шифруются, существующие API-ключи остаются административно выпущенными и никому автоматически не назначаются.

### Учёт квоты

Перед запросом атомарно резервируется оценка входа и максимального ответа для возможных каналов. Это предотвращает выдачу одной доступной квоты нескольким параллельным запросам. Для аккаунтов разрешён `n=1`, запрос до 256 KiB и максимальный ответ от 1 до 8192 токенов (по умолчанию 1024). Уменьшите `max_tokens`, если квоты не хватает на резерв. Полученный usage списывается с аккаунта; при отсутствии usage запись помечается оценочной. Если провайдер расходует больше оценочного резерва, фактическое потребление учитывается полностью и может превысить квоту; последующие запросы блокируются. Это ограничение шлюза, не гарантия итогового счёта провайдера. Поведение провайдера и стоимость разных типов токенов могут отличаться.

Незавершённые резервы после истечения срока учитываются консервативно как оценочный расход. Это защищает от многократного бесплатного повторения запросов после аварии. Ошибочные потоки с полученным usage также учитываются. Старые административные ключи сохраняют прежний денежный лимит и не получают аккаунтную квоту. Каталог не означает, что на провайдерском аккаунте есть баланс: реальную оплату и остаток контролирует администратор у поставщика.

### Новые HTTP-маршруты

- Публичные: `GET /public/models`, `GET /auth/options`, `POST /auth/register`, `POST /auth/login`, `POST /auth/admin/login`, `GET /auth/google/start`, `GET /auth/google/callback`.
- Сессионные: `GET /auth/session`, `POST /auth/logout`, `GET /account/me`, `GET /account/models`, `GET|POST /account/keys`, `DELETE /account/keys/:id`, `GET /account/usage`, `GET /account/analytics?days=1|7|30`, `GET /account/quota-log`, `GET|PUT /account/config`.
- Административные: `GET /admin/users`, `PATCH /admin/users/:id` (quota, disabled), `GET /admin/users/:id/quota-log`, `POST /admin/channels`, `PATCH /admin/channels/:id`, `PUT /admin/models` (aliases, pricing).

Аналитика считает обращения к каналам, включая резервные попытки, и строится по всем записям выбранного периода. История показывает последние 100 строк. Дневные графики используют UTC. API не хранит текст промптов и ответов в usage.

`npm test` выполняет сборку, прежние smoke-проверки и тест аккаунтного сервиса: изоляция ключей, CSRF, квоты и параллельные запросы, сессии, шифрование, создание провайдеров и OAuth с имитацией. Реальных запросов к платным провайдерам тесты не делают.


## Языки интерфейса и оформление

Главная, каталог, документация, личная консоль и админка поддерживают RU/EN. Переключатель в шапке сохраняет выбор в localStorage; параметр `?lang=ru` или `?lang=en` также устанавливает язык. Даты и числа в пользовательской статистике форматируются с учётом языка. API-идентификаторы, ключи, примеры кода и сообщения пользователей не переводятся. Словарь и обработка динамических элементов находятся в `public/i18n.js`.

Логотип — собственный векторный `public/logo.svg`, также используется как favicon. Сохранены чёрно-жёлтая палитра и обе темы. По структуре приложенного макета дополнены журнал запросов (фильтры, CSV, подробности одной попытки), редактор алиасов/цен и примеры Python/curl/JavaScript. Демонстрационные метрики и несуществующий Docker-образ из макета в рабочий интерфейс не перенесены.


## Gemini 4 Hydrogen / Interactions

Канал `gemini` настроен на `https://generativelanguage.googleapis.com`, режим `geminiApi: interactions`. Реальный запрос идёт в `/v1beta/interactions` с заголовком `Api-Revision: 2026-05-20`. Публичные алиасы `gemini` и `gemini-hydrogen` указывают на `google/gemini-4-hydrogen`; прямое имя `gemini-4-hydrogen` также доступно. В `.env` задайте `GEMINI_API_KEY` и перезапустите сервер либо сохраните официальный ключ в админке в канале Gemini. Значение переменной не является самим ключом. Настройка ключа через админку имеет приоритет над `.env`.

Interactions используется в stateless-режиме (`store: false`) с полной передаваемой историей. Поддержаны текстовые сообщения, system/developer, ограничения ответа, JSON-ответ и преобразование SSE в OpenAI-формат. В usage учитывается общий `total_tokens`, включая скрытые токены рассуждения; cached input повторно не добавляется. В этом режиме tools, structured output и мультимодальный ввод пока возвращают 400 с указанием переключить канал на `generateContent`. Этот прежний режим сохранён для совместимости и выбирается в форме канала.

Настоящий вызов Google и наличие баланса на его аккаунте требуют реального ключа. Автоматические тесты Interactions используют локальный имитатор и не отправляют запросы в Google. Цены для новой модели не заданы: перед использованием денежного учёта установите актуальные цены в админке.

## Готовый пример подключения и первый ответ

На главной и в документации пример собирается для выбранной доступной модели, сообщения и языка: Python, JavaScript, cURL или PowerShell. Генератор не выполняет запрос и использует заглушку YOUR_QUASAR_KEY. Выбранная модель передаётся в регистрацию и предвыбирается при создании ключа.

В обзоре кабинета есть необязательные шаги до первого ответа. Их можно скрыть и вернуть кнопкой «Начало работы». Состояние берётся из защищённого `GET /account/onboarding`: учитываются активные ключи и успешные запросы за всю историю аккаунта. Проверка модели отправляется только вручную; по умолчанию ответ ограничен 128 токенами, лимит можно изменить. При ошибке введённое сообщение сохраняется.


## Подключение агента или сервиса

Основной сценарий QuasarAPI — AI-агенты и harness-системы, второй — бэкенды AI-сервисов. В генераторе примеров на главной, в документации и после первого ответа доступны конфигурации OpenCode 1/2, Python, JavaScript и другие форматы. Выбирайте конфигурацию своей версии OpenCode и объединяйте её с существующим файлом. Ключ задаётся через OPENAI_API_KEY, а не в JSON-конфигурации. Форматы сверены с официальными руководствами [OpenCode 1](https://opencode.ai/v1/docs/providers/) и [OpenCode 2](https://opencode.ai/docs/providers/).

Используется OpenAI-совместимый chat/completions. Responses API сервером не реализован; tools и потоковые ответы зависят от модели и адаптера. Автоматический выбор лучшей модели по названию сценария не выполняется. Старые goal=cursor и goal=script в ссылках/предпочтениях читаются как agent и service соответственно.
