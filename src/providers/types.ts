import type { ChannelConfig } from "../config.js";

/** Открытая часть запроса chat/completions (формат OpenAI). Остальные поля проходят как есть. */
export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface ChatMessage {
  role: "user" | "assistant" | "system" | "developer" | "tool" | string;
  content?: unknown;
  name?: string;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

export interface ChatCompletionRequest {
  model: string;
  messages: ChatMessage[];
  stream?: boolean;
  stream_options?: { include_usage?: boolean };
  tools?: Array<{ type: string; function: { name: string; description?: string; parameters?: unknown } }>;
  tool_choice?: "none" | "auto" | "required" | { type: string; function: { name: string } };
  max_tokens?: number;
  max_completion_tokens?: number;
  temperature?: number;
  top_p?: number;
  stop?: string | string[];
  response_format?: { type: string; [k: string]: unknown };
  [k: string]: unknown;
}

export interface Usage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

export interface ProviderRequest {
  channel: ChannelConfig;
  /** Имя модели для upstream (после алиасов и modelMap). */
  model: string;
  body: ChatCompletionRequest;
  signal: AbortSignal;
  timeoutMs: number;
}

export interface ProviderErrorBody {
  error: { message: string; type: string; code: string | null; param: string | null };
}

export type ProviderResult =
  | { ok: true; status: number; stream: ReadableStream<Uint8Array>; contentType: string; usage?: Usage }
  | { ok: true; status: number; json: Record<string, unknown>; usage?: Usage }
  | { ok: false; status: number; error: ProviderErrorBody; raw?: string; usage?: Usage };

export interface Provider {
  /** Выполнить chat-запрос и нормализовать ответ к формату OpenAI. */
  chat(req: ProviderRequest): Promise<ProviderResult>;
  /** Необязательно: список моделей, которые отдаёт upstream. */
  listModels?(channel: ChannelConfig, timeoutMs: number): Promise<string[]>;
}

/** Извлечь сообщение об ошибке из произвольного тела ответа upstream. */
export function extractErrorMessage(status: number, json: unknown, text: string): string {
  if (json && typeof json === "object") {
    const j = json as Record<string, unknown>;
    const err = j.error;
    if (typeof err === "string") return err;
    if (err && typeof err === "object" && typeof (err as Record<string, unknown>).message === "string") {
      const e = err as Record<string, unknown>;
      return String(e.message);
    }
    if (typeof j.message === "string") return j.message;
    if (typeof j.detail === "string") return j.detail;
    if (Array.isArray(j.detail)) return JSON.stringify(j.detail);
  }
  const t = text.trim();
  return t ? t.slice(0, 500) : `Upstream returned HTTP ${status}`;
}

export function makeErrorBody(status: number, message: string): ProviderErrorBody {
  const type = status === 401 || status === 403 ? "authentication_error" : status >= 500 ? "api_error" : "invalid_request_error";
  return { error: { message, type, code: status === 429 ? "rate_limit_exceeded" : String(status), param: null } };
}
