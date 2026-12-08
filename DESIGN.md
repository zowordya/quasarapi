# QuasarAPI design system

## Audit fixes — 2026-12-09

Render the public offer and navigation before optional catalogue, API-prefix and signup-quota responses. Refresh only dependent areas, preserve drafts, selected formats/filters and reading position. Until the prefix is confirmed, show a placeholder and disable example copying rather than presenting a guessed endpoint as authoritative.

Connection examples start with Agent / Service and two or three primary formats; other formats remain available in a secondary select. Keep 14–16px instructional labels and the shared syntax editor. Model cards distinguish an API ID/alias from the upstream ID configured in routing; neither the alias nor the upstream ID proves which model actually generated an answer.

Quota requests are persisted per account with a single pending request. The administrator reviews them in Users, adjusts quota separately, then closes the request. Access-help requests are public, rate limited and use a generic acknowledgement; they never change passwords or prove account ownership. Never promise automatic token grants, automatic password recovery or a response deadline.

Searchable selects connect the focused combobox to its listbox, preserve text editing keys, skip disabled options and clear stale active descendants. Labels focus the visible trigger, and native validity messages are linked to it. Shared scripts use ordered defer; dependent inline theme setup waits for DOMContentLoaded.

## Direction

Primary audience: AI-agent and harness developers (including OpenCode). Secondary: teams building AI-backed services. Bots are tertiary. The landing, request diagram, signup goal, account onboarding and examples must keep that order. Cursor/IDE and pet-project messaging are not the product positioning.

User-directed redesign of 2026-12-08. A developer-facing obsidian interface inspired by the finish of Linear, Vercel and Stripe, with the existing QuasarAPI mark and a restrained warm yellow action color. This supersedes the earlier flat graphite marketing composition. Product truth and the existing stack remain binding (PRODUCT.md).

## Tokens and type

Code samples use the local widgets.js bundle (highlight.js core plus JavaScript, Python, JSON, bash, PowerShell and INI grammars), semantic editor colors for both themes, a filename header and non-selectable line gutter. Copy actions use the original generated source. Never insert unescaped provider/model/prompt HTML. Code in fenced assistant replies follows the same treatment; literal API keys and standalone URLs remain plain monospace values.

Selects use one shared combobox presentation across site, account and administrator forms. Preserve the native select as the form value source; surface search for longer lists, keyboard selection, Escape, disabled state, and a portal inside the dialog top layer when used in a modal. Native options and existing change handlers stay authoritative. The connection builder is a single workspace containing form fields, language tabs and editor, with one bordered outer surface and clear internal dividers.

- Dark page: #09090B. Primary text: #FAFAFA. Secondary text: #A1A1AA. Action and beam: #F5E76B.
- Decorative card borders: rgba(255,255,255,0.08); controls retain stronger boundaries and keyboard focus.
- Core semantic tokens live in tokens/quasar.json and generate public/tokens.css. Theme-specific material variables in site.css own translucency, inner top-edge reflection, connector lines, grid dots and ambient illumination.
- Self-hosted Manrope supports Russian and English. Headings are geometric, restrained, high contrast, with tracking no tighter than -0.04em. Monospace is reserved for code, technical IDs and numeric comparison data. Readable marketing text uses Manrope.
- Public roles: body 18px (mobile 16px), hero lead 22px (mobile 18px), CTA 16px, supporting offer 16px (mobile 15px), model metadata and code 14px. Do not shrink explanatory text or primary actions into 11–12px footnotes.
- Account reading scale is in `public/app.css`, loaded after `public/ui.css` only in `public/app.html`. Administrator console styles live in `public/admin.css`, loaded after `public/ui.css` only in `public/console.html` (`Operate` mode: dense tabular data, restrained semantic statuses, inline validation, real breaker/usage breakdowns).
- Dark is the default; the existing light theme remains supported. All readable text and meaningful controls must remain legible on the composed glass surfaces.

## Composition

The landing is a Persuade surface for a visitor who may not know API terminology. A two-column first viewport puts the plain-language offer and free-start action beside the interactive request diagram. On phones the same information stacks in reading order. Next come a concrete explanation of what the product enables, three steps to a first response without code, currently connected models, developer integration, FAQ and the same final action.

Do not return to a centred headline above a wall of equally important technical bento cards. Technical implementation details (SQLite, raw usage fields, internal configuration) do not lead the marketing story. Public model previews contain connected models with one action; upstream IDs, copy tools and comparison belong to the catalogue. Never invent throughput, latency, success rates, customers or testimonials.

Glass is reserved for the diagram and calculation workspace: a stable translucent surface, thin complete border and one inner top-edge highlight. Keep blur to 16px without nested glass layers. The masked dot field belongs to the architecture canvas. Beams remain the one authored motion moment.

Catalogue, documentation, account entry and console use the same semantic palette, font and border language; operational surfaces remain calmer than the landing. The console keeps actual charts, quotas and data tables, never promotional sample metrics.

## Visualization grammar

- SVG icons share the QuasarUI outline system. HTML nodes retain readable labels and SVG curves connect them in normalized coordinates.
- Client → gateway → primary provider → gateway → usage recording is the ordinary explanatory sequence.
- Fallback first illustrates a transient primary failure, then travels through the configured reserve channel before usage recording. This is a routing illustration, not a provider availability promise.
- Beams animate stroke dash offset. Arrival triggers a brief border glow and a sampled damped spring on the destination node. No layout properties are animated.
- The diagram states explicitly that it makes no API requests. Route mode and pause are real buttons with pressed states and accessible names. A persistent text equivalent explains the selected route.
- Pause cancels running animations and timers. Reduced motion uses a static selected route and text. Intersection and page visibility suspend offscreen work. Language re-render disposes observers, media listeners and animations before replacing the component.
- Reuse the same line, node, field and code vocabulary for future visualizations. Every chart or metric in the account console must derive from real account data.

## Quality floor

Keep the original account/API behavior, search and retry flows. Test RU/EN, both themes, keyboard focus, a 320px layout and reduced motion. Thin decorative borders may be subtle; text, control labels and focus indicators may not be. Tables scroll within their container. Never turn a source detector result into a claim of full accessibility or absence of all bugs.

## Connection builder and activation — 2026-12-08

Public examples use the shared QuasarUI.connectionSamples builder for Python, JavaScript, bash/zsh cURL and PowerShell. Generate from a real available model, a user-editable message and the current API base URL. Never embed actual credentials in the public generator or send a request automatically. An empty prompt or empty available-model list disables copying. Keep model selection through the documentation → registration → key-creation path; never put API keys in query parameters.

Account onboarding is optional and can be hidden/restored per account. GET /account/onboarding derives active keys and the first successful request from server data across the entire account history. Failures must not complete the first-response step. Pending steps describe actions; completed steps describe confirmed outcomes.

The connection test has a default 128-token output limit, editable before sending. State explicitly that a manually sent request consumes the shared quota. Preserve the message on failure, provide status-specific recovery, and disable mutable controls while a request is pending. Language changes preserve the transcript and draft. Keep full API keys in page memory only, as in the existing one-time key display flow.

## Model comparison and request inspection

The catalogue uses a collapsible calculation workspace and a compact fixed selection tray for up to three models. Selected cards carry a full accent border. Technical identifiers and prices use monospace typography; comparison tables scroll inside their own region on narrow screens. Filters, selection and valid workloads are shareable through the URL. No external benchmarks or inferred capabilities are shown.

Account history exposes real attempt metadata, filters and a scoped CSV export. Detail dialogs follow the shared surface and divider system, with a single-column mobile definition list. See `docs/MARKET_RESEARCH_2026-12-08.md` for evidence and validation.

## Brand mark — readability revision

The production mark is `public/logo.svg`: a bold four-point quasar core, one tilted orbit and two opposing polar jets. The orbit has a deliberate negative-space gap around the core instead of intersecting thin details. Use #F5E76B on a transparent background; no backplate, frame or glow is part of the mark. The same SVG supplies the favicon and in-product marks. `public/logo.png` remains the original reference image and is not the production source.

Wide public header (1440px+): 56px mark and 30px wordmark. Standard desktop: 52px/28px; compact layouts keep the existing breakpoint behavior with 44/40/34px marks. Console branding is 44px desktop and 36px mobile. The revision is limited to the brand asset and brand selectors and preserves the current goal picker and onboarding behavior.

Size and theme specimen: `docs/brand/logo-preview.html`. Reviewed at 16/32/40/56/128px on dark/light surfaces, plus the live header at 1920px and320px. SVG parsed as XML; Impeccable detector returned `[]`. No application logic changed.

## Provider configuration — 2026-12-08

The administrator channel editor is a two-column connection and model-selection workspace. Base URL, adapter type and provider key feed a server-side model-list request before saving; existing channels fetch automatically on opening. Search, selected-only view, bulk selection across matches, and manual IDs/globs support large providers. Up to5000 allowed model IDs are persisted; only the first150 matching cards render at once. Channel overview cards show six tags plus a remainder count.

Routing controls are progressively disclosed. Priority explains lower-first order and tie behavior; per-channel model maps use paired inputs instead of JSON. Manual patterns, enabled state, Gemini mode and background discovery carry contextual help. Discovery alone does not save settings or send completion requests. Public discovery results respect the channel model allowlist. Existing provider credentials are reused only on the same origin and adapter; changing either requires key re-entry.

Validation and source: `docs/PROVIDER_SETUP_2026-12-08.md`.
