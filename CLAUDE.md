# Gemini Live interruptions demo

A browser voice agent on the Gemini Live API that handles interruptions. It is the live demo for a 30-minute talk at DevFest Indore 2026 (28 Nov 2026). It runs on Google Cloud Run (a Node server in a container). Read README.md for the user-facing description.

## Commands

```bash
npm install
npm run dev        # builds, then runs the server on http://localhost:8787 with .env
npm run build      # esbuild: src/client/main.ts -> public/app.js, src/server/main.ts -> dist/server.js
npm run check      # tsc (client + server configs) and vitest. Run this before each commit.
```

Deploy: `gcloud run deploy --source .` with the `Dockerfile`. See README.md. Pass `--configuration devfest` to each gcloud command. The default gcloud configuration is a different account and project.

Offline mock, no key and no network: `http://localhost:8787/?mock=1`. Add `&cancel=1` to make the mock send `toolCallCancellation`.

## Layout

- `src/server/` - the server. `app.ts` is the handler (web Request/Response): `POST /api/token` returns an ephemeral token, `GET /api/health`, all other paths are static files from `public/` (`static.ts`). `main.ts` runs it with `node:http`. `node-http.ts` takes the origin from `x-forwarded-proto`, because Cloud Run ends TLS in front of the container.
- `src/client/live.ts` - the session controller. `handleMessage` is the interruption logic.
- `src/client/audio/player.ts` - the playback queue. `flush()` is the barge-in fix.
- `src/client/tools/booking.ts` - the slow `book_load` tool: prepare, hold, cancel, no duplicates.
- `src/client/tools/runner.ts` - runs tool calls and sends function responses.
- `src/client/config.ts` - system instruction, tool declarations, `Settings`, `buildConfig`.
- `src/client/mock/mock-session.ts` - the offline stand-in for the Live API.
- `src/client/main.ts` - DOM wiring only. `public/index.html` and `public/styles.css` are the page.
- `public/app.js` and `dist/` are build outputs and are not in git.

## Rules

- The Gemini API key (`GEMINI_API_KEY`) is in Secret Manager for Cloud Run. It must never reach the browser, the logs, git, or the container image. Local runs read it from `.env`, which is in `.gitignore`, `.dockerignore`, and `.gcloudignore`.
- Keep logic out of `main.ts`. Logic goes in classes that take their dependencies as arguments (`AudioSink`, `Clock`, `Connector`), so vitest can run them in Node with fakes.
- Each behavior change needs a unit test. `npm run check` must pass.
- The demo is for a stage. Text on the page must be readable on a projector, and each server event must show in the event log.
- The model name is in `src/shared/constants.ts` only.
- All loads, rates, and brokers are fictional. Keep it that way.

## Live API facts (checked against @google/genai 3.6.1 types and Google docs on 25 Nov 2026)

- Model: `gemini-3.8-live`. Input audio: 16-bit PCM, 16 kHz, mime `audio/pcm;rate=16000`. Output: 16-bit PCM, 24 kHz, sent faster than real time.
- Ephemeral tokens: `POST https://generativelanguage.googleapis.com/v1alpha/auth_tokens` with `x-goog-api-key`. The browser uses `new GoogleGenAI({ apiKey: token.name, httpOptions: { apiVersion: "v1alpha" } })`. The SDK then connects to `BidiGenerateContentConstrained`.
- Do not send `thinkingConfig`, `enableAffectiveDialog`, or `proactivity: { proactiveAudio: false }`. `gemini-3.8-live` rejects them.
- `serverContent.interrupted` means the server stopped the model. The client must stop playback and clear its queue. Observed on 28 Nov 2026: `interrupted` can come after `generationComplete`, because the server sends audio faster than real time and the client is still playing it. The flush matters most in that case.
- The docs say `turnComplete` comes with `interactionStatus` (`IN_PROGRESS` or `IDLE`). Observed on 28 Nov 2026: `gemini-3.8-live` sent `turnComplete` without it. Do not depend on it.
- Function calls are `NON_BLOCKING` by default on this model. `behavior: BLOCKING` is set per declaration. `FunctionResponse.scheduling` defaults to `WHEN_IDLE`.
- The API reference describes `toolCallCancellation` for interrupted calls. Field reports say `gemini-3.8-live` does not send it: https://github.com/google-gemini/gemini-live-api-examples/issues/59 . The client must not depend on it. See the three guards in README.md.
- A connection lasts about 10 minutes. The client keeps the `sessionResumptionUpdate.newHandle` and reconnects with it after `goAway` or a drop. Each reconnect gets a new token.
