import { afterEach, describe, expect, it, vi } from "vitest";
import { app, type Env, type StaticFiles } from "../../src/server/app";

const ORIGIN = "https://demo.example";

function env(overrides: Partial<Env> = {}): Env {
  return {
    ASSETS: { fetch: async () => new Response("<html>page</html>") } satisfies StaticFiles,
    GEMINI_API_KEY: "secret-key",
    ...overrides,
  };
}

function tokenRequest(headers: Record<string, string> = { origin: ORIGIN }, method = "POST"): Request {
  return new Request(`${ORIGIN}/api/token`, { method, headers });
}

describe("app", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("returns a token and does not return the API key", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ name: "auth_tokens/abc" })));
    const response = await app.fetch(tokenRequest(), env());
    const text = await response.text();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(JSON.parse(text)).toMatchObject({ token: "auth_tokens/abc", model: "gemini-3.8-live" });
    expect(text).not.toContain("secret-key");
  });

  it("refuses requests from other sites", async () => {
    expect((await app.fetch(tokenRequest({ origin: "https://evil.example" }), env())).status).toBe(403);
    expect((await app.fetch(tokenRequest({}), env())).status).toBe(403);
  });

  it("accepts POST only", async () => {
    expect((await app.fetch(tokenRequest({ origin: ORIGIN }, "GET"), env())).status).toBe(405);
  });

  it("checks the passcode when one is set", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ name: "auth_tokens/abc" })));
    const withPasscode = env({ DEMO_PASSCODE: "indore" });
    expect((await app.fetch(tokenRequest(), withPasscode)).status).toBe(401);
    expect((await app.fetch(tokenRequest({ origin: ORIGIN, "x-demo-passcode": "wrong" }), withPasscode)).status).toBe(401);
    expect((await app.fetch(tokenRequest({ origin: ORIGIN, "x-demo-passcode": "indore" }), withPasscode)).status).toBe(200);
  });

  it("explains when the server has no key", async () => {
    const response = await app.fetch(tokenRequest(), env({ GEMINI_API_KEY: undefined }));
    expect(response.status).toBe(500);
    expect(((await response.json()) as { error: string }).error).toContain("GEMINI_API_KEY");
  });

  it("returns 502 when the Gemini API refuses the request", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("API key not valid", { status: 400 })));
    const response = await app.fetch(tokenRequest(), env());
    expect(response.status).toBe(502);
    expect(((await response.json()) as { error: string }).error).toContain("HTTP 400");
  });

  it("reports health without secrets", async () => {
    const response = await app.fetch(new Request(`${ORIGIN}/api/health`), env({ DEMO_PASSCODE: "indore" }));
    expect(await response.json()).toEqual({ ok: true, hasKey: true, passcodeRequired: true, model: "gemini-3.8-live" });
  });

  it("serves static files for other paths and 404 for unknown API paths", async () => {
    expect(await (await app.fetch(new Request(`${ORIGIN}/`), env())).text()).toContain("page");
    expect((await app.fetch(new Request(`${ORIGIN}/api/nope`), env())).status).toBe(404);
  });
});
