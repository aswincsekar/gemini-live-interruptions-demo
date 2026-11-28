/**
 * An offline stand-in for the Live API. Open the page with `?mock=1`.
 *
 * It needs no network and no API key. Use it to rehearse, and as a backup if
 * the venue network fails. It sends the same message shapes as the real API:
 * audio that arrives faster than real time, `interrupted`, `turnComplete`,
 * `toolCall`, and (optionally) `toolCallCancellation`.
 *
 * The "voice" is a synthetic tone, not speech.
 */
import { ActivityHandling, Behavior, InteractionStatus, StartSensitivity } from "@google/genai";
import type { FunctionResponse, LiveCallbacks, LiveConnectConfig, LiveServerMessage } from "@google/genai";
import { base64ToPcm16, floatToPcm16, pcm16ToBase64, pcm16ToFloat, rms } from "../audio/pcm";
import type { SessionLike } from "../live";
import { OUTPUT_SAMPLE_RATE } from "../../shared/constants";

export interface MockOptions {
  /** If true, the mock sends toolCallCancellation when the user interrupts a pending BLOCKING call. */
  sendsToolCancellation: boolean;
}

interface PendingCall {
  id: string;
  name: string;
  loadId?: string;
}

const CHUNK_SECONDS = 0.1;
/** The mock sends each 100 ms chunk after 10 ms: ten times faster than real time. */
const SEND_INTERVAL_MS = 10;
const MIC_CHUNK_MS = 30;

const SCRIPT_LONG =
  "I found four loads from Indore. The first one goes to Delhi, eight hundred fifteen kilometres, steel coils on an open trailer, fifty eight thousand five hundred rupees, pickup today at nine PM. The second one goes to Mumbai, five hundred eighty five kilometres, packaged food, forty one thousand rupees, pickup tomorrow at six AM. The third one goes to Nagpur, auto parts, thirty thousand five hundred rupees.";

export class MockSession implements SessionLike {
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private closed = false;
  private step = 0;
  private callCounter = 0;
  private turnActive = false;
  private pending: PendingCall[] = [];
  private afterResponse = new Map<string, (response: FunctionResponse) => void>();
  // Simple voice activity detection on the microphone level.
  private speaking = false;
  private speechMs = 0;
  private silenceMs = 0;
  /** True while a test or the console controls the speech. The microphone level is then ignored. */
  private manual = false;

  constructor(
    private readonly config: LiveConnectConfig,
    private readonly callbacks: LiveCallbacks,
    private readonly options: MockOptions = { sendsToolCancellation: false },
  ) {
    this.later(() => this.emit({ setupComplete: {} }), 0);
    this.later(() => this.emit({ sessionResumptionUpdate: { resumable: true, newHandle: "mock-handle" } }), 50);
  }

  sendRealtimeInput(params: { audio?: { data: string; mimeType: string } }): void {
    if (this.closed || this.manual || !params.audio) {
      return;
    }
    const level = rms(pcm16ToFloat(base64ToPcm16(params.audio.data)));
    const vad = this.config.realtimeInputConfig?.automaticActivityDetection;
    const threshold = vad?.startOfSpeechSensitivity === StartSensitivity.START_SENSITIVITY_LOW ? 0.12 : 0.04;
    const prefixMs = vad?.prefixPaddingMs ?? 60;
    const silenceMs = vad?.silenceDurationMs ?? 700;

    if (level >= threshold) {
      this.speechMs += MIC_CHUNK_MS;
      this.silenceMs = 0;
      if (!this.speaking && this.speechMs >= prefixMs) {
        this.startSpeech();
      }
    } else {
      this.silenceMs += MIC_CHUNK_MS;
      if (!this.speaking) {
        this.speechMs = 0;
      } else if (this.silenceMs >= silenceMs) {
        this.stopSpeech();
      }
    }
  }

  sendToolResponse(params: { functionResponses: FunctionResponse[] }): void {
    for (const response of params.functionResponses) {
      const id = response.id ?? "";
      this.pending = this.pending.filter((call) => call.id !== id);
      const next = this.afterResponse.get(id);
      this.afterResponse.delete(id);
      next?.(response);
    }
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.clearTimers();
    this.callbacks.onclose?.({ code: 1000, reason: "mock closed" } as CloseEvent);
  }

  /** Says that the user starts to speak. For tests and for the browser console. */
  userStartsSpeaking(): void {
    this.manual = true;
    this.startSpeech();
  }

  /** Says that the user stops. The mock agent then takes its turn. */
  userStopsSpeaking(): void {
    this.stopSpeech();
    this.manual = false;
  }

  private startSpeech(): void {
    if (this.closed || this.speaking) {
      return;
    }
    this.speaking = true;
    const interruptible = this.config.realtimeInputConfig?.activityHandling !== ActivityHandling.NO_INTERRUPTION;
    const blockingCalls = this.pending.filter((call) => call.name === "book_load" && this.bookIsBlocking());
    if (interruptible && (this.turnActive || blockingCalls.length > 0)) {
      this.clearTimers();
      this.turnActive = false;
      this.emit({ serverContent: { interrupted: true } });
      if (blockingCalls.length > 0 && this.options.sendsToolCancellation) {
        const ids = blockingCalls.map((call) => call.id);
        this.pending = this.pending.filter((call) => !ids.includes(call.id));
        ids.forEach((id) => this.afterResponse.delete(id));
        this.emit({ toolCallCancellation: { ids } });
      }
      this.emit({ serverContent: { turnComplete: true, interactionStatus: InteractionStatus.IDLE } });
    }
  }

  private stopSpeech(): void {
    if (this.closed || !this.speaking) {
      return;
    }
    this.speaking = false;
    this.speechMs = 0;
    this.silenceMs = 0;
    this.emit({ serverContent: { inputTranscription: { text: "(you spoke) " } } });
    if (this.turnActive) {
      return; // NO_INTERRUPTION: the agent completes its reply.
    }
    this.later(() => this.agentTurn(), 300);
  }

  private agentTurn(): void {
    const booking = this.pending.find((call) => call.name === "book_load");
    if (booking?.loadId) {
      // The user spoke while a booking was in progress: the model cancels it.
      this.afterResponse.set(booking.id, () => {});
      this.callTool("cancel_booking", { load_id: booking.loadId }, () =>
        this.speak("Okay. I stopped the booking. Nothing is booked.", 3),
      );
      return;
    }
    const step = this.step++ % 3;
    if (step === 0) {
      this.speak(SCRIPT_LONG, 14);
    } else if (step === 1) {
      this.callTool("find_loads", { origin: "Indore", destination: "Mumbai" }, () =>
        this.speak("The Mumbai load pays forty one thousand rupees. Pickup is tomorrow at six AM. Do you want it?", 5),
      );
    } else {
      this.callTool("book_load", { load_id: "IDR-MUM-101" }, (response) => {
        const output = (response.response?.output ?? {}) as { status?: string };
        this.speak(
          output.status === "booked" ? "Done. The Mumbai load is booked." : "Okay. The Mumbai load is not booked.",
          3,
        );
      });
      if (!this.bookIsBlocking()) {
        // A non-blocking tool: the agent can talk while the tool runs.
        this.speak("I am booking the Mumbai load now. This takes a few seconds.", 3);
      }
    }
  }

  private bookIsBlocking(): boolean {
    for (const tool of (this.config.tools ?? []) as Array<{ functionDeclarations?: Array<{ name?: string; behavior?: string }> }>) {
      const declaration = tool.functionDeclarations?.find((item) => item.name === "book_load");
      if (declaration) {
        return declaration.behavior === Behavior.BLOCKING;
      }
    }
    return false;
  }

  private callTool(name: string, args: Record<string, string>, then: (response: FunctionResponse) => void): void {
    const id = `mock_call_${++this.callCounter}`;
    this.pending.push({ id, name, loadId: args.load_id });
    this.afterResponse.set(id, then);
    this.emit({ toolCall: { functionCalls: [{ id, name, args }] } });
  }

  /** Sends `seconds` of synthetic voice, faster than real time, with a transcript. */
  private speak(text: string, seconds: number): void {
    this.turnActive = true;
    const started = Date.now();
    const words = text.split(" ");
    const chunks = Math.round(seconds / CHUNK_SECONDS);
    for (let i = 0; i < chunks; i++) {
      this.later(() => {
        const from = Math.floor((i * words.length) / chunks);
        const to = Math.floor(((i + 1) * words.length) / chunks);
        const spoken = words.slice(from, to).join(" ");
        this.emit({
          serverContent: {
            modelTurn: { parts: [{ inlineData: { data: voiceChunk(i), mimeType: `audio/pcm;rate=${OUTPUT_SAMPLE_RATE}` } }] },
            ...(spoken ? { outputTranscription: { text: `${spoken} ` } } : {}),
          },
        });
        if (i === chunks - 1) {
          this.emit({ serverContent: { generationComplete: true } });
          // The server waits for the playback time before it ends the turn.
          this.later(() => {
            this.turnActive = false;
            this.emit({ serverContent: { turnComplete: true, interactionStatus: InteractionStatus.IDLE } });
          }, Math.max(0, seconds * 1000 - (Date.now() - started)));
        }
      }, i * SEND_INTERVAL_MS);
    }
  }

  private emit(message: object): void {
    if (!this.closed) {
      this.callbacks.onmessage(message as LiveServerMessage);
    }
  }

  private later(callback: () => void, ms: number): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      callback();
    }, ms);
    this.timers.add(timer);
  }

  private clearTimers(): void {
    this.timers.forEach((timer) => clearTimeout(timer));
    this.timers.clear();
  }
}

/** Makes 100 ms of a tone that sounds a little like syllables. */
function voiceChunk(index: number): string {
  const length = Math.round(OUTPUT_SAMPLE_RATE * CHUNK_SECONDS);
  const samples = new Float32Array(length);
  const syllable = Math.floor(index / 2);
  const pitch = 150 + ((syllable * 37) % 90);
  const gap = index % 5 === 4;
  for (let i = 0; i < length; i++) {
    const t = (index * length + i) / OUTPUT_SAMPLE_RATE;
    const envelope = gap ? 0 : Math.sin((Math.PI * i) / length) ** 0.5;
    samples[i] = 0.22 * envelope * (Math.sin(2 * Math.PI * pitch * t) + 0.4 * Math.sin(2 * Math.PI * pitch * 2 * t));
  }
  return pcm16ToBase64(floatToPcm16(samples));
}
