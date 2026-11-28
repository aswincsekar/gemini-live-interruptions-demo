/** The page: reads the settings, starts the session, and shows what happens. */
import { OUTPUT_SAMPLE_RATE, type HealthResponse } from "../shared/constants";
import { Microphone } from "./audio/mic";
import { PlaybackQueue, WebAudioSink } from "./audio/player";
import { DEFAULT_SETTINGS, type Settings } from "./config";
import { liveConnector } from "./connect";
import { LiveController, type Connector, type LogKind, type Status } from "./live";
import { MockSession } from "./mock/mock-session";
import { BookingDesk, type Job } from "./tools/booking";
import { getLoad } from "./tools/loads";
import { ToolRunner } from "./tools/runner";

const params = new URLSearchParams(location.search);
const MOCK = params.has("mock");
/** The longest queue that the meter can show, in seconds. */
const QUEUE_METER_SECONDS = 12;

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) {
    throw new Error(`Missing element #${id}`);
  }
  return node as T;
}

const ui = {
  mode: el<HTMLSpanElement>("mode"),
  status: el<HTMLSpanElement>("status"),
  connect: el<HTMLButtonElement>("connect"),
  mute: el<HTMLButtonElement>("mute"),
  apply: el<HTMLButtonElement>("apply"),
  banner: el<HTMLDivElement>("banner"),
  hint: el<HTMLDivElement>("hint"),
  micBar: el<HTMLDivElement>("mic-bar"),
  queueBar: el<HTMLDivElement>("queue-bar"),
  queueValue: el<HTMLSpanElement>("queue-value"),
  flash: el<HTMLDivElement>("flash"),
  jobs: el<HTMLDivElement>("jobs"),
  transcript: el<HTMLOListElement>("transcript"),
  log: el<HTMLOListElement>("log"),
  clear: el<HTMLButtonElement>("clear"),
  flush: el<HTMLInputElement>("flush"),
  hold: el<HTMLInputElement>("hold"),
  echo: el<HTMLInputElement>("echo"),
  startSensitivity: el<HTMLSelectElement>("start-sensitivity"),
  endSensitivity: el<HTMLSelectElement>("end-sensitivity"),
  prefix: el<HTMLInputElement>("prefix"),
  silence: el<HTMLInputElement>("silence"),
  interruptions: el<HTMLInputElement>("interruptions"),
  behavior: el<HTMLSelectElement>("behavior"),
  passcodeField: el<HTMLLabelElement>("passcode-field"),
  passcode: el<HTMLInputElement>("passcode"),
};

// ---------------------------------------------------------------- settings

function numberOrNull(input: HTMLInputElement): number | null {
  const value = input.value.trim();
  return value === "" || Number.isNaN(Number(value)) ? null : Number(value);
}

function readSettings(): Settings {
  return {
    ...DEFAULT_SETTINGS,
    flushOnInterrupt: ui.flush.checked,
    holdOnInterrupt: ui.hold.checked,
    echoCancellation: ui.echo.checked,
    startSensitivity: ui.startSensitivity.value === "LOW" ? "LOW" : "HIGH",
    endSensitivity: ui.endSensitivity.value === "LOW" ? "LOW" : "HIGH",
    prefixPaddingMs: numberOrNull(ui.prefix),
    silenceDurationMs: numberOrNull(ui.silence),
    allowInterruptions: ui.interruptions.checked,
    bookBehavior: ui.behavior.value === "BLOCKING" ? "BLOCKING" : "NON_BLOCKING",
  };
}

// ---------------------------------------------------------------- event log

const startedAt = performance.now();

function log(kind: LogKind, text: string): void {
  const item = document.createElement("li");
  item.className = `log-${kind}`;
  const time = document.createElement("time");
  time.textContent = `${((performance.now() - startedAt) / 1000).toFixed(2)}s`;
  const body = document.createElement("span");
  body.textContent = text;
  item.append(time, body);
  ui.log.append(item);
  ui.log.scrollTop = ui.log.scrollHeight;
}

// ---------------------------------------------------------------- transcript

let lastLine: { role: "user" | "agent"; node: HTMLLIElement } | null = null;

function transcript(role: "user" | "agent", text: string): void {
  if (!lastLine || lastLine.role !== role) {
    const node = document.createElement("li");
    node.className = `line-${role}`;
    ui.transcript.append(node);
    lastLine = { role, node };
  }
  lastLine.node.textContent += text;
  ui.transcript.scrollTop = ui.transcript.scrollHeight;
}

let flashTimer: ReturnType<typeof setTimeout> | undefined;
let interruptedUntil = 0;

function showInterrupted(seconds: number, flushed: boolean): void {
  const agentLines = ui.transcript.querySelectorAll(".line-agent");
  agentLines[agentLines.length - 1]?.classList.add("line-cut");
  lastLine = null;
  ui.flash.hidden = false;
  ui.flash.className = `flash ${flushed ? "flash-good" : "flash-bad"}`;
  ui.flash.textContent = flushed
    ? `Interrupted. The client dropped ${seconds.toFixed(1)} s of audio that the user did not hear.`
    : `Interrupted, but no flush: ${seconds.toFixed(1)} s of old audio continues to play.`;
  interruptedUntil = performance.now() + 1500;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => (ui.flash.hidden = true), 6000);
}

// ---------------------------------------------------------------- bookings

const desk = new BookingDesk({ prepareMs: 7000, holdTimeoutMs: 12_000, onChange: (job) => logJob(job) });

const JOB_LABEL: Record<Job["state"], string> = {
  preparing: "Booking in progress",
  on_hold: "On hold",
  booked: "Booked",
  cancelled: "Not booked",
};

function logJob(job: Job): void {
  const detail = job.state === "booked" ? ` ${job.confirmation}` : job.reason ? `: ${job.reason}` : "";
  log(job.state === "booked" ? "tool" : "cancel", `booking ${job.loadId} -> ${job.state}${detail}`);
  renderJobs();
}

function renderJobs(): void {
  ui.jobs.replaceChildren(
    ...desk.list().map((job) => {
      const load = getLoad(job.loadId);
      const card = document.createElement("div");
      card.className = `job job-${job.state}`;
      card.dataset.load = job.loadId;

      const head = document.createElement("div");
      head.className = "job-head";
      const title = document.createElement("span");
      title.textContent = `${JOB_LABEL[job.state]}: ${load?.origin} to ${load?.destination} (${job.loadId})`;
      head.append(title);
      if (job.state === "preparing" || job.state === "on_hold") {
        const cancel = document.createElement("button");
        cancel.className = "btn btn-small";
        cancel.textContent = "Cancel";
        cancel.addEventListener("click", () => desk.cancelLoad(job.loadId, "The operator pressed Cancel."));
        head.append(cancel);
      }
      card.append(head);

      const bar = document.createElement("div");
      bar.className = "bar";
      const fill = document.createElement("div");
      fill.className = "fill job-fill";
      fill.style.width = `${Math.round(desk.progress(job) * 100)}%`;
      bar.append(fill);
      card.append(bar);

      const reason = job.state === "booked" ? `Confirmation ${job.confirmation}` : job.reason;
      if (reason) {
        const line = document.createElement("div");
        line.className = "job-reason";
        line.textContent = reason;
        card.append(line);
      }
      return card;
    }),
  );
}

// ---------------------------------------------------------------- session

const microphone = new Microphone();
let player: PlaybackQueue | null = null;
let controller: LiveController | null = null;
let mockSession: MockSession | null = null;
let status: Status = "idle";
let micLevel = 0;
let passcodeRequired = false;

const mockConnector: Connector = async (config, callbacks) => {
  mockSession = new MockSession(config, callbacks, { sendsToolCancellation: params.has("cancel") });
  return mockSession;
};

function ensureController(): LiveController {
  if (controller) {
    return controller;
  }
  const context = new AudioContext({ sampleRate: OUTPUT_SAMPLE_RATE });
  player = new PlaybackQueue(new WebAudioSink(context), OUTPUT_SAMPLE_RATE);
  const tools = new ToolRunner({
    desk,
    send: (responses) => controller?.sendToolResponse(responses),
    log,
    holdOnInterrupt: () => ui.hold.checked,
  });
  controller = new LiveController({
    connector: MOCK ? mockConnector : liveConnector(() => ui.passcode.value),
    player,
    tools,
    events: {
      log,
      transcript,
      interrupted: showInterrupted,
      status: (next) => {
        status = next;
        renderStatus();
      },
    },
    settings: readSettings,
  });
  // Browsers start an audio context only after a click.
  void context.resume();
  return controller;
}

function askForPasscode(text: string): void {
  log("warn", text);
  ui.passcode.focus();
  ui.passcode.select();
}

async function start(): Promise<void> {
  if (passcodeRequired && !MOCK && ui.passcode.value.trim() === "") {
    askForPasscode("Enter the passcode at the top of Settings, then press Start.");
    return;
  }
  ui.connect.disabled = true;
  try {
    const live = ensureController();
    await live.connect();
    if (!live.connected) {
      if (passcodeRequired) ui.passcode.focus();
      return;
    }
    await microphone.start({ echoCancellation: ui.echo.checked }, (pcm, level) => {
      micLevel = level;
      live.sendAudio(pcm);
    });
    ui.apply.disabled = true;
  } catch (error) {
    log("error", `start failed: ${error instanceof Error ? error.message : String(error)}`);
    controller?.disconnect();
  } finally {
    ui.connect.disabled = false;
    renderStatus();
  }
}

async function stop(): Promise<void> {
  await microphone.stop();
  micLevel = 0;
  controller?.disconnect();
  renderStatus();
}

function renderStatus(): void {
  const live = status === "live";
  ui.connect.textContent = status === "idle" ? "Start" : "Stop";
  ui.connect.classList.toggle("is-live", status !== "idle");
  ui.mute.disabled = !live;
  let label = "Not connected";
  let style = "idle";
  if (status === "connecting" || status === "reconnecting") {
    label = status === "connecting" ? "Connecting" : "Reconnecting";
    style = status;
  } else if (live && performance.now() < interruptedUntil) {
    label = "Interrupted";
    style = "interrupted";
  } else if (live && player?.isPlaying()) {
    label = "Agent speaks";
    style = "speaking";
  } else if (live) {
    label = "Listening";
    style = "listening";
  }
  ui.status.textContent = label;
  ui.status.className = `pill status-${style}`;
}

// ---------------------------------------------------------------- the three acts

const ACTS: Record<string, { title: string; steps: string[] }> = {
  "1": {
    title: "Barge-in: interrupt in the middle of a sentence",
    steps: [
      "Say: “Read me all the loads from Indore, with all the details.”",
      "While the agent speaks, say: “Stop. Only the best rate.”",
      "Turn off “Flush playback” in Settings and do it again. The agent talks over you.",
    ],
  },
  "2": {
    title: "False triggers: noise must not stop the agent",
    steps: [
      "Ask for the loads again. While the agent speaks, cough, say “hmm”, or type on the keyboard.",
      "Set Start sensitivity to Low and Prefix padding to 300 ms. Apply, and do it again.",
      "With speakers, turn off Echo cancellation: the agent interrupts itself.",
    ],
  },
  "3": {
    title: "Tool call: interrupt while a booking is in progress",
    steps: [
      "Say: “Book the Mumbai load.” The booking takes 7 seconds.",
      "Before it is complete, say: “Wait, cancel that.”",
      "Look at the events: toolCallCancellation, cancel_booking, or the hold. Then try Blocking.",
    ],
  },
};

function selectAct(id: string): void {
  const act = ACTS[id];
  if (!act) {
    return;
  }
  document.querySelectorAll<HTMLButtonElement>(".act").forEach((button) => {
    button.setAttribute("aria-selected", String(button.dataset.act === id));
  });
  const title = document.createElement("strong");
  title.textContent = act.title;
  const list = document.createElement("ol");
  list.append(
    ...act.steps.map((step) => {
      const item = document.createElement("li");
      item.textContent = step;
      return item;
    }),
  );
  ui.hint.replaceChildren(title, list);
}

// ---------------------------------------------------------------- wiring

ui.connect.addEventListener("click", () => void (status === "idle" ? start() : stop()));
ui.passcode.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && status === "idle") void start();
});
ui.mute.addEventListener("click", () => {
  microphone.muted = !microphone.muted;
  ui.mute.textContent = microphone.muted ? "Unmute mic" : "Mute mic";
});
ui.clear.addEventListener("click", () => ui.log.replaceChildren());
ui.apply.addEventListener("click", () => void stop().then(start));
for (const input of [ui.echo, ui.startSensitivity, ui.endSensitivity, ui.prefix, ui.silence, ui.interruptions, ui.behavior]) {
  input.addEventListener("change", () => (ui.apply.disabled = status === "idle"));
}
document.querySelectorAll<HTMLButtonElement>(".act").forEach((button) => {
  button.addEventListener("click", () => selectAct(button.dataset.act ?? "1"));
});

function frame(): void {
  const queue = player?.bufferedSeconds() ?? 0;
  ui.queueBar.style.width = `${Math.min(100, (queue / QUEUE_METER_SECONDS) * 100)}%`;
  ui.queueValue.textContent = `${queue.toFixed(1)} s`;
  ui.micBar.style.width = `${Math.min(100, micLevel * 500)}%`;
  for (const job of desk.list()) {
    if (job.state === "preparing") {
      const fill = ui.jobs.querySelector<HTMLDivElement>(`[data-load="${job.loadId}"] .job-fill`);
      if (fill) {
        fill.style.width = `${Math.round(desk.progress(job) * 100)}%`;
      }
    }
  }
  renderStatus();
  requestAnimationFrame(frame);
}

async function checkServer(): Promise<void> {
  if (MOCK) {
    ui.mode.textContent = "MOCK";
    ui.mode.classList.add("pill-yellow");
    ui.banner.hidden = false;
    ui.banner.textContent = "Offline mock: no network and no API key. The voice is a synthetic tone. Remove ?mock from the address for the real agent.";
    return;
  }
  try {
    const health = (await (await fetch("/api/health")).json()) as HealthResponse;
    ui.mode.textContent = health.model;
    passcodeRequired = health.passcodeRequired;
    ui.passcodeField.hidden = !passcodeRequired;
    if (passcodeRequired) ui.passcode.focus();
    if (!health.hasKey) {
      ui.banner.hidden = false;
      ui.banner.textContent = "The server has no GEMINI_API_KEY. Add the key, or open this page with ?mock=1 for the offline mock.";
    }
  } catch {
    ui.banner.hidden = false;
    ui.banner.textContent = "The server did not answer. Open this page with ?mock=1 for the offline mock.";
  }
}

selectAct("1");
renderStatus();
requestAnimationFrame(frame);
void checkServer();

// Hooks for rehearsal and for automated checks in mock mode.
if (MOCK) {
  Object.assign(window, {
    demo: {
      desk,
      userStartsSpeaking: () => mockSession?.userStartsSpeaking(),
      userStopsSpeaking: () => mockSession?.userStopsSpeaking(),
      queueSeconds: () => player?.bufferedSeconds() ?? 0,
    },
  });
}
