/**
 * The session setup: system instruction, tools, and the settings that the
 * page shows. `buildConfig` turns the settings into a Live API config.
 */
import { availableOrigins } from "./tools/loads";
import {
  ActivityHandling,
  Behavior,
  EndSensitivity,
  Modality,
  StartSensitivity,
  Type,
  type FunctionDeclaration,
  type LiveConnectConfig,
} from "@google/genai";

export interface Settings {
  /** Stop playback and clear the queue when the server sends `interrupted`. Off shows the bug. */
  flushOnInterrupt: boolean;
  /** Browser echo cancellation on the microphone. */
  echoCancellation: boolean;
  /** How easily the server decides that speech started. */
  startSensitivity: "HIGH" | "LOW";
  /** How easily the server decides that speech ended. */
  endSensitivity: "HIGH" | "LOW";
  /** Milliseconds of speech before a start counts. Null uses the server default. */
  prefixPaddingMs: number | null;
  /** Milliseconds of silence that end the turn. Null uses the server default. */
  silenceDurationMs: number | null;
  /** False sets NO_INTERRUPTION: the agent completes its reply. */
  allowInterruptions: boolean;
  /** How the model runs book_load. */
  bookBehavior: "NON_BLOCKING" | "BLOCKING";
  /** Put a booking on hold when the user interrupts. */
  holdOnInterrupt: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  flushOnInterrupt: true,
  echoCancellation: true,
  startSensitivity: "HIGH",
  endSensitivity: "HIGH",
  prefixPaddingMs: null,
  silenceDurationMs: null,
  allowInterruptions: true,
  bookBehavior: "NON_BLOCKING",
  holdOnInterrupt: true,
};

export const SYSTEM_INSTRUCTION = `You are Bubba, a voice dispatcher for truck drivers in India. This is a demo with mock data.
The load board has loads only from these cities: ${availableOrigins().join(", ")}. If the driver is somewhere else, say so and offer these cities.

How you talk:
- Speak in short sentences. Use the driver's language. English and Hindi are both fine.
- Give one load at a time unless the driver asks for all the details.
- When the driver interrupts you, stop your point and answer the new request.

Tools:
- Call find_loads before you describe loads. Do not invent loads or rates.
- Call book_load only after the driver clearly agrees to one load. A booking takes some seconds.
- If the driver says stop, cancel, wait, or changes their mind about a booking, call cancel_booking for that load immediately. Do this before you say anything else.
- Never say that a load is booked until book_load returns the status "booked".
- If a tool returns the status "cancelled" or "reversed", tell the driver that nothing is booked.`;

export function toolDeclarations(settings: Settings): FunctionDeclaration[] {
  return [
    {
      name: "find_loads",
      description: "Finds truck loads that are available now. Returns the load ID, route, rate, truck type, cargo, and pickup time.",
      parameters: {
        type: Type.OBJECT,
        properties: {
          origin: { type: Type.STRING, description: "The city where the truck is now, for example Indore." },
          destination: { type: Type.STRING, description: "Optional. The city where the driver wants to go." },
        },
        required: ["origin"],
      },
    },
    {
      name: "book_load",
      description: "Books one load for the driver. This is slow: it takes some seconds. Call it only after the driver agrees.",
      behavior: settings.bookBehavior === "BLOCKING" ? Behavior.BLOCKING : Behavior.NON_BLOCKING,
      parameters: {
        type: Type.OBJECT,
        properties: {
          load_id: { type: Type.STRING, description: "The load ID from find_loads, for example IDR-MUM-101." },
        },
        required: ["load_id"],
      },
    },
    {
      name: "cancel_booking",
      description:
        "Stops a booking that is in progress, or reverses a booking that is complete. Call it immediately when the driver says stop, cancel, or wait.",
      parameters: {
        type: Type.OBJECT,
        properties: {
          load_id: { type: Type.STRING, description: "The load ID of the booking to cancel." },
        },
        required: ["load_id"],
      },
    },
  ];
}

/** Builds the Live API session config from the page settings. */
export function buildConfig(settings: Settings, resumeHandle?: string): LiveConnectConfig {
  return {
    responseModalities: [Modality.AUDIO],
    systemInstruction: SYSTEM_INSTRUCTION,
    tools: [{ functionDeclarations: toolDeclarations(settings) }],
    // Text of the two sides, for the transcript on the page.
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    realtimeInputConfig: {
      automaticActivityDetection: {
        startOfSpeechSensitivity:
          settings.startSensitivity === "LOW" ? StartSensitivity.START_SENSITIVITY_LOW : StartSensitivity.START_SENSITIVITY_HIGH,
        endOfSpeechSensitivity:
          settings.endSensitivity === "LOW" ? EndSensitivity.END_SENSITIVITY_LOW : EndSensitivity.END_SENSITIVITY_HIGH,
        ...(settings.prefixPaddingMs === null ? {} : { prefixPaddingMs: settings.prefixPaddingMs }),
        ...(settings.silenceDurationMs === null ? {} : { silenceDurationMs: settings.silenceDurationMs }),
      },
      activityHandling: settings.allowInterruptions
        ? ActivityHandling.START_OF_ACTIVITY_INTERRUPTS
        : ActivityHandling.NO_INTERRUPTION,
    },
    // A connection lasts about 10 minutes. The handle lets the client continue the session.
    sessionResumption: resumeHandle ? { handle: resumeHandle } : {},
    // Without this, an audio-only session stops at 15 minutes.
    contextWindowCompression: { slidingWindow: {} },
  };
}
