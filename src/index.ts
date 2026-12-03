/**
 * QuasarAPI — OpenAI-совместимый шлюз к нескольким LLM-провайдерам.
 * Запуск: npm run build && npm start  (или npm run dev)
 */
import Fastify, { LogController, type FastifyError } from "fastify";
import { registerAuth } from "./auth.js";
import { loadConfig } from "./config.js";
import { Store } from "./db.js";
import { ApiError } from "./errors.js";
import { registerAdminRoutes } from "./routes/admin.js";
import { Deps, registerChatRoute } from "./routes/chat.js";
import { ModelCatalog, registerModelsRoutes } from "./routes/models.js";
import { Router } from "./router.js";

function main(): void {
  const cfg = loadConfig(process.cwd());
  const store = new Store(cfg.database);
  const router = new Router(cfg);
  const catalog = new ModelCatalog(cfg, router);
  const deps: Deps = { cfg, router, store };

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

  app.get("/health", async () => ({
    ok: true,
    name: "quasar-api",
    channels: cfg.channels.map((c) => ({ id: c.id, enabled: c.enabled, hasKey: !!c.apiKey })),
  }));
  app.get("/", async (_req, reply) =>
    reply.type("text/plain").send(`QuasarAPI is running.\nBase URL: /${cfg.server.prefix.replace(/^\//, "")}\nEndpoints: /chat/completions, /models`),
  );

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
  registerAuth(app, cfg, store);
  registerChatRoute(app, deps);
  registerModelsRoutes(app, cfg, catalog);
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

  app.listen({ host: cfg.server.host, port: cfg.server.port }).then(() => {
    const host = cfg.server.host === "0.0.0.0" ? "127.0.0.1" : cfg.server.host;
    app.log.info(`QuasarAPI listening on http://${host}:${cfg.server.port}${cfg.server.prefix}`);
    app.log.info(`Admin API: http://${host}:${cfg.server.port}/admin/* (Bearer adminToken)`);
    catalog.refresh();
  });
}

main();
