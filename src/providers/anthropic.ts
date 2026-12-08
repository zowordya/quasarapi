/**
 * Адаптер Anthropic Claude (Messages API) <-> OpenAI chat/completions.
 * Поддержка: system/user/assistant, изображения (url и base64), PDF (base64/file_id),
 * tools / tool_choice / tool_calls / tool-результаты, стриминг, usage.
 * Не поддерживается: response_format (json_schema), audio, logprobs.
 */
import { fetchWithTimeout, readBodyText } from "../http.js";
import { encodeSSE, readSSE, SSE_DONE } from "../sse.js";
import type { ChatCompletionRequest, ChatMessage, Provider, ProviderRequest, ProviderResult, ToolCall, Usage } from "./types.js";
import { extractErrorMessage, makeErrorBody } from "./types.js";

type Block = Record<string, unknown>;
interface AMessage {
  role: "user" | "assistant";
  content: Block[];
}

const ANTHROPIC_VERSION = "2023-06-01";
const DEFAULT_MAX_TOKENS = 8192;

// ------------------------------------------------------------ helpers

function parseDataUrl(url: string): { mediaType: string; data: string } | null {
  const m = /^data:([^;,]+);base64,(.*)$/s.exec(url);
  return m ? { mediaType: m[1], data: m[2] } : null;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((p) => (p && typeof p === "object" && (p as Block).type === "text" ? String((p as Block).text ?? "") : ""))
      .join("");
  }
  return "";
}

/** Контент пользовательского сообщения -> блоки Anthropic. */
function userBlocks(content: unknown): Block[] {
  if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
  if (!Array.isArray(content)) return [];
  const out: Block[] = [];
  for (const raw of content) {
    if (!raw || typeof raw !== "object") continue;
    const p = raw as Block;
    switch (p.type) {
      case "text":
        if (typeof p.text === "string" && p.text) out.push({ type: "text", text: p.text });
        break;
      case "image_url": {
        const url = (p.image_url as { url?: string } | undefined)?.url;
        if (typeof url !== "string") break;
        const d = parseDataUrl(url);
        out.push(
          d
            ? { type: "image", source: { type: "base64", media_type: d.mediaType, data: d.data } }
            : { type: "image", source: { type: "url", url } },
        );
        break;
      }
      case "file": {
        const f = p.file as { file_id?: string; file_data?: string } | undefined;
        if (!f) break;
        if (typeof f.file_id === "string") out.push({ type: "document", source: { type: "file", file_id: f.file_id } });
        else if (typeof f.file_data === "string") {
          const d = parseDataUrl(f.file_data);
          if (d) out.push({ type: "document", source: { type: "base64", media_type: d.mediaType, data: d.data } });
        }
        break;
      }
      default:
        // input_audio и прочее — пропускаем
        break;
    }
  }
  return out;
}

/** Контент assistant-сообщения -> блоки Anthropic (text + tool_use). */
function assistantBlocks(msg: ChatMessage): Block[] {
  const out: Block[] = [];
  const text = textOf(msg.content).trim();
  if (text) out.push({ type: "text", text });
  for (const tc of msg.tool_calls ?? []) {
    if (tc.type !== "function") continue;
    let input: unknown = {};
    try {
      input = tc.function.arguments ? JSON.parse(tc.function.arguments) : {};
    } catch {
      input = {};
    }
    out.push({ type: "tool_use", id: tc.id, name: tc.function.name, input });
  }
  return out;
}

/** OpenAI messages -> Anthropic messages (чередование ролей, tool_result внутри user). */
export function convertMessages(messages: ChatMessage[]): { system: Block[]; messages: AMessage[] } {
  const system: Block[] = [];
  const out: AMessage[] = [];
  let pendingToolResults: Block[] = [];

  const push = (role: "user" | "assistant", blocks: Block[]) => {
    if (!blocks.length) return;
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...blocks);
    else out.push({ role, content: blocks });
  };
  const flushToolResults = () => {
    if (pendingToolResults.length) push("user", pendingToolResults);
    pendingToolResults = [];
  };

  for (const msg of messages) {
    switch (msg.role) {
      case "system":
      case "developer": {
        const t = textOf(msg.content);
        if (t) system.push({ type: "text", text: t });
        break;
      }
      case "tool": {
        const content = textOf(msg.content).trim();
        pendingToolResults.push({
          type: "tool_result",
          tool_use_id: msg.tool_call_id,
          content: content || "(empty result)",
        });
        break;
      }
      case "assistant": {
        flushToolResults();
        push("assistant", assistantBlocks(msg));
        break;
      }
      default: {
        // user
        flushToolResults();
        push("user", userBlocks(msg.content));
        break;
      }
    }
  }
  flushToolResults();

  // Anthropic требует, чтобы первое сообщение было от user.
  if (out.length && out[0].role !== "user") {
    out.unshift({ role: "user", content: [{ type: "text", text: "(Continue the conversation.)" }] });
  }
  return { system, messages: out };
}

function convertToolChoice(tc: ChatCompletionRequest["tool_choice"]): Block | undefined {
  if (!tc) return undefined;
  if (tc === "auto" || tc === "none" || tc === "required") return { type: tc === "required" ? "any" : tc };
  if (typeof tc === "object" && tc.function?.name) return { type: "tool", name: tc.function.name };
  return undefined;
}

export function toAnthropicRequest(body: ChatCompletionRequest, model: string): Record<string, unknown> {
  const { system, messages } = convertMessages(body.messages ?? []);
  const payload: Record<string, unknown> = {
    model,
    messages,
    max_tokens: Number(body.max_tokens ?? body.max_completion_tokens ?? DEFAULT_MAX_TOKENS),
  };
  if (system.length) payload.system = system;
  if (body.temperature !== undefined) payload.temperature = body.temperature;
  if (body.top_p !== undefined) payload.top_p = body.top_p;
  if (body.stop !== undefined) payload.stop_sequences = Array.isArray(body.stop) ? body.stop : [body.stop];
  if (body.tools?.length) {
    payload.tools = body.tools
      .filter((t) => t.type === "function" && t.function?.name)
      .map((t) => ({
        name: t.function.name,
        description: t.function.description ?? "",
        input_schema: t.function.parameters ?? { type: "object", properties: {} },
      }));
    const choice = convertToolChoice(body.tool_choice);
    if (choice) payload.tool_choice = choice;
  }
  if (body.stream) payload.stream = true;
  // Проходим «как есть» поля, которые Anthropic понимает нативно.
  for (const k of ["top_k", "metadata", "seed"]) {
    if (body[k] !== undefined) payload[k] = body[k];
  }
  return payload;
}

// --------------------------------------------------------- response

function mapFinish(reason: unknown): string {
  switch (reason) {
    case "end_turn": return "stop";
    case "max_tokens": return "length";
    case "tool_use": return "tool_calls";
    case "stop_sequence": return "stop";
    case "refusal": return "content_filter";
    default: return "stop";
  }
}

export function fromAnthropic(json: Record<string, unknown>, model: string): Record<string, unknown> {
  const blocks = Array.isArray(json.content) ? (json.content as Block[]) : [];
  let text = "";
  const toolCalls: ToolCall[] = [];
  for (const b of blocks) {
    if (b.type === "text") text += String(b.text ?? "");
    else if (b.type === "tool_use") {
      toolCalls.push({
        id: String(b.id ?? `call_${toolCalls.length}`),
        type: "function",
        function: { name: String(b.name ?? ""), arguments: JSON.stringify(b.input ?? {}) },
      });
    }
  }
  const u = (json.usage ?? {}) as Record<string, number>;
  const prompt = Number(u.input_tokens ?? 0) + Number(u.cache_read_input_tokens ?? 0) + Number(u.cache_creation_input_tokens ?? 0);
  const completion = Number(u.output_tokens ?? 0);
  const message: Record<string, unknown> = { role: "assistant", content: text || (toolCalls.length ? null : "") };
  if (toolCalls.length) message.tool_calls = toolCalls;
  return {
    id: `chatcmpl-${json.id ?? ""}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, message, logprobs: null, finish_reason: mapFinish(json.stop_reason) }],
    usage: { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion },
  };
}

async function* anthropicStream(
  body: ReadableStream<Uint8Array>,
  model: string,
): AsyncGenerator<Uint8Array, Usage & { finish: string; error?: string }> {
  const id = `chatcmpl-${Date.now().toString(36)}`;
  const created = Math.floor(Date.now() / 1000);
  const usage: Usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  const chunk = (delta: Record<string, unknown>, finish: string | null = null) =>
    encodeSSE({
      id,
      object: "chat.completion.chunk",
      created,
      model,
      choices: [{ index: 0, delta, finish_reason: finish }],
    });

  let finish: string | null = null;
  let error: string | undefined;
  let toolCounter = 0;
  const toolIndexByBlock = new Map<number, number>();
  let sentRole = false;

  for await (const ev of readSSE(body)) {
    let d: Record<string, unknown>;
    try {
      d = JSON.parse(ev.data) as Record<string, unknown>;
    } catch {
      continue;
    }
    switch (ev.event) {
      case "error": {
        const e = (d.error ?? d) as Record<string, unknown>;
        error = String(e.message ?? "Upstream error");
        yield encodeSSE({ error: { message: error, type: "api_error", code: "upstream_error", param: null } });
        yield SSE_DONE;
        return { ...usage, total_tokens: usage.prompt_tokens + usage.completion_tokens, finish: "error", error };
      }
      case "message_start": {
        const u = ((d.message as Record<string, unknown>)?.usage ?? {}) as Record<string, number>;
        usage.prompt_tokens =
          Number(u.input_tokens ?? 0) + Number(u.cache_read_input_tokens ?? 0) + Number(u.cache_creation_input_tokens ?? 0);
        yield chunk({ role: "assistant", content: "" });
        sentRole = true;
        break;
      }
      case "content_block_start": {
        const cb = (d.content_block ?? {}) as Block;
        const idx = Number(d.index ?? 0);
        if (cb.type === "tool_use") {
          const ti = toolCounter++;
          toolIndexByBlock.set(idx, ti);
          yield chunk({
            tool_calls: [{ index: ti, id: String(cb.id ?? ""), type: "function", function: { name: String(cb.name ?? ""), arguments: "" } }],
          });
        } else if (cb.type === "text" && typeof cb.text === "string" && cb.text) {
          yield chunk({ content: cb.text });
        }
        break;
      }
      case "content_block_delta": {
        const delta = (d.delta ?? {}) as Block;
        const ti = toolIndexByBlock.get(Number(d.index ?? 0));
        if (delta.type === "text_delta") {
          yield chunk({ content: String(delta.text ?? "") });
        } else if (delta.type === "input_json_delta" && ti !== undefined) {
          yield chunk({ tool_calls: [{ index: ti, function: { arguments: String(delta.partial_json ?? "") } }] });
        }
        break;
      }
      case "message_delta": {
        const dl = (d.delta ?? {}) as Block;
        if (dl.stop_reason) finish = mapFinish(dl.stop_reason);
        const u = (d.usage ?? {}) as Record<string, number>;
        if (Number.isFinite(Number(u.output_tokens))) usage.completion_tokens = Number(u.output_tokens);
        break;
      }
      default:
        break; // ping, content_block_stop, message_stop
    }
  }
  if (!sentRole) yield chunk({ role: "assistant", content: "" });
  yield chunk({}, finish ?? "stop");
  yield encodeSSE({
    id,
    object: "chat.completion.chunk",
    created,
    model,
    choices: [],
    usage: { ...usage, total_tokens: usage.prompt_tokens + usage.completion_tokens },
  });
  yield SSE_DONE;
  return { ...usage, total_tokens: usage.prompt_tokens + usage.completion_tokens, finish: finish ?? "stop" };
}

// ------------------------------------------------------------ provider

function headers(channel: { apiKey: string; headers?: Record<string, string> }): Record<string, string> {
  return {
    "x-api-key": channel.apiKey,
    "anthropic-version": ANTHROPIC_VERSION,
    "Content-Type": "application/json",
    Accept: "application/json",
    ...(channel.headers ?? {}),
  };
}

export const anthropicProvider: Provider = {
  async listModels(channel, timeoutMs) {
    const ids:string[]=[];let after='';const started=Date.now();
    for(let page=0;page<50;page++){
      const url=new URL(channel.baseUrl.replace(/\/$/,'')+'/v1/models');url.searchParams.set('limit','100');if(after)url.searchParams.set('after_id',after);
      const remaining=timeoutMs-(Date.now()-started);if(remaining<=0)throw Error('timeout');
      const res=await fetchWithTimeout(url.toString(),{headers:headers(channel),redirect:'error'},remaining);if(!res.ok)throw Error('HTTP '+res.status);
      const data=await res.json() as {data?:Array<{id:string}>;has_more?:boolean;last_id?:string};if(!Array.isArray(data.data))throw Error('Invalid model list');
      ids.push(...data.data.map(m=>m.id).filter(id=>typeof id==='string'));if(!data.has_more)return ids;
      if(!data.last_id||data.last_id===after)throw Error('Invalid cursor');after=data.last_id;
    }throw Error('Model list too large');
  },
  async chat({ channel, model, body, signal, timeoutMs }: ProviderRequest): Promise<ProviderResult> {
    const payload = toAnthropicRequest(body, model);
    const res = await fetchWithTimeout(
      `${channel.baseUrl}/v1/messages`,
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

    if (body.stream && res.body) {
      // Тело — SSE от Anthropic; конвертируем в OpenAI-стрим лениво, при чтении клиентом.
      const gen = anthropicStream(res.body, model);
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const { value, done } = await gen.next();
            if (done) controller.close();
            else controller.enqueue(value);
          } catch (err) {
            controller.error(err);
          }
        },
        async cancel(reason) {
          await gen.return?.(reason as never);
        },
      });
      return { ok: true, status: res.status, stream, contentType: "text/event-stream" };
    }

    const json = (await res.json()) as Record<string, unknown>;
    const converted = fromAnthropic(json, model);
    return { ok: true, status: res.status, json: converted, usage: converted.usage as Usage };
  },
};
