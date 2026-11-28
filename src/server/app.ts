/**
 * The HTTP handler for the demo. It uses web-standard Request and Response, so the
 * tests call it directly. `main.ts` runs it in Node on Cloud Run.
 *
 *   POST /api/token   -> an ephemeral Gemini Live API token for the browser
 *   GET  /api/health  -> tells the page if the server has a key and a passcode
 *   all other paths   -> static files from ./public
 */
import { MODEL, PASSCODE_HEADER, type HealthResponse, type TokenResponse } from "../shared/constants";
import { createEphemeralToken, safeEqual, TokenError } from "./token";

/** Serves the files in public/. */
export interface StaticFiles {
  fetch(request: Request): Promise<Response>;
}

export interface Env {
  ASSETS: StaticFiles;
  /** Secret. From `.env` locally, from Secret Manager on Cloud Run. */
  GEMINI_API_KEY?: string;
  /** Optional secret. If it is set, the page must send the same passcode. */
  DEMO_PASSCODE?: string;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

async function handleToken(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") {
    return json({ error: "Use POST." }, 405);
  }

  // Only this site can ask for a token. Browsers always send Origin with a POST.
  const origin = request.headers.get("origin");
  if (origin !== new URL(request.url).origin) {
    return json({ error: "This endpoint accepts requests from the demo page only." }, 403);
  }

  if (env.DEMO_PASSCODE) {
    const passcode = request.headers.get(PASSCODE_HEADER) ?? "";
    if (!safeEqual(passcode, env.DEMO_PASSCODE)) {
      return json({ error: "The passcode is not correct." }, 401);
    }
  }

  if (!env.GEMINI_API_KEY) {
    return json({ error: "The server has no GEMINI_API_KEY. Add it to .env, or to Secret Manager for Cloud Run." }, 500);
  }

  try {
    const token = await createEphemeralToken(env.GEMINI_API_KEY);
    const body: TokenResponse = { ...token, model: MODEL };
    return json(body);
  } catch (error) {
    if (error instanceof TokenError) {
      return json({ error: error.message }, error.status);
    }
    return json({ error: "The token request failed." }, 502);
  }
}

export const app = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (pathname === "/api/token") {
      return handleToken(request, env);
    }
    if (pathname === "/api/health") {
      const body: HealthResponse = {
        ok: true,
        hasKey: Boolean(env.GEMINI_API_KEY),
        passcodeRequired: Boolean(env.DEMO_PASSCODE),
        model: MODEL,
      };
      return json(body);
    }
    if (pathname.startsWith("/api/")) {
      return json({ error: "Not found." }, 404);
    }
    return env.ASSETS.fetch(request);
  },
};
