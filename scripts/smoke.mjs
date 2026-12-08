// Smoke-тест QuasarAPI: поднимает мок-upstream (OpenAI / Anthropic / Gemini),
// запускает шлюз и прогоняет сценарии. Запуск: node scripts/smoke.mjs
import http from "node:http";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MOCK_PORT = 18080;
const API_PORT = 18081;
const API = `http://127.0.0.1:${API_PORT}`;
const ADMIN = { Authorization: "Bearer smoke-admin", "Content-Type": "application/json" };

let failures = 0;
function check(name, cond, detail = "") {
  if (cond) console.log(`  ✓ ${name}`);
  else {
    failures++;
    console.log(`  ✗ ${name}${detail ? " — " + detail : ""}`);
  }
}

// ----------------------------------------------------------------- mock upstream

const sse = (obj) => `data: ${JSON.stringify(obj)}\n\n`;

function openaiChunk(delta, finish = null, extra = {}) {
  return { id: "chatcmpl-mock", object: "chat.completion.chunk", created: 1, model: "mock", choices: [{ index: 0, delta, finish_reason: finish }], ...extra };
}

const mock = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const url = req.url;
    const body = raw ? JSON.parse(raw) : {};
    const key = req.headers.authorization?.replace("Bearer ", "") || req.headers["x-api-key"];

    if (req.method === "GET" && url === "/v1/models") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ object: "list", data: [{ id: "gpt-test" }, { id: "discovered-model" }] }));
    }

    // ---------------------------------------------------------- OpenAI format
    if (url === "/v1/chat/completions") {
      if (key === "primary-key" && body.model === "fb-model") {
        res.writeHead(500, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ error: { message: "primary exploded", type: "server_error" } }));
      }
      if (body.model === "bad-req") {
        res.writeHead(400, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ error: { message: "bad request from user", type: "invalid_request_error" } }));
      }
      if (body.stream) {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(sse(openaiChunk({ role: "assistant", content: "" })));
        res.write(sse(openaiChunk({ content: "Hel" })));
        res.write(sse(openaiChunk({ content: "lo" })));
        if (body.stream_options?.include_usage) {
          res.write(sse(openaiChunk({}, "stop", { usage: { prompt_tokens: 7, completion_tokens: 2, total_tokens: 9 } })));
        }
        res.write("data: [DONE]\n\n");
        return res.end();
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({
        id: "chatcmpl-mock", object: "chat.completion", created: 1, model: body.model,
        choices: [{ index: 0, message: { role: "assistant", content: `ok:${key}:${body.model}` }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
      }));
    }

    // -------------------------------------------------------- Anthropic format
    if (url === "/v1/messages") {
      const wantsTool = body.tools?.length && body.messages?.at(-1)?.role === "user";
      const lastIsToolResult = body.messages?.at(-1)?.content?.some((b) => b.type === "tool_result");
      if (body.stream) {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(`event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { usage: { input_tokens: 12, output_tokens: 1 } } })}\n\n`);
        res.write(`event: content_block_start\ndata: ${JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } })}\n\n`);
        res.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Claude " } })}\n\n`);
        res.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "stream" } })}\n\n`);
        res.write(`event: content_block_stop\ndata: ${JSON.stringify({ type: "content_block_stop", index: 0 })}\n\n`);
        res.write(`event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3 } })}\n\n`);
        res.write(`event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`);
        return res.end();
      }
      const content = wantsTool && !lastIsToolResult
        ? [{ type: "tool_use", id: "toolu_1", name: body.tools[0].name, input: { city: "Moscow" } }]
        : [{ type: "text", text: "Claude reply" }];
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ id: "msg_1", type: "message", role: "assistant", content, stop_reason: wantsTool ? "tool_use" : "end_turn", usage: { input_tokens: 12, output_tokens: 3 } }));
    }

    // ---------------------------------------------------------- Gemini format
    if (url.startsWith("/v1beta/models/gemini-test")) {
      if (url.includes("streamGenerateContent")) {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(sse({ candidates: [{ content: { role: "model", parts: [{ text: "Gem" }] } }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 1, totalTokenCount: 6 } }));
        res.write(sse({ candidates: [{ content: { role: "model", parts: [{ text: "ini" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2, totalTokenCount: 7 } }));
        return res.end();
      }
      const resp = {
        candidates: [{ content: { role: "model", parts: [{ text: "Gemini reply" }] }, finishReason: "STOP" }],
        usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2, totalTokenCount: 7 },
      };
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify(resp));
    }

    res.writeHead(404);
    res.end("not found");
  });
});

// ---------------------------------------------------------------------- helpers

async function waitHealth() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${API}/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("gateway did not start");
}

async function readSSE(res) {
  const text = await res.text();
  return text
    .split("\n")
    .filter((l) => l.startsWith("data:"))
    .map((l) => l.slice(5).trim())
    .filter((d) => d && d !== "[DONE]")
    .map((d) => JSON.parse(d));
}

// ------------------------------------------------------------------------ main

async function main() {
  fs.rmSync(path.join(root, "data", "smoke.db"), { force: true });
  await new Promise((r) => mock.listen(MOCK_PORT, "127.0.0.1", r));

  const gw = spawn(process.execPath, ["dist/index.js"], {
    cwd: root,
    env: { ...process.env, QUASAR_CONFIG: "config.smoke.yaml", QUASAR_ADMIN_TOKEN: "smoke-admin", LOG_LEVEL: "warn" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  gw.stdout.on("data", (d) => process.stdout.write("[gw] " + d));
  gw.stderr.on("data", (d) => process.stderr.write("[gw] " + d));

  try {
    await waitHealth();
    console.log("gateway is up");

    // --- ключи
    let r = await fetch(`${API}/v1/models`);
    check("no auth -> 401", r.status === 401);

    r = await fetch(`${API}/admin/keys`, { method: "POST", headers: ADMIN, body: JSON.stringify({ name: "test", limitUsd: null }) });
    const created = await r.json();
    check("admin creates key", r.status === 201 && created.key?.startsWith("sk-qua-"), JSON.stringify(created));
    const H = { Authorization: `Bearer ${created.key}`, "Content-Type": "application/json" };

    r = await fetch(`${API}/admin/keys`, { headers: { Authorization: "Bearer wrong" } });
    check("bad admin token -> 401", r.status === 401);

    // --- non-stream + alias
    r = await fetch(`${API}/v1/chat/completions`, { method: "POST", headers: H, body: JSON.stringify({ model: "gpt", messages: [{ role: "user", content: "hi" }] }) });
    let json = await r.json();
    check("non-stream 200 via alias", r.status === 200, JSON.stringify(json));
    check("served by 'primary' channel", r.headers.get("x-upstream-channel") === "primary");
    check("content from upstream", json.choices?.[0]?.message?.content === "ok:primary-key:gpt-test");

    // --- fallback
    r = await fetch(`${API}/v1/chat/completions`, { method: "POST", headers: H, body: JSON.stringify({ model: "fb-model", messages: [{ role: "user", content: "hi" }] }) });
    json = await r.json();
    check("fallback to 'good' on 500", r.status === 200 && r.headers.get("x-upstream-channel") === "good", JSON.stringify(json));

    // --- stream
    r = await fetch(`${API}/v1/chat/completions`, { method: "POST", headers: H, body: JSON.stringify({ model: "gpt-test", messages: [{ role: "user", content: "hi" }], stream: true }) });
    check("stream content-type", r.headers.get("content-type")?.includes("text/event-stream"));
    const events = await readSSE(r);
    check("stream role chunk", events[0]?.choices?.[0]?.delta?.role === "assistant");
    const text = events.map((e) => e.choices?.[0]?.delta?.content ?? "").join("");
    check("stream text assembled", text === "Hello", text);
    check("stream usage captured", events.at(-1)?.usage?.total_tokens === 9);

    // --- 400 is not retried
    r = await fetch(`${API}/v1/chat/completions`, { method: "POST", headers: H, body: JSON.stringify({ model: "bad-req", messages: [] }) });
    json = await r.json();
    check("400 passed through", r.status === 400 && json.error?.message === "bad request from user", JSON.stringify(json));

    // --- unknown model
    r = await fetch(`${API}/v1/chat/completions`, { method: "POST", headers: H, body: JSON.stringify({ model: "nope", messages: [] }) });
    check("unknown model -> 404", r.status === 404);

    // --- validation
    r = await fetch(`${API}/v1/chat/completions`, { method: "POST", headers: H, body: JSON.stringify({ model: "gpt-test" }) });
    check("missing messages -> 400", r.status === 400);

    // --- anthropic
    r = await fetch(`${API}/v1/chat/completions`, { method: "POST", headers: H, body: JSON.stringify({ model: "claude-test", messages: [{ role: "system", content: "sys" }, { role: "user", content: "hi" }] }) });
    json = await r.json();
    check("anthropic non-stream", r.status === 200 && json.choices?.[0]?.message?.content === "Claude reply" && json.usage?.total_tokens === 15, JSON.stringify(json));

    r = await fetch(`${API}/v1/chat/completions`, { method: "POST", headers: H, body: JSON.stringify({ model: "claude-test", messages: [{ role: "user", content: "hi" }], stream: true }) });
    const aEvents = await readSSE(r);
    check("anthropic stream", aEvents.map((e) => e.choices?.[0]?.delta?.content ?? "").join("") === "Claude stream" && aEvents.at(-1)?.usage?.total_tokens === 15, JSON.stringify(aEvents));

    const tools = [{ type: "function", function: { name: "get_weather", parameters: { type: "object", properties: { city: { type: "string" } } } } }];
    r = await fetch(`${API}/v1/chat/completions`, { method: "POST", headers: H, body: JSON.stringify({ model: "claude-test", messages: [{ role: "user", content: "weather?" }], tools }) });
    json = await r.json();
    const tc = json.choices?.[0]?.message?.tool_calls?.[0];
    check("anthropic tool_use -> tool_calls", tc?.function?.name === "get_weather" && tc?.function?.arguments === '{"city":"Moscow"}' && json.choices?.[0]?.finish_reason === "tool_calls", JSON.stringify(json));

    r = await fetch(`${API}/v1/chat/completions`, { method: "POST", headers: H, body: JSON.stringify({ model: "claude-test", messages: [{ role: "user", content: "weather?" }, { role: "assistant", content: null, tool_calls: [{ id: "toolu_1", type: "function", function: { name: "get_weather", arguments: '{"city":"Moscow"}' } }] }, { role: "tool", tool_call_id: "toolu_1", content: "+5" }], tools }) });
    json = await r.json();
    check("anthropic tool_result roundtrip", json.choices?.[0]?.message?.content === "Claude reply", JSON.stringify(json));

    // --- gemini
    r = await fetch(`${API}/v1/chat/completions`, { method: "POST", headers: H, body: JSON.stringify({ model: "gemini-test", messages: [{ role: "user", content: "hi" }] }) });
    json = await r.json();
    check("gemini non-stream", json.choices?.[0]?.message?.content === "Gemini reply" && json.usage?.total_tokens === 7, JSON.stringify(json));

    r = await fetch(`${API}/v1/chat/completions`, { method: "POST", headers: H, body: JSON.stringify({ model: "gemini-test", messages: [{ role: "user", content: "hi" }], stream: true }) });
    const gEvents = await readSSE(r);
    check("gemini stream", gEvents.map((e) => e.choices?.[0]?.delta?.content ?? "").join("") === "Gemini" && gEvents.at(-1)?.usage?.total_tokens === 7, JSON.stringify(gEvents));

    // --- models catalog
    r = await fetch(`${API}/v1/models`, { headers: H });
    json = await r.json();
    const ids = json.data?.map((m) => m.id) ?? [];
    check("models listed", ["gpt", "gpt-test", "fb-model", "claude-test", "gemini-test"].every((m) => ids.includes(m)), ids.join(","));
    await new Promise((r) => setTimeout(r, 500));
    r = await fetch(`${API}/v1/models`, { headers: H });
    json = await r.json();
    check("unselected discovered models excluded", !json.data?.some((m) => m.id === "discovered-model"));

    // --- admin
    r = await fetch(`${API}/admin/summary?hours=1`, { headers: ADMIN });
    json = await r.json();
    check("summary counts", json.requests >= 10 && json.errors >= 2, JSON.stringify(json));
    check("cost computed", json.byModel.find((m) => m.model === "gpt")?.cost_usd > 0, JSON.stringify(json.byModel));
    check("cost recorded by channel", json.byChannel.some((c) => c.channel === "claude" && c.requests === 4), JSON.stringify(json.byChannel));

    r = await fetch(`${API}/admin/channels`, { headers: ADMIN });
    json = await r.json();
    check("channels masked", json.channels?.[0]?.apiKey === "primar…key" && json.channels.length === 4, JSON.stringify(json.channels?.[0]));

    r = await fetch(`${API}/admin/channels/good/test`, { method: "POST", headers: ADMIN, body: JSON.stringify({ model: "gpt-test" }) });
    json = await r.json();
    check("channel test ok", json.ok === true && json.content === "ok:good-key:gpt-test", JSON.stringify(json));

    // --- budget limit
    const k2 = await (await fetch(`${API}/admin/keys`, { method: "POST", headers: ADMIN, body: JSON.stringify({ name: "poor", limitUsd: 0 }) })).json();
    r = await fetch(`${API}/v1/chat/completions`, { method: "POST", headers: { Authorization: `Bearer ${k2.key}`, "Content-Type": "application/json" }, body: JSON.stringify({ model: "gpt-test", messages: [] }) });
    check("exhausted budget -> 402", r.status === 402);
  } finally {
    gw.kill();
    mock.close();
  }

  console.log(failures ? `\nFAILED: ${failures}` : "\nALL PASSED");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
