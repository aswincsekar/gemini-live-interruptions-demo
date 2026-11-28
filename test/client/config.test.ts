import { describe, expect, it } from "vitest";
import { ActivityHandling, Behavior, EndSensitivity, StartSensitivity } from "@google/genai";
import { buildConfig, DEFAULT_SETTINGS, SYSTEM_INSTRUCTION, toolDeclarations } from "../../src/client/config";

describe("buildConfig", () => {
  it("uses the server defaults when a value is empty", () => {
    const config = buildConfig(DEFAULT_SETTINGS);
    const vad = config.realtimeInputConfig?.automaticActivityDetection;
    expect(vad).toEqual({
      startOfSpeechSensitivity: StartSensitivity.START_SENSITIVITY_HIGH,
      endOfSpeechSensitivity: EndSensitivity.END_SENSITIVITY_HIGH,
    });
    expect(config.realtimeInputConfig?.activityHandling).toBe(ActivityHandling.START_OF_ACTIVITY_INTERRUPTS);
    expect(config.responseModalities).toEqual(["AUDIO"]);
    expect(config.sessionResumption).toEqual({});
  });

  it("sends the VAD values from the page", () => {
    const config = buildConfig({
      ...DEFAULT_SETTINGS,
      startSensitivity: "LOW",
      endSensitivity: "LOW",
      prefixPaddingMs: 300,
      silenceDurationMs: 900,
      allowInterruptions: false,
    });
    expect(config.realtimeInputConfig).toEqual({
      automaticActivityDetection: {
        startOfSpeechSensitivity: StartSensitivity.START_SENSITIVITY_LOW,
        endOfSpeechSensitivity: EndSensitivity.END_SENSITIVITY_LOW,
        prefixPaddingMs: 300,
        silenceDurationMs: 900,
      },
      activityHandling: ActivityHandling.NO_INTERRUPTION,
    });
  });

  it("does not send fields that gemini-3.8-live rejects", () => {
    const config = buildConfig(DEFAULT_SETTINGS);
    expect(config).not.toHaveProperty("thinkingConfig");
    expect(config).not.toHaveProperty("enableAffectiveDialog");
    expect(config).not.toHaveProperty("proactivity");
  });

  it("continues a session with the resumption handle", () => {
    expect(buildConfig(DEFAULT_SETTINGS, "handle-1").sessionResumption).toEqual({ handle: "handle-1" });
  });

  it("sets the behavior of book_load", () => {
    const behavior = (value: "BLOCKING" | "NON_BLOCKING") =>
      toolDeclarations({ ...DEFAULT_SETTINGS, bookBehavior: value }).find((tool) => tool.name === "book_load")?.behavior;
    expect(behavior("BLOCKING")).toBe(Behavior.BLOCKING);
    expect(behavior("NON_BLOCKING")).toBe(Behavior.NON_BLOCKING);
  });
});

describe("system instruction", () => {
  it("names the cities that have loads", () => {
    expect(SYSTEM_INSTRUCTION).toContain("Indore, Bhopal");
  });
});
