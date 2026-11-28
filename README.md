# Gemini Live interruptions demo

A voice agent on the Gemini Live API that handles interruptions correctly. It is the live demo for the talk **"Building Gemini voice agents that handle interruptions"** at DevFest Indore 2026.

The agent is a truck dispatcher with mock data. You speak to it in the browser. The page shows each server event and each client reaction, so the audience can see what happens when you interrupt.

It runs on Google Cloud Run. A small Node server serves the page and gives the browser a short-life token. Your Gemini API key stays on the server.

**Live demo:** <https://gemini-live-demo-799790389248.asia-south1.run.app>. Real sessions need the speaker's passcode. Open it with [`?mock=1`](https://gemini-live-demo-799790389248.asia-south1.run.app/?mock=1) to try the offline mock, or run it on your computer with your own key (below).

## The three acts

| Act | What you do | What the audience sees |
| --- | --- | --- |
| 1. Barge-in | Ask for all the loads. Interrupt in the middle of the reply. | The server sends `interrupted`. The client drops the audio that it holds. Turn off "Flush playback" and the agent talks over you. |
| 2. False triggers | Cough, say "hmm", or type while the agent speaks. | How start sensitivity, prefix padding, and echo cancellation change the result. |
| 3. Tool call | Ask for a booking. Interrupt before it is complete. | The slow `book_load` tool stops before the booking is made. |

## Run it on your computer

You need Node.js 22 or later and a Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey).

```bash
npm install
cp .env.example .env   # then put your key in .env
npm run dev
```

Open <http://localhost:8787> in Chrome, press **Start**, and allow the microphone. Use a headset: with speakers, the microphone can hear the agent.

### Offline mock

Open <http://localhost:8787/?mock=1>. The mock needs no network and no API key. It sends the same message types as the Live API (audio faster than real time, `interrupted`, `turnComplete`, `toolCall`), but the voice is a synthetic tone. Use it to rehearse, and as a backup if the venue network fails.

Add `&cancel=1` to make the mock send `toolCallCancellation` when you interrupt a blocking tool call.

## Deploy to Google Cloud Run

You need the [gcloud CLI](https://cloud.google.com/sdk/docs/install) and a Google Cloud project with billing. The `Dockerfile` builds the page and the server. The key goes into Secret Manager, not into the image.

```bash
PROJECT=your-project-id
REGION=asia-south1

gcloud services enable run.googleapis.com cloudbuild.googleapis.com \
  artifactregistry.googleapis.com secretmanager.googleapis.com --project "$PROJECT"

# Read the key from .env, so it is not in your shell history.
grep '^GEMINI_API_KEY=' .env | cut -d= -f2- | tr -d '\n' | \
  gcloud secrets create gemini-api-key --data-file=- --project "$PROJECT"
printf '%s' 'choose-a-passcode' | \
  gcloud secrets create demo-passcode --data-file=- --project "$PROJECT"   # optional, see "Security"

# Let the Cloud Run service account read the two secrets.
SA="$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')-compute@developer.gserviceaccount.com"
for s in gemini-api-key demo-passcode; do
  gcloud secrets add-iam-policy-binding "$s" --member "serviceAccount:$SA" \
    --role roles/secretmanager.secretAccessor --project "$PROJECT"
done

gcloud run deploy gemini-live-demo --source . --region "$REGION" --project "$PROJECT" \
  --allow-unauthenticated --max-instances 2 \
  --set-secrets GEMINI_API_KEY=gemini-api-key:latest,DEMO_PASSCODE=demo-passcode:latest
```

The last command prints the URL of the service. `.gcloudignore` keeps `.env` out of the upload.

## How it works

```
Browser                               Cloud Run (Node)               Gemini API
  |  POST /api/token  ------------------->  |                            |
  |                                         |  POST /v1alpha/auth_tokens |
  |                                         |  (x-goog-api-key) ------->  |
  |  <-------------  { token }              |  <---- auth_tokens/...      |
  |                                                                       |
  |  WebSocket, with the token  ---------------------------------------> |
  |  microphone: 16-bit PCM, 16 kHz, 30 ms chunks  --------------------> |
  |  <------------------  agent audio: 16-bit PCM, 24 kHz, faster than real time
```

The important code is small:

| File | What it does |
| --- | --- |
| `src/server/token.ts` | Makes the ephemeral token. One use, two minutes to connect, 30 minutes of session. |
| `src/client/live.ts` | The session. `handleMessage` reacts to `interrupted`, tool calls, `goAway`, and resumption updates. |
| `src/client/audio/player.ts` | The playback queue. `flush()` is the fix for barge-in. |
| `src/client/tools/booking.ts` | A slow tool that is safe to interrupt: hold, cancel, and no duplicate bookings. |
| `src/client/config.ts` | System instruction, tool declarations, and the VAD settings. |
| `src/client/mock/mock-session.ts` | The offline mock. |

### Barge-in: the server stops the model, the client must stop the speaker

The Live API sends audio faster than real time. The client keeps the audio in a queue and plays it. When the user interrupts, the server stops the model and sends `interrupted`, but the queue still holds audio that the user did not hear. The client must drop it:

```ts
if (message.serverContent?.interrupted) {
  const dropped = player.flush(); // stop the sound and clear the queue
}
```

The yellow bar on the page shows this queue. After an interruption, the page tells you how many seconds it dropped.

### Tool calls: do not depend on one signal

`book_load` takes seven seconds and has a side effect. The Live API reference describes a `toolCallCancellation` message for calls that the user interrupts. At the time of this demo, developers report that `gemini-3.8-live` does not always send it ([issue](https://github.com/google-gemini/gemini-live-api-examples/issues/59)). Thus the client has three guards, and the event log shows which one stopped the booking:

1. **`toolCallCancellation`**: if the server sends it, the client stops the booking and sends no response for that call.
2. **Hold on interruption**: if `interrupted` arrives while a booking is in progress, the booking stops its clock. It continues only if the model calls `book_load` again. With no decision, it is cancelled.
3. **`cancel_booking`**: a tool that lets the model stop or reverse a booking when the driver says "stop".

A second `book_load` call for the same load joins the booking that is in progress. The driver never gets two bookings.

With "`book_load` runs as: Blocking", the model waits for the tool. With "Non-blocking" (the default of `gemini-3.8-live`), the model can talk while the tool runs.

## Settings on the page

| Setting | API field | Note |
| --- | --- | --- |
| Flush playback on `interrupted` | client only | Off shows the bug. |
| Hold a booking when the user interrupts | client only | Guard 2 above. |
| Echo cancellation | `getUserMedia` | Off, with speakers, lets the agent hear itself. |
| Start sensitivity | `startOfSpeechSensitivity` | Low ignores more noise. |
| End sensitivity | `endOfSpeechSensitivity` | Low lets the user pause. |
| Prefix, ms | `prefixPaddingMs` | A higher value ignores short sounds. |
| Silence, ms | `silenceDurationMs` | A higher value gives fewer cut-offs, but a slower reply. |
| Allow interruptions | `activityHandling` | Off sets `NO_INTERRUPTION`. |
| `book_load` runs as | `behavior` | `NON_BLOCKING` or `BLOCKING`. |

Settings with the label "new session" apply after **Apply and reconnect**.

## Security

- The API key is in Secret Manager (`.env` locally). The browser never gets it.
- The token works for one session, must be used in two minutes, and stops after 30 minutes.
- `/api/token` accepts requests from the page itself only (it checks the `Origin` header).
- Each visitor who starts a session uses your API quota. For a public URL, set `DEMO_PASSCODE`. The page then asks for the passcode. `--max-instances` limits the cost of the server.
- The token does not lock the session config, so the page can change the VAD settings. For a production app, lock the model and the config when you create the token.

## Tests

```bash
npm run check   # type check and unit tests
```

The unit tests cover the playback queue, the booking guards, the tool runner, the session controller, the mock, and the server (token endpoint, static files, the origin behind the Cloud Run proxy).

## Before the talk

- Rehearse the three acts with your API key and a headset. Model behavior can change.
- Look at the event log in act 3. See which guard stops the booking with the current model.
- Keep the `?mock=1` page open in a second tab as a backup.

## License

MIT. All loads, rates, and broker names are fictional.
