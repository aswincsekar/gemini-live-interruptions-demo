/**
 * The Live API session: connects, sends microphone audio, and reacts to
 * server messages. `handleMessage` contains the interruption logic.
 */
import type { FunctionResponse, LiveCallbacks, LiveConnectConfig, LiveServerMessage } from "@google/genai";
import { base64ToPcm16, pcm16ToBase64, pcm16ToFloat } from "./audio/pcm";
import type { PlaybackQueue } from "./audio/player";
import { buildConfig, type Settings } from "./config";
import type { ToolRunner } from "./tools/runner";
import { INPUT_SAMPLE_RATE } from "../shared/constants";

/** The part of the SDK session that this demo uses. The offline mock has the same shape. */
export interface SessionLike {
  sendRealtimeInput(params: { audio?: { data: string; mimeType: string }; audioStreamEnd?: boolean }): void;
  sendToolResponse(params: { functionResponses: FunctionResponse[] }): void;
  close(): void;
}

export type Connector = (config: LiveConnectConfig, callbacks: LiveCallbacks) => Promise<SessionLike>;

export type LogKind = "info" | "interrupt" | "flush" | "turn" | "tool" | "cancel" | "warn" | "error";
export type Status = "idle" | "connecting" | "live" | "reconnecting";

export interface LiveEvents {
  log(kind: LogKind, text: string): void;
  transcript(role: "user" | "agent", text: string): void;
  /** The agent reply was cut. `droppedSeconds` is the audio that the user did not hear. */
  interrupted(droppedSeconds: number, flushed: boolean): void;
  status(status: Status): void;
}

export interface LiveControllerDeps {
  connector: Connector;
  player: PlaybackQueue;
  tools: ToolRunner;
  events: LiveEvents;
  settings(): Settings;
  /** Maximum automatic reconnects after the connection drops. */
  maxReconnects?: number;
}

const MIC_MIME_TYPE = `audio/pcm;rate=${INPUT_SAMPLE_RATE}`;

export class LiveController {
  private session: SessionLike | null = null;
  private resumeHandle: string | undefined;
  private closedByUser = true;
  private reconnects = 0;
  private generation = 0;

  constructor(private readonly deps: LiveControllerDeps) {}

  get connected(): boolean {
    return this.session !== null;
  }

  /** Starts a new session. Call `disconnect()` first to change the settings. */
  async connect(): Promise<void> {
    this.closedByUser = false;
    this.reconnects = 0;
    this.resumeHandle = undefined;
    await this.open("connecting");
  }

  disconnect(): void {
    this.closedByUser = true;
    this.generation++;
    this.session?.close();
    this.session = null;
    this.deps.player.flush();
    this.deps.events.status("idle");
  }

  /** Sends one microphone chunk. */
  sendAudio(pcm: Int16Array): void {
    if (!this.session) {
      return;
    }
    try {
      this.session.sendRealtimeInput({ audio: { data: pcm16ToBase64(pcm), mimeType: MIC_MIME_TYPE } });
    } catch {
      // The socket closed between two chunks. The close handler reconnects.
    }
  }

  /** Sends tool results to the model. */
  sendToolResponse(functionResponses: FunctionResponse[]): void {
    try {
      this.session?.sendToolResponse({ functionResponses });
    } catch {
      this.deps.events.log("warn", "tool response not sent: the connection is closed");
    }
  }

  /** Reacts to one server message. */
  handleMessage(message: LiveServerMessage): void {
    const { events, player, tools } = this.deps;
    const content = message.serverContent;

    if (content?.interrupted) {
      // The user spoke during the reply. The server already stopped the model.
      // The audio in our queue is the part that only the client can stop.
      const flush = this.deps.settings().flushOnInterrupt;
      const buffered = player.bufferedSeconds();
      events.log("interrupt", "interrupted: the user spoke during the reply");
      if (flush) {
        const dropped = player.flush();
        events.log("flush", `flush: dropped ${dropped.toFixed(2)} s of audio that the user did not hear`);
        events.interrupted(dropped, true);
      } else {
        events.log("warn", `no flush: ${buffered.toFixed(2)} s of old audio continues to play`);
        events.interrupted(buffered, false);
      }
      tools.onUserInterrupted();
    }

    for (const part of content?.modelTurn?.parts ?? []) {
      const data = part.inlineData?.data;
      if (data) {
        player.enqueue(pcm16ToFloat(base64ToPcm16(data)));
      }
    }

    if (content?.inputTranscription?.text) {
      events.transcript("user", content.inputTranscription.text);
    }
    if (content?.outputTranscription?.text) {
      events.transcript("agent", content.outputTranscription.text);
    }
    if (content?.generationComplete) {
      events.log("turn", "generationComplete");
    }
    if (content?.turnComplete) {
      const status = content.interactionStatus ? ` (${content.interactionStatus})` : "";
      events.log("turn", `turnComplete${status}`);
    }

    if (message.toolCall?.functionCalls?.length) {
      void tools.handleToolCall(message.toolCall.functionCalls);
    }
    if (message.toolCallCancellation?.ids?.length) {
      tools.handleCancellation(message.toolCallCancellation.ids);
    }

    const update = message.sessionResumptionUpdate;
    if (update?.resumable && update.newHandle) {
      this.resumeHandle = update.newHandle;
    }
    if (message.goAway) {
      events.log("warn", `goAway: the server closes this connection in ${message.goAway.timeLeft ?? "a short time"}`);
      void this.reconnect();
    }
  }

  private async open(status: Status): Promise<void> {
    const { events, connector, settings } = this.deps;
    const generation = ++this.generation;
    events.status(status);
    const callbacks: LiveCallbacks = {
      onmessage: (message) => {
        if (generation === this.generation) {
          this.reconnects = 0; // The connection works.
          this.handleMessage(message);
        }
      },
      onerror: (event) => events.log("error", `socket error: ${event.message || "unknown"}`),
      onclose: (event) => {
        if (generation !== this.generation) {
          return;
        }
        this.session = null;
        if (this.closedByUser) {
          return;
        }
        events.log("warn", `connection closed (${event.code}${event.reason ? `: ${event.reason}` : ""})`);
        void this.reconnect();
      },
    };

    try {
      const session = await connector(buildConfig(settings(), this.resumeHandle), callbacks);
      if (generation !== this.generation) {
        session.close();
        return;
      }
      this.session = session;
      events.log("info", this.resumeHandle ? "session continued with the resumption handle" : "session open");
      events.status("live");
    } catch (error) {
      if (generation !== this.generation) {
        return;
      }
      this.session = null;
      this.closedByUser = true;
      events.log("error", `connect failed: ${error instanceof Error ? error.message : String(error)}`);
      events.status("idle");
    }
  }

  /** Opens a new connection for the same session. Used after goAway and after a drop. */
  private async reconnect(): Promise<void> {
    const max = this.deps.maxReconnects ?? 3;
    if (this.closedByUser || this.reconnects >= max) {
      if (!this.closedByUser) {
        this.deps.events.log("error", "the connection dropped too many times");
        this.disconnect();
      }
      return;
    }
    this.reconnects++;
    const old = this.session;
    this.session = null;
    this.generation++;
    old?.close();
    await this.open("reconnecting");
  }
}
