/**
 * Адаптер Google Gemini (generateContent API) <-> OpenAI chat/completions.
 * Поддержка: system/user/assistant, изображения (base64 и http-URL — скачиваются),
 * tools / tool_choice / functionCall / functionResponse, стриминг (alt=sse), usage.
 * Ограничения: json_schema упрощённо (responseSchema), аудио не поддерживается.
 */
import { chatInteractions } from "./gemini-interactions.js";
import { downloadImage } from "../images.js";
import { fetchWithTimeout, readBodyText } from "../http.js";
import { encodeSSE, readSSE, SSE_DONE } from "../sse.js";
import type { ChatCompletionRequest, ChatMessage, Provider, ProviderRequest, ProviderResult, ToolCall, Usage } from "./types.js";
import { extractErrorMessage, makeErrorBody } from "./types.js";

interface GPart {
  text?: string;
  inlineData?: { mimeType: string; data: string };
  functionCall?: { name: string; args: unknown };
  functionResponse?: { name: string; response: unknown };
}
interface GContent {
  role: "user" | "model";
  parts: GPart[];
}

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

// ------------------------------------------------------------ helpers

function parseDataUrl(url: string): { mimeType: string; data: string } | null {
  const m = /^data:([^;,]+);base64,(.*)$/s.exec(url);
  return m ? { mimeType: m[1], data: m[2] } : null;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((p) => (p && typeof p === "object" && (p as Record<string, unknown>).type === "text" ? String((p as Record<string, unknown>).text ?? "") : ""))
      .join("");
  }
  return "";
}

async function imagePart(url: string): Promise<GPart | null> {
  const inline = parseDataUrl(url);
  if (inline) return { inlineData: { mimeType: inline.mimeType || "image/jpeg", data: inline.data } };
  if (!/^https?:\/\//i.test(url)) return null;
  try {
    return { inlineData: await downloadImage(url, MAX_IMAGE_BYTES) };
  } catch {
    return null;
  }
}

async function userParts(content: unknown): Promise<GPart[]> {
  if (typeof content === "string") return content ? [{ text: content }] : [];
  if (!Array.isArray(content)) return [];
  const out: GPart[] = [];
  for (const raw of content) {
    if (!raw || typeof raw !== "object") continue;
    const p = raw as Record<string, unknown>;
    if (p.type === "text") {
      if (typeof p.text === "string" && p.text) out.push({ text: p.text });
    } else if (p.type === "image_url") {
      const url = (p.image_url as { url?: string } | undefined)?.url;
      if (url) {
        const part = await imagePart(url);
        if (part) out.push(part);
      }
    }
  }
  return out;
}

function modelParts(msg: ChatMessage): GPart[] {
  const out: GPart[] = [];
  const text = textOf(msg.content).trim();
  if (text) out.push({ text });
  for (const tc of msg.tool_calls ?? []) {
    if (tc.type !== "function") continue;
    let args: unknown = {};
    try {
      args = tc.function.arguments ? JSON.parse(tc.function.arguments) : {};
    } catch {
      args = {};
    }
    out.push({ functionCall: { name: tc.function.name, args } });
  }
  return out;
}

/** OpenAI messages -> Gemini contents. */
export async function convertContents(messages: ChatMessage[]): Promise<{ system?: { parts: GPart[] }; contents: GContent[] }> {
  const systemParts: GPart[] = [];
  const contents: GContent[] = [];
  const toolNameById = new Map<string, string>();
  let pending: GPart[] = [];

  const push = (role: "user" | "model", parts: GPart[]) => {
    if (!parts.length) return;
    const last = contents[contents.length - 1];
    if (last && last.role === role) last.parts.push(...parts);
    else contents.push({ role, parts });
  };

  for (const msg of messages) {
    for (const tc of msg.tool_calls ?? []) if (tc.id && tc.function?.name) toolNameById.set(tc.id, tc.function.name);
    if (msg.role === "system" || msg.role === "developer") {
      const t = textOf(msg.content);
      if (t) systemParts.push({ text: t });
    } else if (msg.role === "tool") {
      pending.push({
        functionResponse: {
          name: msg.name ?? toolNameById.get(msg.tool_call_id ?? "") ?? "unknown",
          response: { content: textOf(msg.content) },
        },
      });
    } else if (msg.role === "assistant") {
      if (pending.length) { push("user", pending); pending = []; }
      push("model", modelParts(msg));
    } else {
      if (pending.length) { push("user", pending); pending = []; }
      push("user", await userParts(msg.content));
    }
  }
  if (pending.length) push("user", pending);
  return { system: systemParts.length ? { parts: systemParts } : undefined, contents };
}

/** Убрать из JSON Schema поля, которые Gemini отклоняет. */
function sanitizeSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(sanitizeSchema);
  if (!schema || typeof schema !== "object") return schema;
  const drop = new Set(["$schema", "$id", "additionalProperties", "default", "examples", "exclusiveMinimum", "exclusiveMaximum"]);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema as Record<string, unknown>)) {
    if (drop.has(k)) continue;
    out[k] = sanitizeSchema(v);
  }
  return out;
}

function convertToolChoice(tc: ChatCompletionRequest["tool_choice"]): Record<string, unknown> | undefined {
  if (!tc) return undefined;
  if (tc === "none") return { functionCallingConfig: { mode: "NONE" } };
  if (tc === "required") return { functionCallingConfig: { mode: "ANY" } };
  if (tc === "auto") return { functionCallingConfig: { mode: "AUTO" } };
  if (typeof tc === "object" && tc.function?.name) {
    return { functionCallingConfig: { mode: "ANY", allowedFunctionNames: [tc.function.name] } };
  }
  return undefined;
}

export async function toGeminiRequest(body: ChatCompletionRequest, model: string): Promise<Record<string, unknown>> {
  const { system, contents } = await convertContents(body.messages ?? []);
  const payload: Record<string, unknown> = { model, contents };

  if (body.tools?.length) {
    const declarations = body.tools
      .filter((t) => t.type === "function" && t.function?.name)
      .map((t) => ({ name: t.function.name, description: t.function.description ?? "", parameters: sanitizeSchema(t.function.parameters ?? { type: "object" }) }));
    if (declarations.length) payload.tools = [{ functionDeclarations: declarations }];
    const tc = convertToolChoice(body.tool_choice);
    if (tc) payload.toolConfig = tc;
  }

  const gen: Record<string, unknown> = {};
  if (body.temperature !== undefined) gen.temperature = body.temperature;
  if (body.top_p !== undefined) gen.topP = body.top_p;
  const maxTokens = body.max_tokens ?? body.max_completion_tokens;
  if (maxTokens !== undefined) gen.maxOutputTokens = maxTokens;
  if (body.stop !== undefined) gen.stopSequences = Array.isArray(body.stop) ? body.stop : [body.stop];
  const rf = body.response_format;
  if (rf?.type === "json_object") gen.responseMimeType = "application/json";
  else if (rf?.type === "json_schema") {
    const schema = (rf.json_schema as { schema?: unknown } | undefined)?.schema;
    if (schema) {
      gen.responseMimeType = "application/json";
      gen.responseSchema = sanitizeSchema(schema);
    }
  }
  if (Object.keys(gen).length) payload.generationConfig = gen;
  if (system) payload.systemInstruction = system;
  return payload;
}

// --------------------------------------------------------- response

function mapFinish(reason: unknown): string {
  switch (reason) {
    case "STOP": return "stop";
    case "MAX_TOKENS": return "length";
    case "SAFETY":
    case "RECITATION":
    case "BLOCKLIST":
    case "PROHIBITED_CONTENT":
    case "SPII": return "content_filter";
    default: return reason ? "stop" : "stop";
  }
}

interface GeminiResponse {
  candidates?: Array<{ content?: { role?: string; parts?: GPart[] }; finishReason?: string }>;
  usageMetadata?: Record<string, number>;
}

function pickUsage(resp: GeminiResponse): Usage | undefined {
  const u = resp.usageMetadata;
  if (!u) return undefined;
  const prompt = Number(u.promptTokenCount ?? 0) + Number(u.cachedContentTokenCount ?? 0);
  const completion = Number(u.candidatesTokenCount ?? 0) + Number(u.thoughtsTokenCount ?? 0);
  if (!prompt && !completion) return undefined;
  return { prompt_tokens: prompt, completion_tokens: completion, total_tokens: Number(u.totalTokenCount ?? prompt + completion) };
}

export function fromGemini(resp: GeminiResponse, model: string): Record<string, unknown> {
  const cand = resp.candidates?.[0];
  let text = "";
  const toolCalls: ToolCall[] = [];
  for (const part of cand?.content?.parts ?? []) {
    if (typeof part.text === "string" && part.text) text += part.text;
    if (part.functionCall) {
      toolCalls.push({
        id: `call_${toolCalls.length}_${Date.now().toString(36)}`,
        type: "function",
        function: { name: part.functionCall.name, arguments: JSON.stringify(part.functionCall.args ?? {}) },
      });
    }
  }
  const message: Record<string, unknown> = { role: "assistant", content: text || (toolCalls.length ? null : "") };
  if (toolCalls.length) message.tool_calls = toolCalls;
  return {
    id: `chatcmpl-${Date.now().toString(36)}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, message, logprobs: null, finish_reason: mapFinish(cand?.finishReason) }],
    usage: pickUsage(resp) ?? { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  };
}

async function* geminiStream(body: ReadableStream<Uint8Array>, model: string): AsyncGenerator<Uint8Array, Usage> {
  const id = `chatcmpl-${Date.now().toString(36)}`;
  const created = Math.floor(Date.now() / 1000);
  const chunk = (delta: Record<string, unknown>, finish: string | null = null) =>
    encodeSSE({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta, finish_reason: finish }] });

  let usage: Usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  let toolCounter = 0;
  let sentRole = false;
  let finish: string | null = null;

  for await (const ev of readSSE(body)) {
    let resp: GeminiResponse;
    try {
      resp = JSON.parse(ev.data) as GeminiResponse;
    } catch {
      continue;
    }
    if ((resp as Record<string, unknown>).error) {
      const e = (resp as Record<string, unknown>).error as Record<string, unknown>;
      yield encodeSSE({ error: { message: String(e.message ?? "Upstream error"), type: "api_error", code: "upstream_error", param: null } });
      yield SSE_DONE;
      return usage;
    }
    const u = pickUsage(resp);
    if (u) usage = u;
    const cand = resp.candidates?.[0];
    if (!cand) continue;
    const delta: Record<string, unknown> = {};
    const calls: Array<{ index: number; id: string; type: "function"; function: { name: string; arguments: string } }> = [];
    let text = "";
    for (const part of cand.content?.parts ?? []) {
      if (typeof part.text === "string" && part.text) text += part.text;
      if (part.functionCall) {
        calls.push({
          index: toolCounter++,
          id: `call_${toolCounter}_${Date.now().toString(36)}`,
          type: "function",
          function: { name: part.functionCall.name, arguments: JSON.stringify(part.functionCall.args ?? {}) },
        });
      }
    }
    if (!sentRole) {
      yield chunk({ role: "assistant", content: text ? text : "" });
      sentRole = true;
    } else if (text) {
      delta.content = text;
    }
    if (calls.length) delta.tool_calls = calls;
    if (Object.keys(delta).length) yield chunk(delta);
    if (cand.finishReason) finish = mapFinish(cand.finishReason);
  }
  if (!sentRole) yield chunk({ role: "assistant", content: "" });
  yield chunk({}, finish ?? "stop");
  yield encodeSSE({ id, object: "chat.completion.chunk", created, model, choices: [], usage });
  yield SSE_DONE;
  return usage;
}

// ------------------------------------------------------------ provider

function headers(channel: { apiKey: string; headers?: Record<string, string> }): Record<string, string> {
  return { "x-goog-api-key": channel.apiKey, "Content-Type": "application/json", ...(channel.headers ?? {}) };
}

function modelsBase(baseUrl: string): string {
  const b = baseUrl.replace(/\/+$/, "");
  return /\/v\d+(beta)?$/i.test(b) ? b : `${b}/v1beta`;
}

export const geminiProvider: Provider = {
  async chat({ channel, model, body, signal, timeoutMs }: ProviderRequest): Promise<ProviderResult> {
    if (channel.geminiApi === "interactions") return chatInteractions({channel,model,body,signal,timeoutMs});
    const payload = await toGeminiRequest(body, model);
    const base = `${modelsBase(channel.baseUrl)}/models/${encodeURIComponent(model)}`;
    const streaming = !!body.stream;
    const url = streaming ? `${base}:streamGenerateContent?alt=sse` : `${base}:generateContent`;
    const res = await fetchWithTimeout(url, { method: "POST", headers: headers(channel), body: JSON.stringify(payload), signal }, timeoutMs);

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

    if (streaming && res.body) {
      const gen = geminiStream(res.body, model);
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

    const json = (await res.json()) as GeminiResponse;
    const converted = fromGemini(json, model);
    return { ok: true, status: res.status, json: converted, usage: converted.usage as Usage };
  },

  async listModels(channel, timeoutMs): Promise<string[]> {
    const ids:string[]=[];let token='';const started=Date.now();
    for(let page=0;page<50;page++){
      const url=new URL(`${modelsBase(channel.baseUrl)}/models`);url.searchParams.set('pageSize','1000');if(token)url.searchParams.set('pageToken',token);
      const remaining=timeoutMs-(Date.now()-started);if(remaining<=0)throw Error('timeout');
      const res=await fetchWithTimeout(url.toString(),{headers:headers(channel),redirect:'error'},remaining);if(!res.ok)throw Error('HTTP '+res.status);
      const json=await res.json() as {models?:Array<{name:string;supportedGenerationMethods?:string[]}>;nextPageToken?:string};if(!Array.isArray(json.models))throw Error('Invalid model list');
      ids.push(...json.models.filter(m=>!m.supportedGenerationMethods||m.supportedGenerationMethods.includes('generateContent')).map(m=>m.name.replace(/^models\//,'')));if(ids.length>5000)throw Error('Model list too large');
      if(!json.nextPageToken)return ids;if(json.nextPageToken===token)throw Error('Invalid cursor');token=json.nextPageToken;
    }throw Error('Model list too large');
  },
};
