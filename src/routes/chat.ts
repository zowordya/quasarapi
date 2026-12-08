import type { Accounts } from "../accounts.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { AppConfig } from "../config.js";
import type { Store } from "../db.js";
import { ApiError } from "../errors.js";
import { computeCost, estimatePromptTokens, estimateTokens } from "../pricing.js";
import { providers } from "../providers/index.js";
import type { ChatCompletionRequest, ProviderErrorBody, Usage } from "../providers/types.js";
import { Router, upstreamModelName } from "../router.js";
import { tapSSE } from "../sse.js";

export interface Deps {
  accounts?: Accounts;
  cfg: AppConfig;
  router: Router;
  store: Store;
}

declare module "fastify" {
  interface FastifyRequest {
    apiKey?: { id: number; name: string; key_prefix: string };
  }
}

const STREAM_HEADERS = {
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
};

function usageFromAny(u: Partial<Usage> | undefined): Usage {
  const clean = (x: unknown) => typeof x === "number" && Number.isFinite(x) && x >= 0 ? Math.ceil(x) : 0;
  const prompt = clean(u?.prompt_tokens);
  const completion = clean(u?.completion_tokens);
  return { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion };
}

export function registerChatRoute(app: FastifyInstance, { cfg, router, store, accounts }: Deps): void {
  const timeoutMs = cfg.routing.requestTimeoutSec * 1000;

  app.post<{ Body: ChatCompletionRequest }>(
    `${cfg.server.prefix}/chat/completions`,
    async (req: FastifyRequest<{ Body: ChatCompletionRequest }>, reply: FastifyReply) => {
      const started = Date.now();
      const body = req.body;
      const key = req.apiKey;
      if (!key) throw ApiError.unauthorized();

      if (!body || typeof body !== "object" || !Array.isArray(body.messages)) {
        throw ApiError.badRequest("'messages' must be an array", "messages");
      }
      if (typeof body.model !== "string" || !body.model) {
        throw ApiError.badRequest("'model' is required", "model");
      }
      if (body.messages.some(m => !m || typeof m !== "object" || typeof m.role !== "string") || body.messages.length > 500) throw ApiError.badRequest("Invalid messages");
      if (body.tools !== undefined && (!Array.isArray(body.tools) || body.tools.some(t => !t || typeof t !== "object" || !t.function || typeof t.function.name !== "string"))) throw ApiError.badRequest("Invalid tools");
      const keyRow = store.getKey(key.id);
      if (keyRow && store.isOverLimit(keyRow)) {
        throw ApiError.insufficientQuota(`API key "${key.name}" has exhausted its budget (${keyRow.limit_usd} USD).`);
      }

      const owner = accounts?.keyOwner(key.id);
      if (owner && !owner.models.includes(body.model)) throw new ApiError(403, "Model is not allowed for this key", "model_not_allowed");
      const resolved = router.resolve(body.model, store.getKeyRoutes(key.id));
      if (!resolved.channels.length) {
        const hint = resolved.skipped.length
          ? ` Skipped: ${resolved.skipped.map((s) => `${s.id} (${s.reason})`).join(", ")}.`
          : "";
        throw ApiError.modelNotFound(`${body.model}.${hint}`, 404);
      }

      const stream = body.stream === true;
      const estPrompt = estimatePromptTokens(body.messages);
      const controller = new AbortController();
      // 'close' на response (а не на request) означает обрыв соединения клиентом.
      reply.raw.on("close", () => {
        if (!reply.raw.writableFinished) controller.abort();
      });

      let reservation: string | undefined;
      let consumed = 0;
      let bound = 0;
      if (owner && accounts) {
        if (body.n !== undefined && body.n !== 1) throw ApiError.badRequest("Only n=1 is supported for account quotas");
        const max = body.max_completion_tokens ?? body.max_tokens ?? 1024;
        if (!Number.isSafeInteger(max) || max < 1 || max > 8192) throw ApiError.badRequest("max_tokens must be between 1 and 8192");
        body.max_tokens = max;
        if (body.max_completion_tokens !== undefined) body.max_completion_tokens = max;
        if (Buffer.byteLength(JSON.stringify(body)) > 262144) throw ApiError.badRequest("Account requests are limited to 256 KiB");
        bound = Math.max(estPrompt, Buffer.byteLength(JSON.stringify({messages:body.messages,tools:body.tools}))) + body.messages.length * 128 + max;
        reservation = accounts.reserve(owner.user_id, bound * resolved.channels.length, timeoutMs * resolved.channels.length + 120000);
      }
      try {
      const tried: string[] = [];
      let lastError: ProviderErrorBody | null = null;
      let lastStatus = 0;

      const redact = (message: string) => cfg.channels.reduce((text,ch) => ch.apiKey ? text.split(ch.apiKey).join("[redacted]") : text, message);
      const record = (channel: string | null, status: "ok" | "error", httpStatus: number | null, usage: Usage, error: string | null, estimated = false) => {
        consumed += Math.max(0, usage.prompt_tokens) + Math.max(0, usage.completion_tokens);
        store.recordUsage({
          key_id: key.id,
          key_name: key.name,
          model: body.model,
          channel,
          status,
          http_status: httpStatus,
          stream: stream ? 1 : 0,
          prompt_tokens: usage.prompt_tokens,
          completion_tokens: usage.completion_tokens,
          cost_usd: computeCost(resolved.model, cfg.pricing, usage),
          usage_estimated: estimated ? 1 : 0,
          latency_ms: Date.now() - started,
          error: error ? redact(error) : null,
        });
      };

      for (const channel of resolved.channels) {
        const provider = providers[channel.type];
        tried.push(channel.id);
        let result: Awaited<ReturnType<typeof provider.chat>>;
        try {
          result = await provider.chat({
            channel,
            model: upstreamModelName(channel, resolved.model),
            body,
            signal: controller.signal,
            timeoutMs,
          });
        } catch (err) {
          const message = redact(err instanceof Error ? err.message : String(err));
          if (controller.signal.aborted) {
            // Клиент отключился — не считаем ошибкой канала.
            record(channel.id, "error", null, usageFromAny({prompt_tokens: bound, completion_tokens:0}), "client_disconnected", true);
            reply.hijack();
            return;
          }
          const isTimeout = /timeout|timed out|aborted/i.test(message);
          const msg = `${channel.id}: ${isTimeout ? `upstream timeout after ${cfg.routing.requestTimeoutSec}s` : message}`;
          router.recordFailure(channel.id, msg);
          lastError = { error: { message: msg, type: "api_error", code: "upstream_error", param: null } };
          lastStatus = 502;
          record(channel.id, "error", null, usageFromAny({prompt_tokens: bound, completion_tokens:0}), msg, true);
          continue;
        }

        if (!result.ok) {
          const message = redact(result.error.error.message);
          result.error.error.message = message;
          const status = result.status;
          // 404 «model not found» и 401/403 (плохой ключ канала) — пробуем следующий канал;
          // 400/413/422 — ошибка в самом запросе, другой канал не поможет.
          const modelNotFound = status === 404 && /model|not_found|does not exist/i.test(message);
          const retryable =
            status === 404 ||
            status === 401 ||
            status === 403 ||
            cfg.routing.retryOnStatus.includes(status);

          record(channel.id, "error", status, usageFromAny(result.usage), `${channel.id}: ${message}`);
          if (retryable && !modelNotFound) router.recordFailure(channel.id, message);

          if (!retryable) {
            if (status === 429) reply.header("Retry-After", "5");
            return reply.code(status).send(result.error);
          }
          lastError = { error: { ...result.error.error, message: `${channel.id}: ${message}` } };
          lastStatus = status;
          continue;
        }

        // ---------------------------------------------------------- успех
        router.recordSuccess(channel.id);
        reply.header("X-Upstream-Channel", channel.id);

        if ("stream" in result) {
          let usage: Usage = { prompt_tokens: estPrompt, completion_tokens: 0, total_tokens: estPrompt };
          let status: "ok" | "error" = "ok";
          let error: string | null = null;
          let completionText = "";
          let estimated = true;
          const tapped = result.stream.pipeThrough(
            tapSSE((data) => {
              if (data === "[DONE]") return;
              try {
                const j = JSON.parse(data) as Record<string, unknown>;
                if (j.usage && typeof j.usage === "object") { usage = usageFromAny(j.usage as Partial<Usage>); estimated = false; }
                if (j.error) {
                  status = "error";
                  const e = j.error as Record<string, unknown>;
                  error = String(e.message ?? "upstream error");
                }
                const choices = j.choices as Array<{ delta?: { content?: unknown } }> | undefined;
                const c = choices?.[0]?.delta?.content;
                if (typeof c === "string") completionText += c;
              } catch {
                /* not JSON — ignore */
              }
            }),
          );

          reply.hijack();
          reply.raw.writeHead(200, {
            "Content-Type": result.contentType || "text/event-stream",
            ...STREAM_HEADERS,
            "X-Upstream-Channel": channel.id,
          });
          try {
            const reader = tapped.getReader();
            for (;;) {
              const { value, done } = await reader.read();
              if (done) break;
              if (!reply.raw.write(value)) {
                await new Promise<void>((resolve) => reply.raw.once("drain", resolve));
              }
            }
            reply.raw.end();
          } catch (err) {
            reply.raw.end();
            if (controller.signal.aborted) {
              status = "error";
              error = error ?? "client_disconnected";
            } else {
              status = "error";
              error = error ?? (err instanceof Error ? err.message : String(err));
            }
          }
          if (!usage.completion_tokens && completionText) usage = { ...usage, completion_tokens: estimateTokens(completionText) };
          if (owner && estimated && (status === "error" || !usage.completion_tokens)) usage = usageFromAny({prompt_tokens: bound, completion_tokens:0});
          record(channel.id, status, status === "ok" ? 200 : 502, usage, error, estimated);
          return;
        }

        const fallback = owner ? bound : estPrompt;
        const usage = result.usage ? usageFromAny(result.usage) : { prompt_tokens: fallback, completion_tokens: 0, total_tokens: fallback };
        record(channel.id, "ok", result.status, usage, null, !result.usage);
        return reply.code(result.status).send(result.json);
      }

      const message = lastError?.error.message ?? "no upstream available";
      const status = lastStatus === 429 ? 429 : lastStatus === 401 || lastStatus === 403 ? lastStatus : 502;
      if (status === 429) reply.header("Retry-After", "5");
      throw new ApiError(status, `All upstream channels failed (${tried.join(", ")}). Last error: ${message}`, "upstream_error", "api_error");
      } finally {
        if (reservation && accounts) accounts.settle(reservation, Math.ceil(consumed));
      }
    },
  );
}
