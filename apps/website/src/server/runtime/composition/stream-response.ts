import type { Request, Response } from "express";

export function writeStreamEvent({ res, event, data }: { res: Response; event: string; data: unknown }, _optional = {}): void {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

/** `close` fires once, so a listener attached after an await never hears a client that already left. */
export function abortIfAlreadyClosed({ res, abort }: { res: Response; abort: AbortController }, _optional = {}): void {
  if ((res.destroyed || res.closed) && !res.writableEnded) abort.abort();
}

export function beginStream({ req, res }: { req: Request; res: Response }, _optional = {}): void {
  res.status(200).set({
    "content-type": "text/event-stream",
    "cache-control": "no-cache, no-transform",
    // Omitted on HTTP/2: Node's http2 compat layer throws `ERR_HTTP2_INVALID_CONNECTION_HEADER` the
    // moment a `connection` header reaches the wire, and HTTP/2 has no per-hop connection to name
    // one for. `keep-alive` was never anything but HTTP/1.1's already-default persistent-connection
    // behavior, so an HTTP/1.1 client sees no change.
    ...(req.httpVersionMajor < 2 ? { connection: "keep-alive" } : {}),
    // Proxies that buffer will otherwise hold the whole stream and deliver it at once, which reads
    // to a visitor as a hang rather than a stream.
    "x-accel-buffering": "no",
  });
  res.flushHeaders?.();
}

