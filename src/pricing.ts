/**
 * Стоимость запроса и грубая оценка токенов, если upstream не вернул usage.
 * Цены — в config.yaml: pricing: { "<model>": { prompt: $/1M, completion: $/1M } }.
 */
import type { ChatMessage } from "./providers/types.js";

export function estimateTokens(text: string): number {
  if (!text) return 0;
  const cyrillic = (text.match(/[\u0400-\u04FF]/g) ?? []).length;
  const other = text.length - cyrillic;
  return Math.ceil(other / 4 + cyrillic / 2.5);
}

export function estimatePromptTokens(messages: ChatMessage[]): number {
  try {
    return estimateTokens(JSON.stringify(messages ?? []));
  } catch {
    return 0;
  }
}

export function computeCost(
  model: string,
  pricing: Record<string, { prompt: number; completion: number }>,
  usage: { prompt_tokens: number; completion_tokens: number },
): number {
  const p = pricing[model] ?? pricing[stripVendor(model)] ?? pricing[`*/${model}`];
  if (!p) return 0;
  return (usage.prompt_tokens * p.prompt + usage.completion_tokens * p.completion) / 1_000_000;
}

function stripVendor(model: string): string {
  const i = model.indexOf("/");
  return i > 0 ? model.slice(i + 1) : model;
}
