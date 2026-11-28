/**
 * Makes ephemeral tokens for the Gemini Live API.
 *
 * The API key stays on the server. The browser gets a token that:
 *   - can start one session only,
 *   - must start that session in the next two minutes,
 *   - stops after 30 minutes.
 *
 * Ephemeral tokens are in the v1alpha API. The request is the same one that the
 * @google/genai SDK sends from `ai.authTokens.create()`.
 */

const TOKEN_URL = "https://generativelanguage.googleapis.com/v1alpha/auth_tokens";

/** How long the browser has to open the session. */
export const CONNECT_WINDOW_MS = 2 * 60_000;
/** How long one session can stay open. */
export const SESSION_LIFETIME_MS = 30 * 60_000;

export class TokenError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "TokenError";
  }
}

export interface EphemeralToken {
  token: string;
  expireTime: string;
  newSessionExpireTime: string;
}

export interface TokenOptions {
  now?: Date;
  fetchImpl?: typeof fetch;
}

export async function createEphemeralToken(apiKey: string, options: TokenOptions = {}): Promise<EphemeralToken> {
  const now = options.now ?? new Date();
  const fetchImpl = options.fetchImpl ?? fetch;
  const expireTime = new Date(now.getTime() + SESSION_LIFETIME_MS).toISOString();
  const newSessionExpireTime = new Date(now.getTime() + CONNECT_WINDOW_MS).toISOString();

  // The token has no locked session config. Thus the browser can change the VAD
  // settings for each session. For a production app, lock the model and the
  // config here with `bidiGenerateContentSetup`.
  const response = await fetchImpl(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify({ uses: 1, expireTime, newSessionExpireTime }),
  });

  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300);
    throw new TokenError(502, `Gemini API refused the token request (HTTP ${response.status}). ${detail}`);
  }

  const data = (await response.json()) as { name?: unknown };
  if (typeof data.name !== "string" || !data.name.startsWith("auth_tokens/")) {
    throw new TokenError(502, "Gemini API returned no token name.");
  }
  return { token: data.name, expireTime, newSessionExpireTime };
}

/** Compares two strings in constant time, so the passcode does not leak through timing. */
export function safeEqual(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  let difference = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i++) {
    difference |= (left[i] ?? 0) ^ (right[i] ?? 0);
  }
  return difference === 0;
}
