/**
 * The Node entry point. Cloud Run sets PORT. Locally, the default is 8787.
 *
 * esbuild bundles this file to dist/server.js. The page is in ../public from there.
 */
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { app, type Env } from "./app";
import { sendWebResponse, toWebRequest } from "./node-http";
import { createStaticFiles } from "./static";

const env: Env = {
  ASSETS: createStaticFiles(fileURLToPath(new URL("../public", import.meta.url))),
  GEMINI_API_KEY: process.env.GEMINI_API_KEY || undefined,
  DEMO_PASSCODE: process.env.DEMO_PASSCODE || undefined,
};

const port = Number(process.env.PORT) || 8787;

const server = createServer((req, res) => {
  app
    .fetch(toWebRequest(req), env)
    .then((response) => sendWebResponse(response, res))
    .catch(() => {
      // Do not log the error object: it can hold request headers.
      console.error(`Request failed: ${req.method} ${req.url}`);
      if (!res.headersSent) res.statusCode = 500;
      res.end();
    });
});

server.listen(port, () => {
  console.log(`Listening on http://localhost:${port} (key: ${env.GEMINI_API_KEY ? "set" : "missing"})`);
});

// Cloud Run sends SIGTERM before it stops an instance.
process.on("SIGTERM", () => server.close(() => process.exit(0)));
