/**
 * Адаптер для OpenAI-совместимых upstream: OpenAI, OpenRouter, DeepSeek, vLLM, LiteLLM, ProxyAPI…
 * Запрос и ответ проходят почти без изменений (passthrough), подменяется только имя модели.
 */
import type { ChannelConfig } from "../config.js";
import { fetchWithTimeout, readBodyText } from "../http.js";
import {
  extractErrorMessage,
  makeErrorBody,
  type ChatCompletionRequest,
  type Provider,
  type ProviderRequest,
  type ProviderResult,
  type Usage,
} from "./types.js";

function headers(channel: ChannelConfig): Record<string, string> {
  return {
    Authorization: `Bearer ${channel.apiKey}`,
    "Content-Type": "application/json",
    Accept: "application/json",
    ...(channel.headers ?? {}),
  };
}

export function pickUsage(json: Record<string, unknown>): Usage | undefined {
  const u = json.usage as Partial<Usage> | undefined;
  if (!u || typeof u !== "object") return undefined;
  const prompt = Number(u.prompt_tokens ?? 0);
  const completion = Number(u.completion_tokens ?? 0);
  if (!prompt && !completion) return undefined;
  return { prompt_tokens: prompt, completion_tokens: completion, total_tokens: Number(u.total_tokens ?? prompt + completion) };
}

export const openaiProvider: Provider = {
  async chat({ channel, model, body, signal, timeoutMs }: ProviderRequest): Promise<ProviderResult> {
    const payload: ChatCompletionRequest = { ...body, model };
    if (payload.stream) {
      if (channel.streamUsage) payload.stream_options = { ...(payload.stream_options ?? {}), include_usage: true };
      else delete payload.stream_options;
    }

    const res = await fetchWithTimeout(
      `${channel.baseUrl}/chat/completions`,
      { method: "POST", headers: headers(channel), body: JSON.stringify(payload), signal },
      timeoutMs,
    );

    if (!res.ok) {
      const text = await readBodyText(res);
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
      }
      return { ok: false, status: res.status, error: makeErrorBody(res.status, extractErrorMessage(res.status, json, text)), raw: text };
    }

    const contentType = res.headers.get("content-type") ?? "";
    if (payload.stream && contentType.includes("text/event-stream") && res.body) {
      return { ok: true, status: res.status, stream: res.body, contentType };
    }

    // Стрим запрошен, но upstream вернул JSON (некоторые провайдеры так делают при ошибке) — отдаём как есть.
    const json = (await res.json()) as Record<string, unknown>;
    return { ok: true, status: res.status, json, usage: pickUsage(json) };
  },

  async listModels(channel, timeoutMs): Promise<string[]> {
    const res = await fetchWithTimeout(`${channel.baseUrl}/models`, { headers: headers(channel), redirect: 'error' }, timeoutMs);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = (await res.json()) as { data?: Array<{ id: string }> };
    if (!Array.isArray(json.data)) throw new Error('Invalid model list');
    return json.data.map((m) => m.id).filter(id => typeof id === 'string' && !!id);
  },
};
