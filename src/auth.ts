import crypto from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { AppConfig } from "./config.js";
import type { Store } from "./db.js";
import { ApiError } from "./errors.js";

function bearer(req: FastifyRequest): string | null {
  const auth = req.headers.authorization;
  if (auth && /^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, "").trim();
  const xkey = req.headers["x-api-key"];
  if (typeof xkey === "string" && xkey) return xkey.trim();
  return null;
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/** Аутентификация: /v1/* — по пользовательскому ключу, /admin/* — по adminToken. */
export function registerAuth(app: FastifyInstance, cfg: AppConfig, store: Store): void {
  app.addHook("onRequest", async (req, _reply: FastifyReply) => {
    const url = req.url.split("?")[0];
    const isAdmin = url === "/admin" || url.startsWith("/admin/");
    const isApi = cfg.server.prefix === "" ? !isAdmin : url === cfg.server.prefix || url.startsWith(cfg.server.prefix + "/");

    if (!isAdmin && !isApi) return; // публичные маршруты (health, /)

    const token = bearer(req);
    if (!token) {
      throw new ApiError(401, "Missing API key. Send 'Authorization: Bearer <key>'.", "invalid_api_key", "authentication_error");
    }

    if (isAdmin) {
      if (!cfg.adminToken || !safeEqual(token, cfg.adminToken)) {
        throw new ApiError(401, "Invalid admin token.", "invalid_admin_token", "authentication_error");
      }
      return;
    }

    const row = store.getKeyByValue(token);
    if (!row) throw ApiError.unauthorized();
    req.apiKey = { id: row.id, name: row.name, key_prefix: row.key_prefix };
  });
}
