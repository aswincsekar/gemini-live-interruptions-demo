/** Values that the server and the browser client share. */

/** The default Live API model for low-latency voice agents. */
export const MODEL = "gemini-3.8-live";

/** The Live API reads 16-bit PCM at 16 kHz. */
export const INPUT_SAMPLE_RATE = 16_000;

/** The Live API writes 16-bit PCM at 24 kHz. */
export const OUTPUT_SAMPLE_RATE = 24_000;

/** The header that carries the optional demo passcode. */
export const PASSCODE_HEADER = "x-demo-passcode";

/** The JSON body that POST /api/token returns. */
export interface TokenResponse {
  /** The ephemeral token name. The browser uses it as the API key. */
  token: string;
  model: string;
  /** ISO time. After this time, the server rejects messages in the session. */
  expireTime: string;
  /** ISO time. After this time, the token cannot start a new session. */
  newSessionExpireTime: string;
}

/** The JSON body that GET /api/health returns. */
export interface HealthResponse {
  ok: boolean;
  hasKey: boolean;
  passcodeRequired: boolean;
  model: string;
}
