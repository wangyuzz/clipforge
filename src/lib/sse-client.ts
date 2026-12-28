/**
 * Consume an SSE stream of `data: <json>\n\n` events (or fall back to a regular JSON response).
 * Returns the final `done` payload (or parsed JSON body for non-SSE responses).
 */
export async function readSseJsonStream<T extends Record<string, unknown> = Record<string, unknown>>(
  res: Response,
  onEvent: (evt: Record<string, unknown>) => void,
  fallbackError: string,
): Promise<T> {
  const ct = res.headers.get("content-type") || "";
  if (!res.ok) {
    const errJson = await res.json().catch(() => ({}));
    throw new Error(
      typeof (errJson as { error?: unknown }).error === "string"
        ? (errJson as { error: string }).error
        : fallbackError,
    );
  }
  if (!ct.includes("text/event-stream") || !res.body) {
    return (await res.json()) as T;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let donePayload: T | null = null;

  const handleChunk = (rawChunk: string) => {
    const dataLine = rawChunk
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .join("\n");
    if (!dataLine) return;
    let evt: Record<string, unknown>;
    try {
      evt = JSON.parse(dataLine) as Record<string, unknown>;
    } catch {
      return;
    }
    if (evt.type === "error") {
      throw new Error(typeof evt.error === "string" ? evt.error : fallbackError);
    }
    onEvent(evt);
    if (evt.type === "done") {
      donePayload = evt as T;
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let sepIdx = buffer.indexOf("\n\n");
      while (sepIdx !== -1) {
        const chunk = buffer.slice(0, sepIdx);
        buffer = buffer.slice(sepIdx + 2);
        handleChunk(chunk);
        sepIdx = buffer.indexOf("\n\n");
      }
    }
    if (buffer.trim()) handleChunk(buffer);
  } finally {
    reader.releaseLock();
  }

  if (!donePayload) throw new Error(fallbackError);
  return donePayload;
}
