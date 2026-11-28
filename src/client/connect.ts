/** Opens a real Live API session with an ephemeral token from the server. */
import { GoogleGenAI } from "@google/genai";
import { PASSCODE_HEADER, type TokenResponse } from "../shared/constants";
import type { Connector } from "./live";

export function liveConnector(getPasscode: () => string): Connector {
  return async (config, callbacks) => {
    const response = await fetch("/api/token", { method: "POST", headers: { [PASSCODE_HEADER]: getPasscode() } });
    const body = (await response.json()) as Partial<TokenResponse> & { error?: string };
    if (!response.ok || !body.token || !body.model) {
      throw new Error(body.error ?? `The token request failed (HTTP ${response.status}).`);
    }
    // The token replaces the API key. Ephemeral tokens work with the v1alpha API only.
    const ai = new GoogleGenAI({ apiKey: body.token, httpOptions: { apiVersion: "v1alpha" } });
    return ai.live.connect({ model: body.model, config, callbacks });
  };
}
