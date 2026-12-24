// Incremental NDJSON reader for the backend's progressive /watch response.
//
// The backend flushes one JSON object per line as each source resolves
// (meta → stream* → done), with `X-Accel-Buffering: no` so the reverse proxy
// passes lines through immediately. We yield each parsed object the moment its
// newline arrives, so the UI can surface a source tile before the next one is
// even resolved.

// One damaged line (a proxy cutting the stream short, say) must not discard the
// sources that arrived intact.
function parse<T>(line: string): T | undefined {
  if (!line) return undefined;
  try {
    return JSON.parse(line) as T;
  } catch {
    return undefined;
  }
}

export async function* readNdjson<T = unknown>(
  res: Response,
  signal?: AbortSignal,
): AsyncGenerator<T> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      if (signal?.aborted) break;
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        const item = parse<T>(line);
        if (item !== undefined) yield item;
      }
    }
    const tail = parse<T>(buffer.trim());
    if (tail !== undefined) yield tail;
  } finally {
    reader.cancel().catch(() => {});
  }
}
