/**
 * Converts between Node's http module and web-standard Request and Response.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";

/**
 * Returns the origin that the browser sees. Cloud Run ends TLS in front of the
 * container, so the request arrives as http. The front end sets
 * `x-forwarded-proto: https`. Without it, the Origin check in `/api/token` fails
 * on every request in production.
 */
export function publicOrigin(headers: IncomingMessage["headers"]): string {
  const forwarded = headers["x-forwarded-proto"];
  const proto = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(",")[0]?.trim();
  const scheme = proto === "https" ? "https" : "http";
  const host = headers.host ?? "localhost";
  return `${scheme}://${host}`;
}

export function toWebRequest(req: IncomingMessage): Request {
  const url = new URL(req.url ?? "/", publicOrigin(req.headers));
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) headers.append(name, item);
  }
  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  return new Request(url, {
    method: req.method,
    headers,
    body: hasBody ? (Readable.toWeb(req) as ReadableStream<Uint8Array>) : null,
    // Node requires this for a streamed request body.
    ...(hasBody ? { duplex: "half" } : {}),
  } as RequestInit);
}

export async function sendWebResponse(response: Response, res: ServerResponse): Promise<void> {
  res.statusCode = response.status;
  response.headers.forEach((value, name) => res.setHeader(name, value));
  if (response.body) {
    res.end(Buffer.from(await response.arrayBuffer()));
  } else {
    res.end();
  }
}
