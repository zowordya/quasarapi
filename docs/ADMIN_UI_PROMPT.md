# Prompt: QuasarAPI Admin Console UI

Copy the block below into your design tool (v0, Lovable, Figma Make, Stitch, etc.). It is written in English because most design models follow English prompts more precisely. Ask for a Russian version if your tool is Russian-first.

---

You are a senior product designer + front-end engineer. Design and build the **admin console for QuasarAPI** — a private, self-hosted LLM API gateway (same category as OpenRouter / New-API / LiteLLM admin). The gateway gives teams one OpenAI-compatible endpoint and routes requests to multiple upstream providers (OpenAI-compatible, Anthropic Claude, Google Gemini) with fallback, circuit breakers, per-key budgets and usage tracking.

## Design direction

- Feel: **premium developer tool**, comparable to Linear, Vercel dashboard, Resend, Raycast — quiet, precise, expensive-looking. Not a generic SaaS template, no gradient hero banners, no emoji icons.
- Theme: dark-first. Deep neutral background (#0B0C0F → #121419 surfaces), 1px hairline borders (rgba(255,255,255,.08)), soft layered shadows, subtle inner glow on focus. Optional light mode via design tokens.
- Accent: a single electric accent — **violet→cyan gradient** used sparingly (active nav item, primary button, live sparkline, "live" dot). Success = emerald, warning = amber, danger = rose, muted = slate. Status colors only for status, never decoration.
- Typography: Inter or Geist for UI; JetBrains Mono / Geist Mono for IDs, keys, model names, token counts, latencies, URLs. Tabular numerals in all tables. Type scale 12/13/14/16/20/24/32, tight tracking on headings.
- Layout: left sidebar (collapsible, 240px) + content area with max-width 1200px. 8px spacing grid, 12–16px card radius, 20–24px page padding. Dense but breathable: tables with 44px rows, compact toolbars.
- Details that make it feel elite: skeleton loaders instead of spinners, empty states with a one-line explanation and a primary action, inline copy-to-clipboard with "Copied" toast, keyboard hint badges (⌘K), hover row highlights, sticky table headers, number formatting (12.4k tokens, $0.0184, 342 ms), relative timestamps with absolute on hover, micro-animations 150–200ms ease-out, subtle background grain or radial vignette.
- Accessibility: WCAG AA contrast, visible focus rings, 40px click targets, semantic table markup.

## Information architecture

Sidebar sections:

1. **Overview**
2. **Requests** (usage log)
3. **API Keys**
4. **Channels** (upstreams)
5. **Models & Pricing**
6. **Settings**

Top bar: environment badge ("local" / "production"), gateway health dot (green "Operational"), global search / command palette trigger (⌘K), admin token indicator.

## Screens

### 1. Overview
- Header: "Overview", time-range segmented control (1h / 24h / 7d / 30d), "Create API key" primary button.
- 4 KPI cards in a row: **Requests** (total, with delta vs previous period), **Error rate** (% with small trend arrow), **Tokens** (in / out stacked mini-bar), **Spend** (USD, 4 decimals).
- Main chart: requests over time as a smooth area chart with stacked series per channel (hover tooltip with exact counts, per-channel legend). Below it, a thin error overlay in rose.
- Right column cards: "Channels" — list of channels with type badge (OpenAI / Anthropic / Gemini), status dot (healthy / degraded / breaker open), p50 latency sparkline, share of requests %. "Top models" — table: model, requests, tokens, cost, with a mini bar.
- Bottom: "Recent requests" table (10 rows): time, key, model (mono), channel, status chip (OK / 429 / 5xx / timeout), tokens in→out, latency, cost. Click → opens the request in a right-side drawer with full detail (headers, error, upstream channel attempts).

### 2. Requests
- Filter toolbar: key (multiselect), model (combobox), channel, status (OK / error), stream (yes/no), date range, "Export CSV". Active filters as removable chips.
- Table columns: time, key, model, channel, status, stream icon, prompt tokens, completion tokens, cost, latency. Sorting on every numeric column. Row click → detail drawer.
- Status chips: OK (emerald), 429 rate limited (amber), 5xx (rose), timeout (rose outline), client disconnected (slate).
- Pagination: "Load more" or page numbers; row count summary.

### 3. API Keys
- Table: name, key prefix (mono, e.g. `sk-qua-…k9Qz`), budget progress bar ("$3.21 of $20.00", turns amber at 80%, rose when exhausted), status (Active / Disabled / Exhausted), created, last used, actions (edit budget, disable, revoke).
- **Create key modal**: name, optional budget (USD), "Create" → switches to a reveal state: large mono key in a copy box with a warning "This key will only be shown once", copy button, and a ready-to-paste client snippet (base URL + `curl` / Python tabs).
- Disable/revoke uses a confirm dialog with typed confirmation for revoke.

### 4. Channels
- Card grid, one card per channel: channel name, type badge, base URL (mono, truncated), masked API key with "configured / missing" indicator, enabled toggle, priority, model globs as chips (e.g. `claude*`, `anthropic/*`, `*`), model map if present.
- Health strip per card: circuit breaker state (Closed = healthy, Open = red with "retries in 42s" countdown), consecutive failures, last error (truncated, full on hover).
- "Test channel" button → inline result panel: latency, model used, returned text, tokens, error if any.
- "Add channel" button → modal/drawer with type selector (OpenAI-compatible / Anthropic / Gemini), base URL, API key (password field), models, priority, advanced (headers, model map, discover models). Note that saving writes to `config.yaml` and may require restart.

### 5. Models & Pricing
- Table: public model name (mono), alias → upstream model, serving channel(s) with priority order (1st, fallback), price per 1M tokens (prompt / completion), requests in the last 24h, total spend.
- Inline editable pricing fields; "Add alias" action.

### 6. Settings
- Sections as cards: Server (host, port, prefix), Routing (max attempts, retry statuses, breaker threshold & cooldown, request timeout), Pricing defaults, Danger zone (restart gateway, reset breaker states).
- Read-only values shown as mono text with an "Edit config.yaml" hint.

## Components to include
App shell (sidebar + topbar + content), card, KPI stat, data table (sticky header, sorting, row hover, skeleton), status chip, badge, button (primary / secondary / ghost / danger), input, select, combobox, multiselect, toggle, modal, drawer, toast, empty state, error state, tabs, segmented control, tooltip, command palette, sparkline, area chart, progress bar, code block with copy.

## Data sources (real API; wire these if the tool generates code)

All admin endpoints require `Authorization: Bearer <adminToken>`.

- `GET /admin/summary?hours=24` → `{ since, requests, errors, promptTokens, completionTokens, costUsd, byModel: [{ model, requests, prompt_tokens, completion_tokens, cost_usd }], byChannel: [{ channel, requests, errors }] }`
- `GET /admin/usage?limit=100&keyId=&status=` → array of `{ id, ts, key_id, key_name, model, channel, status: "ok"|"error", http_status, stream: 0|1, prompt_tokens, completion_tokens, cost_usd, latency_ms, error }`
- `GET /admin/keys` → `{ keys: [{ id, name, prefix, limitUsd, spentUsd, disabled, createdAt }] }`
- `POST /admin/keys` body `{ name, limitUsd? }` → `{ id, name, key, note, baseUrl }` (key shown once)
- `PATCH /admin/keys/:id` body `{ disabled?, limitUsd? }`; `DELETE /admin/keys/:id`
- `GET /admin/channels` → `{ channels: [{ id, type: "openai"|"anthropic"|"gemini", baseUrl, apiKey (masked), hasKey, enabled, priority, models: string[], modelMap, breaker: { open, failures, openUntil, lastError } }], aliases }`
- `POST /admin/channels/:id/test` body `{ model?, prompt? }` → `{ ok, channel, model, latencyMs, usage, content }` or `{ ok: false, error: { message } }`
- `GET /admin/config` → `{ server, routing, pricing }`
- `GET /v1/models` → `{ object: "list", data: [{ id, object: "model", created, owned_by }] }`

## Deliverables

1. Design tokens as CSS variables (colors, radii, spacing, typography, shadows, z-index).
2. High-fidelity screens for all 6 sections, desktop-first at 1440px, responsive down to 1024px; mobile shows a sensible collapse (sidebar → bottom sheet).
3. Key states covered: loading (skeletons), empty, error, breaker open, key exhausted, key reveal modal, request detail drawer, command palette.
4. Clean React + Tailwind (or plain HTML/CSS/JS if the tool prefers) with mock data in the exact API shapes above so it can be connected later without redesign.

Avoid: purple-gradient landing-page aesthetics, oversized hero sections, rounded-3xl cards, emoji, stock illustrations, more than one accent color, low-contrast gray-on-gray text.
