import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createStaticFiles, resolveStaticPath } from "../../src/server/static";

let root: string;
let outside: string;

beforeAll(async () => {
  const base = await mkdtemp(join(tmpdir(), "static-test-"));
  root = join(base, "public");
  outside = base;
  await mkdir(join(root, "sub"), { recursive: true });
  await writeFile(join(root, "index.html"), "<html>page</html>");
  await writeFile(join(root, "mic-worklet.js"), "registerProcessor('x', class {});");
  await writeFile(join(root, "styles.css"), "body {}");
  await writeFile(join(outside, "secret.txt"), "GEMINI_API_KEY=nope");
});

afterAll(async () => {
  await rm(outside, { recursive: true, force: true });
});

const get = (path: string, method = "GET") =>
  createStaticFiles(root).fetch(new Request(`http://localhost${path}`, { method }));

describe("static files", () => {
  it("serves index.html for /", async () => {
    const response = await get("/");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await response.text()).toBe("<html>page</html>");
  });

  it("serves the microphone worklet as JavaScript", async () => {
    const response = await get("/mic-worklet.js");
    expect(response.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("returns 404 for missing files and folders", async () => {
    expect((await get("/nope.js")).status).toBe(404);
    expect((await get("/sub")).status).toBe(404);
  });

  it("never serves files outside the root", async () => {
    expect((await get("/../secret.txt")).status).toBe(404);
    expect((await get("/%2e%2e/secret.txt")).status).toBe(404);
    expect((await get("/..%2fsecret.txt")).status).toBe(404);
    expect(resolveStaticPath(root, "/../secret.txt")).toBeNull();
    expect(resolveStaticPath(root, "/%2e%2e%2fsecret.txt")).toBeNull();
    expect(resolveStaticPath(root, "/%00")).toBeNull();
    expect(resolveStaticPath(root, "/%E0%A4%A")).toBeNull();
  });

  it("answers HEAD with no body and refuses POST", async () => {
    const head = await get("/styles.css", "HEAD");
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
    expect((await get("/styles.css", "POST")).status).toBe(405);
  });
});
