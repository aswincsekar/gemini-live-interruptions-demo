import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FunctionResponse, LiveServerMessage } from "@google/genai";
import { buildConfig, DEFAULT_SETTINGS } from "../../src/client/config";
import { MockSession } from "../../src/client/mock/mock-session";

type Kind = "audio" | "interrupted" | "turnComplete" | "generationComplete" | "toolCall" | "toolCallCancellation" | "other";

function kind(message: LiveServerMessage): Kind {
  if (message.toolCall) return "toolCall";
  if (message.toolCallCancellation) return "toolCallCancellation";
  if (message.serverContent?.interrupted) return "interrupted";
  if (message.serverContent?.turnComplete) return "turnComplete";
  if (message.serverContent?.generationComplete) return "generationComplete";
  if (message.serverContent?.modelTurn) return "audio";
  return "other";
}

describe("MockSession", () => {
  let messages: LiveServerMessage[];
  const kinds = () => messages.map(kind).filter((k) => k !== "other");
  const open = (settings = DEFAULT_SETTINGS, sendsToolCancellation = false) =>
    new MockSession(buildConfig(settings), { onmessage: (m) => messages.push(m) }, { sendsToolCancellation });
  const say = async (session: MockSession) => {
    session.userStartsSpeaking();
    session.userStopsSpeaking();
    await vi.advanceTimersByTimeAsync(300);
  };
  const answer = (session: MockSession, output: object) => {
    const call = messages.filter((m) => m.toolCall).at(-1)?.toolCall?.functionCalls?.[0];
    session.sendToolResponse({ functionResponses: [{ id: call?.id, name: call?.name, response: { output } } as FunctionResponse] });
    return call;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    messages = [];
  });
  afterEach(() => vi.useRealTimers());

  it("sends audio faster than real time", async () => {
    const session = open();
    await say(session);
    await vi.advanceTimersByTimeAsync(1000);
    const audio = kinds().filter((k) => k === "audio").length;
    expect(audio).toBeGreaterThan(90); // More than 9 s of audio after 1 s.
    session.close();
  });

  it("stops and sends interrupted when the user speaks during the reply", async () => {
    const session = open();
    await say(session);
    await vi.advanceTimersByTimeAsync(200);
    session.userStartsSpeaking();
    const after = kinds().slice(-2);
    expect(after).toEqual(["interrupted", "turnComplete"]);
    const count = messages.length;
    await vi.advanceTimersByTimeAsync(2000);
    expect(messages.length).toBe(count); // No more audio from the old reply.
    session.close();
  });

  it("does not interrupt when the session has NO_INTERRUPTION", async () => {
    const session = open({ ...DEFAULT_SETTINGS, allowInterruptions: false });
    await say(session);
    await vi.advanceTimersByTimeAsync(200);
    session.userStartsSpeaking();
    expect(kinds()).not.toContain("interrupted");
    session.close();
  });

  it("calls the tools in the sequence of the script, and the model cancels a booking when the user speaks", async () => {
    const session = open();
    await say(session); // Step 1: the long reply.
    await vi.advanceTimersByTimeAsync(15_000);
    await say(session); // Step 2: find_loads.
    expect(answer(session, { loads: [] })?.name).toBe("find_loads");
    await vi.advanceTimersByTimeAsync(6000);
    await say(session); // Step 3: book_load.
    const booking = messages.filter((m) => m.toolCall).at(-1)?.toolCall?.functionCalls?.[0];
    expect(booking?.name).toBe("book_load");
    await vi.advanceTimersByTimeAsync(4000);
    await say(session); // The user speaks while the booking is in progress.
    const cancel = messages.filter((m) => m.toolCall).at(-1)?.toolCall?.functionCalls?.[0];
    expect(cancel?.name).toBe("cancel_booking");
    expect(cancel?.args).toEqual({ load_id: "IDR-MUM-101" });
    session.close();
  });

  it("can send toolCallCancellation for a blocking call", async () => {
    const session = open({ ...DEFAULT_SETTINGS, bookBehavior: "BLOCKING" }, true);
    await say(session);
    await vi.advanceTimersByTimeAsync(15_000);
    await say(session);
    answer(session, { loads: [] });
    await vi.advanceTimersByTimeAsync(6000);
    await say(session);
    const booking = messages.filter((m) => m.toolCall).at(-1)?.toolCall?.functionCalls?.[0];
    messages = [];
    session.userStartsSpeaking();
    expect(kinds()).toEqual(["interrupted", "toolCallCancellation", "turnComplete"]);
    expect(messages.find((m) => m.toolCallCancellation)?.toolCallCancellation?.ids).toEqual([booking?.id]);
    session.close();
  });
});
