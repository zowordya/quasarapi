# QuasarAPI

## Platform
web

Public marketing site, model catalogue and documentation; authenticated user console and separate administrator console.

## Users and purpose
Primary: developers connecting AI agents and harness systems, including OpenCode, to models. Secondary: teams integrating AI into backend services and products. Bots are a tertiary use case, not the primary landing pitch. The public site must explain the gateway, let visitors inspect model availability and estimated prices, and lead to account creation and a first API key.

## Product truth
- OpenAI-compatible API with OpenAI-compatible, Anthropic and Gemini adapters.
- Configured routing, fallback on transient failures, circuit breaker and usage recording in SQLite.
- Users create model-scoped API keys; keys share the account token quota.
- Signup quota and catalogue availability come from server configuration. Prices are estimates; unknown prices must not be presented as zero.
- Online payment is not implemented. Administrators assign additional quota.
- OAuth availability depends on server configuration.
- Diagrams on the public landing are interactive explanations, never live monitoring or real billable requests.

## Stack
Existing Node.js/Fastify/TypeScript server and plain HTML/CSS/JavaScript client. Keep this stack and existing account/API behavior during the redesign.

## Confirmed visual brief, 2026-12-08
The user requests a developer-focused obsidian UI inspired by the craft of Linear, Vercel and Stripe: thin borders, subtle radial glows and masked grids, glass surfaces in a modular bento composition, curved architectural paths and animated beams with destination feedback. The user delegates remaining design decisions. Preserve the QuasarAPI product and brand identity.

## Constraints
Russian and English, dark and light themes, keyboard access, readable contrast, mobile layouts and a meaningful reduced-motion alternative. Do not invent customers, uptime, benchmarks, successful transactions or usage metrics.
