import type { FastifyInstance } from "fastify";
import type { AppConfig } from "../config.js";
import type { Store } from "../db.js";
import { ApiError } from "../errors.js";
import { providers } from "../providers/index.js";
import { Router, upstreamModelName } from "../router.js";

export function registerAdminRoutes(app: FastifyInstance, cfg: AppConfig, store: Store, router: Router): void {
  const maskKey = (k: string) => (k ? `${k.slice(0, 6)}…${k.slice(-3)}` : "");

  // ---------------------------------------------------------- channels

  app.get("/admin/channels", async () => {
    const breakers = new Map(router.snapshot().map((b) => [b.id, b]));
    return {
      channels: cfg.channels.map((ch) => ({
        id: ch.id,
        type: ch.type,
        geminiApi: ch.geminiApi ?? "generateContent",
        baseUrl: ch.baseUrl,
        apiKey: maskKey(ch.apiKey),
        hasKey: !!ch.apiKey,
        enabled: ch.enabled,
        priority: ch.priority,
        models: ch.models,
        modelMap: ch.modelMap ?? {},
        discoverModels: !!ch.discoverModels,
        breaker: breakers.get(ch.id) ?? { open: false, failures: 0, openUntil: null, lastError: null },
      })),
      aliases: cfg.modelAliases,
    };
  });

  function channelInput(body: unknown, existing?: AppConfig["channels"][number]): AppConfig["channels"][number] {
    if (!body || typeof body !== "object" || Array.isArray(body)) throw ApiError.badRequest("Body required");
    const b = body as Record<string, unknown>;
    const id = existing?.id ?? b.id;
    if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,60}$/.test(id)) throw ApiError.badRequest("Invalid channel id");
    const type = b.type ?? existing?.type ?? "openai";
    if (!["openai", "anthropic", "gemini"].includes(String(type))) throw ApiError.badRequest("Invalid provider type");
    if (b.geminiApi !== undefined && !["interactions","generateContent"].includes(String(b.geminiApi))) throw ApiError.badRequest("Invalid Gemini API mode");
    const baseUrl = b.baseUrl ?? existing?.baseUrl;
    let url: URL; try { url = new URL(String(baseUrl)); } catch { throw ApiError.badRequest("Invalid base URL"); }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw ApiError.badRequest("Invalid base URL");
    if (b.apiKey !== undefined && (typeof b.apiKey !== "string" || b.apiKey.length > 4096 || /[\r\n]/.test(b.apiKey))) throw ApiError.badRequest("Invalid API key");
    if (existing && b.apiKey === undefined && (url.origin !== new URL(existing.baseUrl).origin || type !== existing.type)) throw ApiError.badRequest("Для нового адреса или типа провайдера введите API-ключ заново");
    if (b.enabled !== undefined && typeof b.enabled !== "boolean") throw ApiError.badRequest("Invalid enabled");
    if (b.priority !== undefined && (!Number.isInteger(b.priority) || Number(b.priority)<0 || Number(b.priority)>10000)) throw ApiError.badRequest("Invalid priority");
    const models = b.models ?? existing?.models ?? ["*"];
    if (!Array.isArray(models) || !models.length || models.length>5000 || models.some(m => typeof m !== "string" || !m.trim() || m.length>200)) throw ApiError.badRequest("Invalid models (1–5000)");
    const modelMap = b.modelMap ?? existing?.modelMap ?? {};
    if (!modelMap || typeof modelMap !== "object" || Array.isArray(modelMap) || Object.entries(modelMap).some(([k,v])=>!k || typeof v!=="string" || !v || v.length>200)) throw ApiError.badRequest("Invalid model map");
    return { ...existing, geminiApi: (b.geminiApi ?? existing?.geminiApi ?? "generateContent") as "interactions" | "generateContent", id, type: type as AppConfig["channels"][number]["type"], baseUrl: String(baseUrl).replace(/\/+$/, ""), apiKey: b.apiKey === undefined ? existing?.apiKey ?? "" : String(b.apiKey).trim(), enabled: (b.enabled ?? existing?.enabled ?? true) as boolean, priority: Number(b.priority ?? existing?.priority ?? 100), models: models as string[], modelMap: modelMap as Record<string,string>, discoverModels: b.discoverModels === undefined ? existing?.discoverModels : b.discoverModels === true, streamUsage: true };
  }
  app.post("/admin/channels", async (req,reply) => {
    const channel = channelInput(req.body);
    if (cfg.channels.some(c=>c.id===channel.id)) throw ApiError.badRequest("Channel id already exists");
    store.saveChannelSettings(channel.id, JSON.stringify(channel)); cfg.channels.push(channel);
    return reply.code(201).send({ok:true,id:channel.id});
  });
  app.post<{Body:{channelId?:string;type?:string;baseUrl?:string;apiKey?:string;geminiApi?:string}}>("/admin/provider-models", async req => {
    const b=req.body;
    const existing=b?.channelId ? cfg.channels.find(c=>c.id===b.channelId) : undefined;
    if(b?.channelId&&!existing)throw ApiError.notFound("Channel not found");
    const channel=channelInput({...b,id:existing?.id??'preview',models:['*']},existing);
    if(!channel.apiKey)throw ApiError.badRequest("Укажите API-ключ для загрузки моделей");
    const list=providers[channel.type].listModels;
    if(!list)throw ApiError.badRequest("Провайдер не поддерживает загрузку моделей. Добавьте ID вручную.");
    try {
      const models=[...new Set((await list(channel,15000)).filter(m=>typeof m==='string'&&m.trim()&&m.length<=200))].sort();
      if(models.length>5000)throw new Error('limit');
      return {models,count:models.length};
    } catch {throw new ApiError(502,"Не удалось загрузить модели. Проверьте адрес API, ключ и доступность провайдера; затем повторите или добавьте ID вручную.","provider_models_failed");}
  });
  app.patch<{Params:{id:string}}>("/admin/channels/:id", async req => {
    const channel=cfg.channels.find(c=>c.id===req.params.id);if(!channel)throw ApiError.notFound("Channel not found");
    const update=channelInput(req.body,channel);store.saveChannelSettings(channel.id,JSON.stringify(update));Object.assign(channel,update);router.recordSuccess(channel.id);return {ok:true};
  });
  app.get("/admin/models", async () => {
    const ids = new Set([...Object.keys(cfg.modelAliases), ...Object.keys(cfg.pricing), ...cfg.channels.flatMap(c => c.models.filter(m => !m.includes("*") && !m.includes("?"))), ...cfg.channels.flatMap(c => Object.keys(c.modelMap ?? {}))]);
    const usage = new Map(store.summary(Date.now()-86400000).byModel.map(m => [m.model,m]));
    return {aliases:cfg.modelAliases, pricing:cfg.pricing, models:[...ids].sort().map(id => {
      const resolved=router.resolve(id), price=cfg.pricing[resolved.model]??cfg.pricing[id];
      return {id,upstream:resolved.model,channels:resolved.channels.map(c=>({id:c.id,priority:c.priority})),pricing:price??null,requests:usage.get(id)?.requests??0,costUsd:usage.get(id)?.cost_usd??0};
    })};
  });
  app.put<{Body:{aliases?:unknown;pricing?:unknown}}>("/admin/models",async req=>{
    const b=req.body;
    if(!b||!b.aliases||typeof b.aliases!=="object"||Array.isArray(b.aliases)||Object.entries(b.aliases).some(([k,v])=>!k||typeof v!=="string"||!v||k.length>200||v.length>200))throw ApiError.badRequest("Invalid aliases");
    if(!b.pricing||typeof b.pricing!=="object"||Array.isArray(b.pricing)||Object.values(b.pricing).some(v=>!v||typeof v!=="object"||!["prompt","completion"].every(k=>typeof (v as Record<string,unknown>)[k]==="number"&&Number.isFinite((v as Record<string,number>)[k])&&(v as Record<string,number>)[k]>=0)))throw ApiError.badRequest("Invalid prices");
    store.saveChannelSettings("@models",JSON.stringify(b));cfg.modelAliases=b.aliases as AppConfig["modelAliases"];cfg.pricing=b.pricing as AppConfig["pricing"];return {ok:true};
  });

  app.put<{ Params: { id: string }; Body: { channels: string[] | null } }>("/admin/keys/:id/routes", async (req) => {
    const id = Number(req.params.id);
    if (!store.getKey(id)) throw ApiError.notFound("Key not found");
    const channels = req.body?.channels;
    if (channels !== null && (!Array.isArray(channels) || channels.some((id) => typeof id !== "string" || !cfg.channels.some((c) => c.id === id)))) throw ApiError.badRequest("Unknown channels");
    store.setKeyRoutes(id, channels);
    return {ok: true, channels};
  });

  // Проверка канала: минимальный запрос через конкретный канал (минуя роутер).
  app.post<{ Params: { id: string }; Body: { model?: string; prompt?: string } | undefined }>(
    "/admin/channels/:id/test",
    async (req) => {
      const channel = cfg.channels.find((c) => c.id === req.params.id);
      if (!channel) throw ApiError.notFound(`Channel "${req.params.id}" not found`);
      if (!channel.apiKey) throw ApiError.badRequest(`Channel "${channel.id}" has no apiKey`);

      const model = req.body?.model ?? firstConcreteModel(channel) ?? "gpt-4o-mini";
      if (typeof model !== "string" || !model.trim() || model.length > 200) throw ApiError.badRequest("Invalid model");
      if (req.body?.prompt !== undefined && (typeof req.body.prompt !== "string" || req.body.prompt.length > 20000)) throw ApiError.badRequest("Invalid prompt");
      const upstream = upstreamModelName(channel, cfg.modelAliases[model] ?? model);
      const started = Date.now();
      try {
        const result = await providers[channel.type].chat({
          channel,
          model: upstream,
          body: { model: upstream, messages: [{ role: "user", content: req.body?.prompt ?? "Reply with the single word: ok" }], max_tokens: 16 },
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
      ownerId: (store.db.prepare("SELECT user_id FROM user_keys WHERE key_id=?").get(k.id) as {user_id:number}|undefined)?.user_id ?? null,
      prefix: k.key_prefix,
      limitUsd: k.limit_usd,
      spentUsd: round(k.spent_usd),
      disabled: !!k.disabled,
      createdAt: new Date(k.created_at).toISOString(),
      channels: store.getKeyRoutes(k.id),
    })),
  }));

  app.post<{ Body: { name?: string; limitUsd?: number | null } | undefined }>("/admin/keys", async (req, reply) => {
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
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
      return { ok: true };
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
