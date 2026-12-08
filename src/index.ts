/**
 * QuasarAPI — OpenAI-совместимый шлюз к нескольким LLM-провайдерам.
 * Запуск: npm run build && npm start  (или npm run dev)
 */
import fs from "node:fs";
import { Accounts } from "./accounts.js";
import { registerAccountRoutes } from "./routes/account.js";
import path from "node:path";
import Fastify, { LogController, type FastifyError } from "fastify";
import { registerAuth } from "./auth.js";
import { loadConfig } from "./config.js";
import { Store } from "./db.js";
import { ApiError } from "./errors.js";
import { registerAdminRoutes } from "./routes/admin.js";
import { Deps, registerChatRoute } from "./routes/chat.js";
import { ModelCatalog, registerModelsRoutes } from "./routes/models.js";
import { Router } from "./router.js";

async function main(): Promise<void> {
  const cfg = loadConfig(process.cwd());
  const store = new Store(cfg.database);
  for (const row of store.getChannelSettings()) {
    if (row.id === "@models") { const saved = JSON.parse(row.settings); cfg.modelAliases = saved.aliases; cfg.pricing = saved.pricing; continue; }
    const channel = cfg.channels.find((c) => c.id === row.id);
    if (channel) Object.assign(channel, JSON.parse(row.settings));
    else cfg.channels.push(JSON.parse(row.settings));
  }
  const router = new Router(cfg);
  const catalog = new ModelCatalog(cfg, router);
  const accounts = new Accounts(store);
  await accounts.seedAdmin();
  const deps: Deps = { cfg, router, store, accounts };

  if (!cfg.adminToken || cfg.adminToken === "change-me-admin-token") {
    console.warn("[quasar] WARNING: adminToken is default/empty — set QUASAR_ADMIN_TOKEN in .env");
  }
  for (const ch of cfg.channels) {
    if (ch.enabled && !ch.apiKey) {
      console.warn(`[quasar] WARNING: channel "${ch.id}" has no apiKey (env var not set?) — it will be skipped`);
    }
  }

  const app = Fastify({
    logger: { level: process.env.LOG_LEVEL ?? "info" },
    bodyLimit: 32 * 1024 * 1024, // мультимодальные запросы с base64-картинками
    logController: new LogController({ disableRequestLogging: process.env.LOG_REQUESTS !== "1" }),
  });

  app.get('/manrope.ttf', async (_req, reply) => reply.type('font/ttf').header('Cache-Control', 'public, max-age=86400').send(fs.readFileSync(path.join(process.cwd(), 'public/manrope.ttf'))));

  // Единый формат ошибок { error: { message, type, code, param } }
  app.setErrorHandler((err: FastifyError & { status?: number; statusCode?: number }, req, reply) => {
    if (err instanceof ApiError) {
      return reply.code(err.status).send(err.toBody());
    }
    const status = err.statusCode && err.statusCode >= 400 ? err.statusCode : 500;
    if (status >= 500) req.log.error(err);
    const code = err.code ?? String(status);
    const message =
      status === 400 && /body/i.test(err.message ?? "")
        ? `Invalid JSON body: ${err.message}`
        : err.message || "Internal error";
    return reply.code(status).send({
      error: { message, type: status >= 500 ? "api_error" : "invalid_request_error", code, param: null },
    });
  });

  for (const [url, file, type] of [["/widgets.js", "widgets.js", "text/javascript; charset=utf-8"], ["/tokens.css", "tokens.css", "text/css; charset=utf-8"], ["/ui.css", "ui.css", "text/css; charset=utf-8"], ["/ui.js", "ui.js", "text/javascript; charset=utf-8"], ["/logo.svg", "logo.svg", "image/svg+xml"], ["/i18n.js", "i18n.js", "text/javascript; charset=utf-8"], ["/site.js", "site.js", "text/javascript; charset=utf-8"], ["/site.css", "site.css", "text/css; charset=utf-8"], ["/models", "site.html", "text/html; charset=utf-8"], ["/docs", "site.html", "text/html; charset=utf-8"], ["/app", "app.html", "text/html; charset=utf-8"], ["/app.js", "app.js", "text/javascript; charset=utf-8"], ["/app.css", "app.css", "text/css; charset=utf-8"], ["/logo.png", "logo.png", "image/png"], ["/console", "console.html", "text/html; charset=utf-8"], ["/console.js", "console.js", "text/javascript; charset=utf-8"], ["/console.css", "console.css", "text/css; charset=utf-8"], ["/admin.css", "admin.css", "text/css; charset=utf-8"]] as const) {
    app.get(url, async (_req, reply) => reply.type(type).send(fs.readFileSync(path.join(process.cwd(), "public", file))));
  }

  app.get("/client-config", async () => ({ prefix: cfg.server.prefix }));

  app.get("/health", async () => ({
    ok: true,
    name: "quasar-api",
    channels: cfg.channels.map((c) => ({ id: c.id, enabled: c.enabled, hasKey: !!c.apiKey })),
  }));
  app.get("/", async (_req, reply) => reply.type("text/html; charset=utf-8").send(fs.readFileSync(path.join(process.cwd(), "public", "site.html"))));

  // Совместимость: пустой body -> {}
  app.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => {
    const text = String(body ?? "").trim();
    if (!text) return done(null, {});
    try {
      done(null, JSON.parse(text));
    } catch (err) {
      const e = new Error("malformed JSON") as Error & { code: string };
      e.code = "FST_ERR_CTP_INVALID_JSON_BODY";
      done(e);
    }
  });
  registerAuth(app, cfg, store, accounts);
  registerAccountRoutes(app, cfg, accounts, catalog, router);
  registerChatRoute(app, deps);
  registerModelsRoutes(app, cfg, catalog, accounts);
  registerAdminRoutes(app, cfg, store, router);


  const shutdown = async (signal: string) => {
    app.log.info({ signal }, "shutting down");
    try {
      await app.close();
    } finally {
      store.close();
      process.exit(0);
    }
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  await app.listen({ host: cfg.server.host, port: cfg.server.port });
  const host = cfg.server.host === "0.0.0.0" ? "127.0.0.1" : cfg.server.host;
  app.log.info(`QuasarAPI listening on http://${host}:${cfg.server.port}${cfg.server.prefix}`);
  catalog.refresh();
}

void main().catch(() => { console.error("QuasarAPI startup failed. Check configuration, database and encryption key."); process.exit(1); });
