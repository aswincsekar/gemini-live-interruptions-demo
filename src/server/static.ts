/**
 * Serves the files in public/ from disk. Cloud Run has no static file host, so
 * the server does it. The files are small, so it reads each one into memory.
 */
import { readFile, stat } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import type { StaticFiles } from "./app";

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  // The microphone worklet must have a JavaScript type, or `audioWorklet.addModule` fails.
  ".js": "text/javascript; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};

function notFound(): Response {
  return new Response("Not found.", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
}

/**
 * Returns the absolute path of the file for a URL path, or null if the path is
 * outside the root. `/` and paths that end in `/` map to index.html.
 */
export function resolveStaticPath(root: string, pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  if (decoded.endsWith("/")) decoded += "index.html";

  const base = resolve(root);
  const file = resolve(join(base, decoded));
  return file.startsWith(base + sep) ? file : null;
}

export function createStaticFiles(root: string): StaticFiles {
  return {
    async fetch(request: Request): Promise<Response> {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response("Use GET.", { status: 405, headers: { allow: "GET, HEAD" } });
      }
      const file = resolveStaticPath(root, new URL(request.url).pathname);
      if (!file) return notFound();

      try {
        const info = await stat(file);
        if (!info.isFile()) return notFound();
        const body = request.method === "HEAD" ? null : await readFile(file);
        return new Response(body, {
          headers: {
            "content-type": CONTENT_TYPES[extname(file).toLowerCase()] ?? "application/octet-stream",
            // The demo changes often before a talk. Always revalidate.
            "cache-control": "no-cache",
            "x-content-type-options": "nosniff",
          },
        });
      } catch {
        return notFound();
      }
    },
  };
}
