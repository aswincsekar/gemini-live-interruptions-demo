import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FunctionResponse, LiveCallbacks, LiveConnectConfig, LiveServerMessage } from "@google/genai";
import { floatToPcm16, pcm16ToBase64 } from "../../src/client/audio/pcm";
import { PlaybackQueue, type AudioSink } from "../../src/client/audio/player";
import { DEFAULT_SETTINGS, type Settings } from "../../src/client/config";
import { LiveController, type SessionLike } from "../../src/client/live";
import { BookingDesk } from "../../src/client/tools/booking";
import { ToolRunner } from "../../src/client/tools/runner";

class FakeSink implements AudioSink {
  time = 0;
  stopped = 0;
  now() {
    return this.time;
  }
  play() {
    return { stop: () => this.stopped++ };
  }
}

class FakeSession implements SessionLike {
  audio: string[] = [];
  responses: FunctionResponse[] = [];
  closed = false;
  sendRealtimeInput(params: { audio?: { data: string; mimeType: string } }) {
    if (params.audio) this.audio.push(params.audio.mimeType);
  }
  sendToolResponse(params: { functionResponses: FunctionResponse[] }) {
    this.responses.push(...params.functionResponses);
  }
  close() {
    this.closed = true;
  }
}

const message = (value: object) => value as LiveServerMessage;
const audioSecond = () => ({
  serverContent: { modelTurn: { parts: [{ inlineData: { data: pcm16ToBase64(floatToPcm16(new Float32Array(24000))), mimeType: "audio/pcm;rate=24000" } }] } },
});

describe("LiveController", () => {
  let sink: FakeSink;
  let player: PlaybackQueue;
  let settings: Settings;
  let sessions: FakeSession[];
  let configs: LiveConnectConfig[];
  let callbacks: LiveCallbacks[];
  let logs: string[];
  let interruptions: [number, boolean][];
  let statuses: string[];
  let desk: BookingDesk;
  let controller: LiveController;

  beforeEach(() => {
    sink = new FakeSink();
    player = new PlaybackQueue(sink, 24000, 0);
    settings = { ...DEFAULT_SETTINGS };
    sessions = [];
    configs = [];
    callbacks = [];
    logs = [];
    interruptions = [];
    statuses = [];
    desk = new BookingDesk({ prepareMs: 6000, holdTimeoutMs: 10_000 });
    const tools = new ToolRunner({
      desk,
      send: (responses) => controller.sendToolResponse(responses),
      log: () => {},
      holdOnInterrupt: () => settings.holdOnInterrupt,
      lookupDelayMs: 0,
      wait: () => Promise.resolve(),
    });
    controller = new LiveController({
      connector: async (config, cb) => {
        configs.push(config);
        callbacks.push(cb);
        const session = new FakeSession();
        sessions.push(session);
        return session;
      },
      player,
      tools,
      events: {
        log: (kind, text) => logs.push(`${kind}: ${text}`),
        transcript: () => {},
        interrupted: (seconds, flushed) => interruptions.push([seconds, flushed]),
        status: (status) => statuses.push(status),
      },
      settings: () => settings,
    });
  });

  it("connects and sends microphone audio as 16 kHz PCM", async () => {
    await controller.connect();
    controller.sendAudio(new Int16Array(480));
    expect(statuses).toEqual(["connecting", "live"]);
    expect(sessions[0]?.audio).toEqual(["audio/pcm;rate=16000"]);
  });

  it("puts model audio in the playback queue", async () => {
    await controller.connect();
    callbacks[0]?.onmessage(message(audioSecond()));
    callbacks[0]?.onmessage(message(audioSecond()));
    expect(player.bufferedSeconds()).toBe(2);
  });

  it("flushes the queue when the server sends interrupted", async () => {
    await controller.connect();
    for (let i = 0; i < 4; i++) callbacks[0]?.onmessage(message(audioSecond()));
    sink.time = 1;
    callbacks[0]?.onmessage(message({ serverContent: { interrupted: true } }));
    expect(player.bufferedSeconds()).toBe(0);
    expect(interruptions).toEqual([[3, true]]);
    expect(sink.stopped).toBe(3);
  });

  it("keeps the old audio when the flush setting is off (the bug)", async () => {
    settings.flushOnInterrupt = false;
    await controller.connect();
    for (let i = 0; i < 4; i++) callbacks[0]?.onmessage(message(audioSecond()));
    sink.time = 1;
    callbacks[0]?.onmessage(message({ serverContent: { interrupted: true } }));
    expect(player.bufferedSeconds()).toBe(3);
    expect(interruptions).toEqual([[3, false]]);
    expect(sink.stopped).toBe(0);
  });

  it("plays the new reply after an interruption", async () => {
    await controller.connect();
    callbacks[0]?.onmessage(message(audioSecond()));
    callbacks[0]?.onmessage(message({ serverContent: { interrupted: true } }));
    callbacks[0]?.onmessage(message(audioSecond()));
    expect(player.bufferedSeconds()).toBe(1);
  });

  it("runs a tool call and sends the response", async () => {
    await controller.connect();
    callbacks[0]?.onmessage(message({ toolCall: { functionCalls: [{ id: "c1", name: "find_loads", args: { origin: "Indore" } }] } }));
    await vi.waitFor(() => expect(sessions[0]?.responses).toHaveLength(1));
    expect(sessions[0]?.responses[0]?.id).toBe("c1");
  });

  it("stops a booking when the server cancels the tool call", async () => {
    await controller.connect();
    callbacks[0]?.onmessage(message({ toolCall: { functionCalls: [{ id: "c1", name: "book_load", args: { load_id: "IDR-MUM-101" } }] } }));
    callbacks[0]?.onmessage(message({ toolCallCancellation: { ids: ["c1"] } }));
    expect(desk.list()[0]?.state).toBe("cancelled");
    expect(sessions[0]?.responses).toHaveLength(0);
  });

  it("puts a booking on hold when the user interrupts", async () => {
    await controller.connect();
    callbacks[0]?.onmessage(message({ toolCall: { functionCalls: [{ id: "c1", name: "book_load", args: { load_id: "IDR-MUM-101" } }] } }));
    callbacks[0]?.onmessage(message({ serverContent: { interrupted: true } }));
    expect(desk.list()[0]?.state).toBe("on_hold");
  });

  it("opens a new connection with the resumption handle after goAway", async () => {
    await controller.connect();
    callbacks[0]?.onmessage(message({ sessionResumptionUpdate: { resumable: true, newHandle: "h1" } }));
    callbacks[0]?.onmessage(message({ goAway: { timeLeft: "5s" } }));
    await vi.waitFor(() => expect(sessions).toHaveLength(2));
    expect(sessions[0]?.closed).toBe(true);
    expect(configs[1]?.sessionResumption).toEqual({ handle: "h1" });
    await vi.waitFor(() => expect(statuses.at(-1)).toBe("live"));
  });

  it("opens a new connection when the socket drops, but not after disconnect", async () => {
    await controller.connect();
    callbacks[0]?.onclose?.({ code: 1006, reason: "" } as CloseEvent);
    await vi.waitFor(() => expect(sessions).toHaveLength(2));
    controller.disconnect();
    callbacks[1]?.onclose?.({ code: 1000, reason: "" } as CloseEvent);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(sessions).toHaveLength(2);
    expect(statuses.at(-1)).toBe("idle");
  });

  it("ignores messages from a connection that it replaced", async () => {
    await controller.connect();
    callbacks[0]?.onmessage(message({ goAway: { timeLeft: "5s" } }));
    await vi.waitFor(() => expect(sessions).toHaveLength(2));
    callbacks[0]?.onmessage(message(audioSecond()));
    expect(player.bufferedSeconds()).toBe(0);
  });

  it("reports a connect failure and goes back to idle", async () => {
    const failing = new LiveController({
      connector: async () => {
        throw new Error("The passcode is not correct.");
      },
      player,
      tools: new ToolRunner({ desk, send: () => {}, log: () => {}, holdOnInterrupt: () => true }),
      events: { log: (kind, text) => logs.push(`${kind}: ${text}`), transcript: () => {}, interrupted: () => {}, status: (s) => statuses.push(s) },
      settings: () => settings,
    });
    await failing.connect();
    expect(failing.connected).toBe(false);
    expect(statuses).toEqual(["connecting", "idle"]);
    expect(logs.at(-1)).toContain("The passcode is not correct.");
  });
});
