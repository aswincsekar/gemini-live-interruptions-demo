import { describe, expect, it, vi } from "vitest";
import { createEphemeralToken, safeEqual, TokenError } from "../../src/server/token";

const NOW = new Date("2026-11-28T10:00:00.000Z");

describe("createEphemeralToken", () => {
  it("asks the v1alpha API for a token that works one time", async () => {
    const fetchImpl = vi.fn(async () => Response.json({ name: "auth_tokens/abc" }));
    const token = await createEphemeralToken("secret-key", { now: NOW, fetchImpl: fetchImpl as unknown as typeof fetch });

    expect(token).toEqual({
      token: "auth_tokens/abc",
      expireTime: "2026-11-28T10:30:00.000Z",
      newSessionExpireTime: "2026-11-28T10:02:00.000Z",
    });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://generativelanguage.googleapis.com/v1alpha/auth_tokens");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["x-goog-api-key"]).toBe("secret-key");
    expect(JSON.parse(init.body as string)).toEqual({
      uses: 1,
      expireTime: "2026-11-28T10:30:00.000Z",
      newSessionExpireTime: "2026-11-28T10:02:00.000Z",
    });
  });

  it("fails when the API refuses the key", async () => {
    const fetchImpl = (async () => new Response("API key not valid", { status: 400 })) as unknown as typeof fetch;
    await expect(createEphemeralToken("bad", { fetchImpl })).rejects.toThrow(TokenError);
  });

  it("fails when the API returns no token", async () => {
    const fetchImpl = (async () => Response.json({})) as unknown as typeof fetch;
    await expect(createEphemeralToken("key", { fetchImpl })).rejects.toThrow("no token name");
  });
});

describe("safeEqual", () => {
  it("compares strings", () => {
    expect(safeEqual("devfest", "devfest")).toBe(true);
    expect(safeEqual("devfest", "devfesT")).toBe(false);
    expect(safeEqual("devfest", "devfest1")).toBe(false);
    expect(safeEqual("", "")).toBe(true);
  });
});
