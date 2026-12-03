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
