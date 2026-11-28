import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FunctionResponse } from "@google/genai";
import { BookingDesk } from "../../src/client/tools/booking";
import { ToolRunner } from "../../src/client/tools/runner";

describe("ToolRunner", () => {
  let desk: BookingDesk;
  let sent: FunctionResponse[];
  let logs: string[];
  let hold: boolean;
  let runner: ToolRunner;

  beforeEach(() => {
    vi.useFakeTimers();
    desk = new BookingDesk({ prepareMs: 6000, holdTimeoutMs: 10_000 });
    sent = [];
    logs = [];
    hold = true;
    runner = new ToolRunner({
      desk,
      send: (responses) => sent.push(...responses),
      log: (kind, text) => logs.push(`${kind}: ${text}`),
      holdOnInterrupt: () => hold,
      lookupDelayMs: 0,
    });
  });
  afterEach(() => vi.useRealTimers());

  it("answers find_loads with the same call ID", async () => {
    const done = runner.handleToolCall([{ id: "c1", name: "find_loads", args: { origin: "Indore", destination: "Mumbai" } }]);
    await vi.advanceTimersByTimeAsync(0);
    await done;
    expect(sent).toHaveLength(1);
    expect(sent[0]?.id).toBe("c1");
    expect(sent[0]?.name).toBe("find_loads");
    const output = sent[0]?.response?.output as { loads: { id: string }[] };
    expect(output.loads.map((load) => load.id)).toEqual(["IDR-MUM-101"]);
  });

  it("lists the cities with loads when no load matches", async () => {
    const done = runner.handleToolCall([{ id: "c2", name: "find_loads", args: { origin: "Austin" } }]);
    await vi.advanceTimersByTimeAsync(400);
    await done;
    const output = sent[0]?.response?.output as { loads: unknown[]; cities_with_loads?: string[] };
    expect(output.loads).toEqual([]);
    expect(output.cities_with_loads).toEqual(["Indore", "Bhopal"]);
  });

  it("sends no city list when loads match", async () => {
    const done = runner.handleToolCall([{ id: "c3", name: "find_loads", args: { origin: "Bhopal" } }]);
    await vi.advanceTimersByTimeAsync(400);
    await done;
    expect(sent[0]?.response?.output).not.toHaveProperty("cities_with_loads");
  });

  it("answers book_load when the booking is complete", async () => {
    const done = runner.handleToolCall([{ id: "c1", name: "book_load", args: { load_id: "IDR-MUM-101" } }]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(sent).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1000);
    await done;
    expect(sent[0]?.response?.output).toMatchObject({ status: "booked", load_id: "IDR-MUM-101" });
  });

  it("sends no response for a call that the server cancelled", async () => {
    const done = runner.handleToolCall([{ id: "c1", name: "book_load", args: { load_id: "IDR-MUM-101" } }]);
    await vi.advanceTimersByTimeAsync(2000);
    runner.handleCancellation(["c1"]);
    await vi.advanceTimersByTimeAsync(10_000);
    await done;
    expect(sent).toHaveLength(0);
    expect(desk.list()[0]?.state).toBe("cancelled");
  });

  it("cancel_booking stops the booking and both calls get a response", async () => {
    const booking = runner.handleToolCall([{ id: "c1", name: "book_load", args: { load_id: "IDR-MUM-101" } }]);
    await vi.advanceTimersByTimeAsync(2000);
    await runner.handleToolCall([{ id: "c2", name: "cancel_booking", args: { load_id: "IDR-MUM-101" } }]);
    await booking;
    expect(sent.map((r) => [r.id, (r.response?.output as { status: string }).status])).toEqual([
      ["c2", "cancelled"],
      ["c1", "cancelled"],
    ]);
  });

  it("puts the booking on hold when the user interrupts", async () => {
    void runner.handleToolCall([{ id: "c1", name: "book_load", args: { load_id: "IDR-MUM-101" } }]);
    await vi.advanceTimersByTimeAsync(1000);
    runner.onUserInterrupted();
    expect(desk.list()[0]?.state).toBe("on_hold");
  });

  it("does not hold when the setting is off", async () => {
    hold = false;
    void runner.handleToolCall([{ id: "c1", name: "book_load", args: { load_id: "IDR-MUM-101" } }]);
    await vi.advanceTimersByTimeAsync(1000);
    runner.onUserInterrupted();
    expect(desk.list()[0]?.state).toBe("preparing");
  });

  it("returns an error for a tool that does not exist", async () => {
    await runner.handleToolCall([{ id: "c1", name: "launch_rocket", args: {} }]);
    expect(sent[0]?.response?.output).toEqual({ error: "Unknown tool: launch_rocket" });
  });
});
