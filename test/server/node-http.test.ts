import { Readable } from "node:stream";
import type { IncomingMessage } from "node:http";
import { describe, expect, it } from "vitest";
import { publicOrigin, toWebRequest } from "../../src/server/node-http";

function incoming(method: string, url: string, headers: Record<string, string>, body = ""): IncomingMessage {
  const stream = Readable.from(body ? [Buffer.from(body)] : []) as unknown as IncomingMessage;
  Object.assign(stream, { method, url, headers });
  return stream;
}

describe("publicOrigin", () => {
  it("uses https behind the Cloud Run front end", () => {
    expect(publicOrigin({ host: "demo-abc.a.run.app", "x-forwarded-proto": "https" })).toBe("https://demo-abc.a.run.app");
    expect(publicOrigin({ host: "demo-abc.a.run.app", "x-forwarded-proto": "https,http" })).toBe("https://demo-abc.a.run.app");
  });

  it("uses http without the header, as on localhost", () => {
    expect(publicOrigin({ host: "localhost:8787" })).toBe("http://localhost:8787");
    expect(publicOrigin({ host: "localhost:8787", "x-forwarded-proto": "gopher" })).toBe("http://localhost:8787");
  });
});

describe("toWebRequest", () => {
  it("keeps the method, the path, the headers, and the body", async () => {
    const request = toWebRequest(
      incoming("POST", "/api/token?x=1", {
        host: "demo-abc.a.run.app",
        "x-forwarded-proto": "https",
        origin: "https://demo-abc.a.run.app",
      }, "{}"),
    );
    expect(request.method).toBe("POST");
    expect(request.url).toBe("https://demo-abc.a.run.app/api/token?x=1");
    // This is the comparison that the token endpoint makes.
    expect(new URL(request.url).origin).toBe(request.headers.get("origin"));
    expect(await request.text()).toBe("{}");
  });

  it("sends no body for GET", () => {
    expect(toWebRequest(incoming("GET", "/", { host: "localhost:8787" })).body).toBeNull();
  });
});
