import type { FastifyInstance } from "fastify";
import type { AppConfig } from "../config.js";
import { ApiError } from "../errors.js";
import { providers } from "../providers/index.js";
import type { Router } from "../router.js";

interface ModelEntry {
  id: string;
  object: "model";
  created: number;
  owned_by: string;
}

/** Каталог /v1/models: статические модели из config + обнаруженные у upstream (кэш 10 минут). */
export class ModelCatalog {
  private cache = new Map<string, { at: number; models: string[]; error?: string }>();
  private readonly ttlMs = 10 * 60 * 1000;
  private inflight = new Map<string, Promise<void>>();

  constructor(private readonly cfg: AppConfig, private readonly router: Router) {}

  list(): ModelEntry[] {
    const created = Math.floor(Date.now() / 1000);
    const entries = new Map<string, ModelEntry>();

    // 1) Явно перечисленные модели каналов и алиасы — всегда доступны без сети.
    for (const { model, channel } of this.router.listedModels()) {
      if (!entries.has(model)) entries.set(model, { id: model, object: "model", created, owned_by: channel.id });
    }
    for (const alias of Object.keys(this.cfg.modelAliases)) {
      if (!entries.has(alias)) entries.set(alias, { id: alias, object: "model", created, owned_by: "alias" });
    }

    // 2) Обнаруженные модели (если уже в кэше).
    for (const ch of this.cfg.channels) {
      if (!ch.discoverModels || !ch.apiKey || !ch.enabled) continue;
      const c = this.cache.get(ch.id);
      if (!c || Date.now() - c.at > this.ttlMs) continue;
      for (const m of c.models) {
        if (!entries.has(m)) entries.set(m, { id: m, object: "model", created, owned_by: ch.id });
      }
    }
    return [...entries.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  get(id: string): ModelEntry | undefined {
    return this.list().find((m) => m.id === id);
  }

  /** Фоново обновить кэш discovery-каналов (не блокирует ответ). */
  refresh(): void {
    for (const ch of this.cfg.channels) {
      if (!ch.discoverModels || !ch.apiKey || !ch.enabled) continue;
      const c = this.cache.get(ch.id);
      if (c && Date.now() - c.at < this.ttlMs) continue;
      if (this.inflight.has(ch.id)) continue;
      const p = (async () => {
        try {
          const models = await providers[ch.type].listModels?.(ch, 15_000) ?? [];
          this.cache.set(ch.id, { at: Date.now(), models });
        } catch (err) {
          this.cache.set(ch.id, { at: Date.now() - this.ttlMs + 30_000, models: [], error: err instanceof Error ? err.message : String(err) });
        } finally {
          this.inflight.delete(ch.id);
        }
      })();
      this.inflight.set(ch.id, p);
    }
  }

  discoveryStatus(): Array<{ id: string; models: number; error?: string }> {
    return [...this.cache.entries()].map(([id, c]) => ({ id, models: c.models.length, error: c.error }));
  }
}

export function registerModelsRoutes(app: FastifyInstance, cfg: AppConfig, catalog: ModelCatalog): void {
  app.get(`${cfg.server.prefix}/models`, async () => {
    catalog.refresh();
    return { object: "list", data: catalog.list() };
  });

  app.get<{ Params: { id: string } }>(`${cfg.server.prefix}/models/:id`, async (req) => {
    const m = catalog.get(req.params.id);
    if (!m) throw ApiError.modelNotFound(req.params.id);
    return m;
  });
}
