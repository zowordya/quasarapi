/**
 * Утилиты для Server-Sent Events: разбор SSE-потока upstream и сборка SSE для клиента.
 */
export interface SSEEvent {
  event: string;
  data: string;
  id?: string;
}

const encoder = new TextEncoder();

/** Построчно разобрать байтовый поток в события SSE. */
export async function* readSSE(body: ReadableStream<Uint8Array>): AsyncGenerator<SSEEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let event = "message";
  let dataLines: string[] = [];
  let lastId: string | undefined;

  const dispatch = (): SSEEvent | null => {
    if (dataLines.length === 0) {
      event = "message";
      return null;
    }
    const ev: SSEEvent = { event, data: dataLines.join("\n") };
    if (lastId !== undefined) ev.id = lastId;
    event = "message";
    dataLines = [];
    return ev;
  };

  const handleLine = (line: string): SSEEvent | null => {
    if (line === "") return dispatch();
    if (line.startsWith(":")) return null; // comment / keep-alive
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    switch (field) {
      case "event": event = value; return null;
      case "data": dataLines.push(value); return null;
      case "id": if (!value.includes("\0")) lastId = value; return null;
      default: return null; // retry, unknown
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      // Разделяем по \n, убирая возможный \r (CRLF).
      while ((nl = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, nl).replace(/\r$/, "");
        buffer = buffer.slice(nl + 1);
        const ev = handleLine(line);
        if (ev) yield ev;
      }
    }
    buffer += decoder.decode();
    if (buffer) {
      const ev = handleLine(buffer.replace(/\r$/, ""));
      if (ev) yield ev;
    }
    const tail = dispatch();
    if (tail) yield tail;
  } finally {
    reader.releaseLock();
  }
}

/** Сериализовать событие SSE в байты. */
export function encodeSSE(data: unknown, event?: string): Uint8Array {
  const payload = typeof data === "string" ? data : JSON.stringify(data);
  const head = event ? `event: ${event}\n` : "";
  return encoder.encode(`${head}data: ${payload}\n\n`);
}

export const SSE_DONE = encoder.encode("data: [DONE]\n\n");

/**
 * Прозрачный «отвод» от SSE-потока: байты идут дальше без изменений,
 * а каждая строка data: дополнительно передаётся в onData.
 */
export function tapSSE(onData: (data: string) => void): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new TextDecoder();
  let buffer = "";
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      controller.enqueue(chunk);
      buffer += decoder.decode(chunk, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, nl).replace(/\r$/, "");
        buffer = buffer.slice(nl + 1);
        if (line.startsWith("data:")) onData(line.slice(5).trimStart());
      }
    },
    flush() {
      const rest = buffer.trim();
      if (rest.startsWith("data:")) onData(rest.slice(5).trimStart());
    },
  });
}
