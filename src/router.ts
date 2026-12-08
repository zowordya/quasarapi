/**
 * Роутер: публичное имя модели -> упорядоченный список каналов (upstream).
 * Также держит circuit breaker по каналам.
 */
import type { AppConfig, ChannelConfig } from "./config.js";

export interface ResolvedModel {
  /** Имя модели после применения алиасов (то, что матчится с channels[].models). */
  model: string;
  /** Каналы в порядке попытки. */
  channels: ChannelConfig[];
  /** Каналы, подходящие по models, но выключенные (enabled: false) или без apiKey — для диагностики. */
  skipped: Array<{ id: string; reason: string }>;
}

export function globToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\?/g, "."))
    .join(".*");
  return new RegExp(`^${escaped}$`, "i");
}

export function matchesGlob(patterns: string[], value: string): boolean {
  return patterns.some((p) => globToRegExp(p).test(value));
}

export function upstreamModelName(channel: ChannelConfig, model: string): string {
  const mapped = channel.modelMap?.[model];
  if (mapped) return mapped;
  if (channel.type === "anthropic") return model.replace(/^anthropic\//, "");
  if (channel.type === "gemini") return model.replace(/^google\//, "");
  return model;
}

interface BreakerState {
  failures: number;
  openUntil: number;
  lastError?: string;
}

export class Router {
  private readonly breakers = new Map<string, BreakerState>();

  constructor(private readonly cfg: AppConfig) {}

  resolve(publicModel: string, allowedChannels: string[] | null = null): ResolvedModel {
    const model = this.cfg.modelAliases[publicModel] ?? publicModel;
    const matched: ChannelConfig[] = [];
    const skipped: Array<{ id: string; reason: string }> = [];

    for (const ch of this.cfg.channels) {
      if (allowedChannels !== null && !allowedChannels.includes(ch.id)) continue;
      if (!matchesGlob(ch.models, model)) continue;
      if (!ch.enabled) { skipped.push({ id: ch.id, reason: "disabled in config" }); continue; }
      if (!ch.apiKey) { skipped.push({ id: ch.id, reason: "apiKey is empty" }); continue; }
      matched.push(ch);
    }

    // Стабильная сортировка: priority asc, затем порядок в конфиге.
    const ordered = matched
      .map((ch, index) => ({ ch, index }))
      .sort((a, b) => a.ch.priority - b.ch.priority || a.index - b.index)
      .map((x) => x.ch);

    const healthy = ordered.filter((ch) => !this.isOpen(ch.id));
    // Если все каналы «разомкнуты», всё равно пробуем — лучше ошибка, чем отказ без попытки.
    const pool = healthy.length ? healthy : ordered;
    const channels = pool.slice(0, Math.max(1, this.cfg.routing.maxAttempts));

    for (const ch of ordered) {
      if (!channels.includes(ch) && !skipped.some((s) => s.id === ch.id)) {
        skipped.push({ id: ch.id, reason: this.isOpen(ch.id) ? "circuit breaker open" : "maxAttempts reached" });
      }
    }

    return { model, channels, skipped };
  }

  /** Все модели, которые явно перечислены в channels[].models (без wildcard). */
  listedModels(): Array<{ model: string; channel: ChannelConfig }> {
    const out: Array<{ model: string; channel: ChannelConfig }> = [];
    for (const ch of this.cfg.channels) {
      for (const p of ch.models) {
        if (p.includes("*") || p.includes("?")) continue;
        out.push({ model: p, channel: ch });
      }
    }
    for (const alias of Object.keys(this.cfg.modelAliases)) { const channel=this.resolve(alias).channels[0]; if(channel) out.push({ model: alias, channel }); }
    return out;
  }

  // -------------------------------------------------------- circuit breaker

  isOpen(channelId: string): boolean {
    const st = this.breakers.get(channelId);
    return !!st && st.openUntil > Date.now();
  }

  recordSuccess(channelId: string): void {
    this.breakers.delete(channelId);
  }

  recordFailure(channelId: string, error: string): void {
    const { failures, cooldownSec } = this.cfg.routing.circuitBreaker;
    const st = this.breakers.get(channelId) ?? { failures: 0, openUntil: 0 };
    st.failures += 1;
    st.lastError = error;
    if (st.failures >= failures) {
      st.openUntil = Date.now() + cooldownSec * 1000;
      st.failures = 0; // после остывания начинаем счёт заново
    }
    this.breakers.set(channelId, st);
  }

  snapshot(): Array<{ id: string; open: boolean; failures: number; openUntil: number | null; lastError: string | null }> {
    return [...this.breakers.entries()].map(([id, st]) => ({
      id,
      open: st.openUntil > Date.now(),
      failures: st.failures,
      openUntil: st.openUntil > Date.now() ? st.openUntil : null,
      lastError: st.lastError ?? null,
    }));
  }
}
