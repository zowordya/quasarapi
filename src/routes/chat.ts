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
  const prompt = Number(u?.prompt_tokens ?? 0);
  const completion = Number(u?.completion_tokens ?? 0);
  return { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion };
}

export function registerChatRoute(app: FastifyInstance, { cfg, router, store }: Deps): void {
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
      const keyRow = store.getKey(key.id);
      if (keyRow && store.isOverLimit(keyRow)) {
        throw ApiError.insufficientQuota(`API key "${key.name}" has exhausted its budget (${keyRow.limit_usd} USD).`);
      }

      const resolved = router.resolve(body.model);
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

      const tried: string[] = [];
      let lastError: ProviderErrorBody | null = null;
      let lastStatus = 0;

      const record = (channel: string | null, status: "ok" | "error", httpStatus: number | null, usage: Usage, error: string | null) => {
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
          cost_usd: status === "ok" ? computeCost(resolved.model, cfg.pricing, usage) : 0,
          latency_ms: Date.now() - started,
          error,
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
          const message = err instanceof Error ? err.message : String(err);
          if (controller.signal.aborted) {
            // Клиент отключился — не считаем ошибкой канала.
            record(channel.id, "error", null, usageFromAny(undefined), "client_disconnected");
            reply.hijack();
            return;
          }
          const isTimeout = /timeout|timed out|aborted/i.test(message);
          const msg = `${channel.id}: ${isTimeout ? `upstream timeout after ${cfg.routing.requestTimeoutSec}s` : message}`;
          router.recordFailure(channel.id, msg);
          lastError = { error: { message: msg, type: "api_error", code: "upstream_error", param: null } };
          lastStatus = 502;
          record(channel.id, "error", null, usageFromAny(undefined), msg);
          continue;
        }

        if (!result.ok) {
          const message = result.error.error.message;
          const status = result.status;
          // 404 «model not found» и 401/403 (плохой ключ канала) — пробуем следующий канал;
          // 400/413/422 — ошибка в самом запросе, другой канал не поможет.
          const modelNotFound = status === 404 && /model|not_found|does not exist/i.test(message);
          const retryable =
            status === 404 ||
            status === 401 ||
            status === 403 ||
            cfg.routing.retryOnStatus.includes(status);

          record(channel.id, "error", status, usageFromAny(undefined), `${channel.id}: ${message}`);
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
          const tapped = result.stream.pipeThrough(
            tapSSE((data) => {
              if (data === "[DONE]") return;
              try {
                const j = JSON.parse(data) as Record<string, unknown>;
                if (j.usage && typeof j.usage === "object") usage = usageFromAny(j.usage as Partial<Usage>);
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
          record(channel.id, status, status === "ok" ? 200 : 502, usage, error);
          return;
        }

        const usage = result.usage ?? { prompt_tokens: estPrompt, completion_tokens: 0, total_tokens: estPrompt };
        record(channel.id, "ok", result.status, usage, null);
        return reply.code(result.status).send(result.json);
      }

      const message = lastError?.error.message ?? "no upstream available";
      const status = lastStatus === 429 ? 429 : lastStatus === 401 || lastStatus === 403 ? lastStatus : 502;
      if (status === 429) reply.header("Retry-After", "5");
      throw new ApiError(status, `All upstream channels failed (${tried.join(", ")}). Last error: ${message}`, "upstream_error", "api_error");
    },
  );
}
