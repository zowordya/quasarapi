import type { FastifyInstance } from "fastify";
import type { AppConfig } from "../config.js";
import type { Store } from "../db.js";
import { ApiError } from "../errors.js";
import { providers } from "../providers/index.js";
import { Router } from "../router.js";

export function registerAdminRoutes(app: FastifyInstance, cfg: AppConfig, store: Store, router: Router): void {
  const maskKey = (k: string) => (k ? `${k.slice(0, 6)}…${k.slice(-3)}` : "");

  // ---------------------------------------------------------- channels

  app.get("/admin/channels", async () => {
    const breakers = new Map(router.snapshot().map((b) => [b.id, b]));
    return {
      channels: cfg.channels.map((ch) => ({
        id: ch.id,
        type: ch.type,
        baseUrl: ch.baseUrl,
        apiKey: maskKey(ch.apiKey),
        hasKey: !!ch.apiKey,
        enabled: ch.enabled,
        priority: ch.priority,
        models: ch.models,
        modelMap: ch.modelMap ?? {},
        breaker: breakers.get(ch.id) ?? { open: false, failures: 0, openUntil: null, lastError: null },
      })),
      aliases: cfg.modelAliases,
    };
  });

  // Проверка канала: минимальный запрос через конкретный канал (минуя роутер).
  app.post<{ Params: { id: string }; Body: { model?: string; prompt?: string } | undefined }>(
    "/admin/channels/:id/test",
    async (req) => {
      const channel = cfg.channels.find((c) => c.id === req.params.id);
      if (!channel) throw ApiError.notFound(`Channel "${req.params.id}" not found`);
      if (!channel.apiKey) throw ApiError.badRequest(`Channel "${channel.id}" has no apiKey`);

      const model = req.body?.model ?? firstConcreteModel(channel) ?? "gpt-4o-mini";
      const started = Date.now();
      try {
        const result = await providers[channel.type].chat({
          channel,
          model: channel.modelMap?.[model] ?? model,
          body: { model, messages: [{ role: "user", content: req.body?.prompt ?? "Reply with the single word: ok" }], max_tokens: 16 },
          signal: new AbortController().signal,
          timeoutMs: 60_000,
        });
        if (!result.ok) {
          return { ok: false, channel: channel.id, model, status: result.status, latencyMs: Date.now() - started, error: result.error.error };
        }
        if (!("json" in result)) {
          await result.stream.cancel();
          throw ApiError.badRequest("Channel returned a stream; expected JSON");
        }
        const json = result.json as { choices?: Array<{ message?: { content?: string } }>; usage?: unknown };
        return {
          ok: true,
          channel: channel.id,
          model,
          latencyMs: Date.now() - started,
          usage: result.usage,
          content: json.choices?.[0]?.message?.content,
        };
      } catch (err) {
        return { ok: false, channel: channel.id, model, latencyMs: Date.now() - started, error: { message: err instanceof Error ? err.message : String(err) } };
      }
    },
  );

  function firstConcreteModel(channel: AppConfig["channels"][number]): string | undefined {
    const m = channel.models.find((p) => !p.includes("*") && !p.includes("?"));
    return m ?? Object.values(channel.modelMap ?? {})[0];
  }

  // --------------------------------------------------------------- keys

  app.get("/admin/keys", async () => ({
    keys: store.listKeys().map((k) => ({
      id: k.id,
      name: k.name,
      prefix: k.key_prefix,
      limitUsd: k.limit_usd,
      spentUsd: round(k.spent_usd),
      disabled: !!k.disabled,
      createdAt: new Date(k.created_at).toISOString(),
    })),
  }));

  app.post<{ Body: { name?: string; limitUsd?: number | null } | undefined }>("/admin/keys", async (req, reply) => {
    const name = (req.body?.name ?? "").trim();
    if (!name) throw ApiError.badRequest("'name' is required", "name");
    const limit = req.body?.limitUsd;
    if (limit !== undefined && limit !== null && (typeof limit !== "number" || limit < 0)) {
      throw ApiError.badRequest("'limitUsd' must be a non-negative number or null", "limitUsd");
    }
    const created = store.createKey(name, limit ?? null);
    return reply.code(201).send({
      id: created.id,
      name: created.name,
      key: created.key,
      note: "Save this key now: it is shown only once.",
      baseUrl: publicBaseUrl(cfg),
    });
  });

  app.patch<{ Params: { id: string }; Body: { disabled?: boolean; limitUsd?: number | null } | undefined }>(
    "/admin/keys/:id",
    async (req) => {
      const id = Number(req.params.id);
      const row = store.getKey(id);
      if (!row) throw ApiError.notFound(`Key #${req.params.id} not found`);
      if (typeof req.body?.disabled === "boolean") store.setKeyDisabled(id, req.body.disabled);
      if (req.body && "limitUsd" in req.body) {
        const limit = req.body.limitUsd;
        if (limit !== null && (typeof limit !== "number" || limit < 0)) throw ApiError.badRequest("'limitUsd' must be a non-negative number or null");
        store.setKeyLimit(id, limit);
      }
      return { ok: true, key: store.getKey(id) };
    },
  );

  app.delete<{ Params: { id: string } }>("/admin/keys/:id", async (req) => {
    const id = Number(req.params.id);
    if (!store.getKey(id)) throw ApiError.notFound(`Key #${req.params.id} not found`);
    store.setKeyDisabled(id, true);
    return { ok: true, disabled: true };
  });

  // -------------------------------------------------------------- usage

  app.get<{ Querystring: { limit?: number; keyId?: number; status?: string } }>("/admin/usage", async (req) =>
    store.listUsage(Number(req.query.limit ?? 100) || 100, req.query.keyId ? Number(req.query.keyId) : undefined, req.query.status),
  );

  app.get<{ Params: { id: string }; Querystring: { limit?: number } }>("/admin/keys/:id/usage", async (req) => {
    const id = Number(req.params.id);
    if (!store.getKey(id)) throw ApiError.notFound(`Key #${req.params.id} not found`);
    return store.listUsage(Number(req.query.limit ?? 100) || 100, id);
  });

  app.get<{ Querystring: { hours?: number } }>("/admin/summary", async (req) => {
    const hours = Math.min(Math.max(Number(req.query.hours ?? 24) || 24, 0.01), 24 * 365);
    return { since: new Date(Date.now() - hours * 3600_000).toISOString(), ...store.summary(Date.now() - hours * 3600_000) };
  });

  // -------------------------------------------------------------- misc

  app.get("/admin/config", async () => ({
    server: cfg.server,
    database: cfg.database,
    routing: cfg.routing,
    pricing: cfg.pricing,
    configPath: cfg.configPath,
  }));
}

function round(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

function publicBaseUrl(cfg: AppConfig): string {
  const host = cfg.server.host === "0.0.0.0" || cfg.server.host === "::" ? "127.0.0.1" : cfg.server.host;
  return `http://${host}:${cfg.server.port}${cfg.server.prefix}`;
}
