/** fetch с таймаутом и объединением сигналов отмены. */
export async function fetchWithTimeout(
  url: string,
  init: RequestInit & { signal?: AbortSignal },
  timeoutMs: number,
): Promise<Response> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  return fetch(url, { ...init, signal });
}

/** Читать тело ответа с ограничением размера (для ошибок upstream). */
export async function readBodyText(res: Response, maxBytes = 64 * 1024): Promise<string> {
  const buf = new Uint8Array(maxBytes);
  const reader = res.body?.getReader();
  if (!reader) return "";
  let offset = 0;
  try {
    while (offset < maxBytes) {
      const { value, done } = await reader.read();
      if (done) break;
      const n = Math.min(value.length, maxBytes - offset);
      buf.set(value.subarray(0, n), offset);
      offset += n;
      if (n < value.length) break;
    }
  } finally {
    reader.releaseLock();
  }
  try {
    await res.body?.cancel();
  } catch {
    /* already consumed */
  }
  return new TextDecoder().decode(buf.subarray(0, offset));
}
