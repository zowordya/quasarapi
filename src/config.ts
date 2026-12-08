/**
 * Загрузка и валидация config.yaml.
 *
 * - .env загружается в process.env до чтения конфига.
 * - Значения вида "${VAR}" подставляются из окружения; если переменная не
 *   задана — ключ становится пустой строкой, и канал считается нерабочим
 *   (ошибка будет видна в /admin/channels и в логах при первом запросе).
 */
import fs from "node:fs";
import path from "node:path";
import { parse } from "yaml";

export type ChannelType = "openai" | "anthropic" | "gemini";

export interface ChannelConfig {
  id: string;
  type: ChannelType;
  baseUrl: string;
  apiKey: string;
  geminiApi?: "generateContent" | "interactions";
  /** Glob-шаблоны имён моделей. ["*"] — любые. */
  models: string[];
  /** Меньше = раньше пробуем. По умолчанию 100. */
  priority: number;
  /** Дополнительные заголовки к upstream (напр. HTTP-Referer для OpenRouter). */
  headers?: Record<string, string>;
  /** Подмена имени модели для этого канала: публичное -> upstream. */
  modelMap?: Record<string, string>;
  /** Для type=openai: запрашивать /models у upstream для каталога. */
  discoverModels?: boolean;
  /** Для type=openai: добавлять stream_options.include_usage в стриминговые запросы (default true). */
  streamUsage?: boolean;
  /** false — канал выключен и не участвует в маршрутизации. */
  enabled: boolean;
}

export interface AppConfig {
  server: { host: string; port: number; prefix: string };
  database: string;
  adminToken: string;
  routing: {
    maxAttempts: number;
    retryOnStatus: number[];
    circuitBreaker: { failures: number; cooldownSec: number };
    requestTimeoutSec: number;
  };
  channels: ChannelConfig[];
  modelAliases: Record<string, string>;
  pricing: Record<string, { prompt: number; completion: number }>;
  /** Абсолютный путь к конфигу (для логов). */
  configPath: string;
}

const CONFIG_ENV = "QUASAR_CONFIG";

function loadDotEnv(root: string): void {
  const envPath = path.join(root, ".env");
  if (!fs.existsSync(envPath)) return;
  // process.loadEnvFile не перезаписывает уже установленные переменные.
  try {
    process.loadEnvFile(envPath);
  } catch {
    // ignore malformed .env — пусть сервер запустится и покажет ошибку позже
  }
}

/** Подставить ${VAR} в строке. */
export function expandEnv(value: string): string {
  return value.replace(/\$\{([A-Z0-9_]+)\}/gi, (_, name: string) => process.env[name] ?? "");
}

function expandDeep<T>(value: T): T {
  if (typeof value === "string") return expandEnv(value) as T;
  if (Array.isArray(value)) return value.map((v) => expandDeep(v)) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = expandDeep(v);
    return out as T;
  }
  return value;
}

function num(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function loadConfig(root: string = process.cwd()): AppConfig {
  loadDotEnv(root);

  const configPath = path.resolve(root, process.env[CONFIG_ENV] ?? "config.yaml");
  if (!fs.existsSync(configPath)) {
    throw new Error(`Config not found: ${configPath}`);
  }
  const raw = expandDeep(parse(fs.readFileSync(configPath, "utf8")) ?? {}) as Record<string, unknown>;

  const server = (raw.server ?? {}) as Record<string, unknown>;
  const routing = (raw.routing ?? {}) as Record<string, unknown>;
  const cb = (routing.circuitBreaker ?? {}) as Record<string, unknown>;
  const retryOnStatus = Array.isArray(routing.retryOnStatus)
    ? routing.retryOnStatus.map(Number)
    : [408, 409, 425, 429, 500, 502, 503, 504, 529];

  const channels: ChannelConfig[] = ((raw.channels as Array<Record<string, unknown>>) ?? []).map((c, i) => {
    const id = typeof c.id === "string" && c.id ? c.id : `channel-${i + 1}`;
    const type = (c.type as ChannelType) ?? "openai";
    if (!["openai", "anthropic", "gemini"].includes(type)) {
      throw new Error(`Channel "${id}": unknown type "${String(type)}"`);
    }
    const baseUrl = String(c.baseUrl ?? "").replace(/\/+$/, "");
    if (!baseUrl) throw new Error(`Channel "${id}": baseUrl is required`);
    return {
      id,
      type,
      baseUrl,
      apiKey: String(c.apiKey ?? ""),
      geminiApi: c.geminiApi === "interactions" ? "interactions" : "generateContent",
      models: Array.isArray(c.models) && c.models.length ? (c.models as string[]) : ["*"],
      priority: num(c.priority, 100),
      headers: (c.headers as Record<string, string> | undefined) ?? undefined,
      modelMap: (c.modelMap as Record<string, string> | undefined) ?? undefined,
      discoverModels: c.discoverModels === true,
      streamUsage: c.streamUsage !== false,
      enabled: c.enabled !== false,
    };
  });

  const seen = new Set<string>();
  for (const ch of channels) {
    if (seen.has(ch.id)) throw new Error(`Duplicate channel id "${ch.id}"`);
    seen.add(ch.id);
  }

  return {
    server: {
      host: String(server.host ?? "127.0.0.1"),
      port: num(server.port, 8787),
      prefix: normalizePrefix(String(server.prefix ?? "/v1")),
    },
    database: path.resolve(root, String(raw.database ?? "./data/quasar.db")),
    adminToken: String(raw.adminToken ?? process.env.QUASAR_ADMIN_TOKEN ?? ""),
    routing: {
      maxAttempts: num(routing.maxAttempts, 3),
      retryOnStatus,
      circuitBreaker: { failures: num(cb.failures, 3), cooldownSec: num(cb.cooldownSec, 60) },
      requestTimeoutSec: num(routing.requestTimeoutSec, 300),
    },
    channels,
    modelAliases: (raw.modelAliases as Record<string, string> | undefined) ?? {},
    pricing: (raw.pricing as Record<string, { prompt: number; completion: number }> | undefined) ?? {},
    configPath,
  };
}

export function normalizePrefix(prefix: string): string {
  const p = prefix.trim();
  if (!p || p === "/") return "";
  return "/" + p.replace(/^\/+|\/+$/g, "");
}
