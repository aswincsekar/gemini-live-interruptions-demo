import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BookingDesk, type Job } from "../../src/client/tools/booking";

describe("BookingDesk", () => {
  let desk: BookingDesk;
  let changes: Job["state"][];

  beforeEach(() => {
    vi.useFakeTimers();
    changes = [];
    desk = new BookingDesk({ prepareMs: 6000, holdTimeoutMs: 10_000, onChange: (job) => changes.push(job.state) });
  });
  afterEach(() => vi.useRealTimers());

  it("books a load after the preparation time", async () => {
    const result = desk.book("call-1", "IDR-MUM-101");
    await vi.advanceTimersByTimeAsync(5999);
    expect(desk.list()[0]?.state).toBe("preparing");
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toEqual({ status: "booked", load_id: "IDR-MUM-101", confirmation: "BK-1001" });
  });

  it("reports progress", async () => {
    void desk.book("call-1", "IDR-MUM-101");
    await vi.advanceTimersByTimeAsync(3000);
    expect(desk.progress(desk.list()[0]!)).toBeCloseTo(0.5);
  });

  it("does not know loads that do not exist", async () => {
    expect((await desk.book("call-1", "NOPE"))?.status).toBe("not_found");
    expect(desk.list()).toEqual([]);
  });

  it("stops a booking when the server cancels the call, and sends no response", async () => {
    const result = desk.book("call-1", "IDR-MUM-101");
    await vi.advanceTimersByTimeAsync(2000);
    expect(desk.cancelByCallIds(["call-1"], "server cancelled")).toBe(1);
    expect(await result).toBeNull();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(desk.list()[0]?.state).toBe("cancelled");
  });

  it("stops a booking when the model calls cancel_booking", async () => {
    const result = desk.book("call-1", "IDR-MUM-101");
    await vi.advanceTimersByTimeAsync(2000);
    expect(desk.cancelLoad("idr-mum-101", "driver said stop").status).toBe("cancelled");
    expect((await result)?.status).toBe("cancelled");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(desk.list()[0]?.state).toBe("cancelled");
  });

  it("reverses a booking that is already complete", async () => {
    const result = desk.book("call-1", "IDR-MUM-101");
    await vi.advanceTimersByTimeAsync(6000);
    expect((await result)?.status).toBe("booked");
    expect(desk.cancelLoad("IDR-MUM-101", "driver changed their mind").status).toBe("reversed");
    expect(desk.cancelLoad("IDR-MUM-101", "again").status).toBe("not_found");
  });

  it("puts a booking on hold when the user interrupts, and the clock stops", async () => {
    const result = desk.book("call-1", "IDR-MUM-101");
    await vi.advanceTimersByTimeAsync(4000);
    expect(desk.holdAll("user interrupted")).toBe(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(desk.list()[0]?.state).toBe("on_hold");
    expect(desk.progress(desk.list()[0]!)).toBeCloseTo(4 / 6);
    // The model calls book_load again: the same job continues. There is one booking only.
    const second = desk.book("call-2", "IDR-MUM-101");
    await vi.advanceTimersByTimeAsync(1999);
    expect(desk.list()[0]?.state).toBe("preparing");
    await vi.advanceTimersByTimeAsync(1);
    expect((await result)?.confirmation).toBe("BK-1001");
    expect((await second)?.confirmation).toBe("BK-1001");
    expect(desk.list().length).toBe(1);
  });

  it("cancels a booking that stays on hold with no decision", async () => {
    const result = desk.book("call-1", "IDR-MUM-101");
    await vi.advanceTimersByTimeAsync(1000);
    desk.holdAll("user interrupted");
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await result)?.status).toBe("cancelled");
  });

  it("joins a second call for the same load instead of a second booking", async () => {
    const first = desk.book("call-1", "IDR-MUM-101");
    await vi.advanceTimersByTimeAsync(1000);
    const second = desk.book("call-2", "IDR-MUM-101");
    await vi.advanceTimersByTimeAsync(5000);
    expect(await first).toEqual(await second);
    expect(desk.list().length).toBe(1);
  });

  it("does not book again a load that is booked", async () => {
    void desk.book("call-1", "IDR-MUM-101");
    await vi.advanceTimersByTimeAsync(6000);
    const again = await desk.book("call-2", "IDR-MUM-101");
    expect(again?.status).toBe("booked");
    expect(again?.confirmation).toBe("BK-1001");
  });

  it("starts a new booking after a cancellation", async () => {
    void desk.book("call-1", "IDR-MUM-101");
    desk.cancelAll("operator");
    const again = desk.book("call-2", "IDR-MUM-101");
    await vi.advanceTimersByTimeAsync(6000);
    expect((await again)?.status).toBe("booked");
  });

  it("tells the page about each change", async () => {
    void desk.book("call-1", "IDR-MUM-101");
    desk.holdAll("user interrupted");
    desk.cancelAll("operator");
    expect(changes).toEqual(["preparing", "on_hold", "cancelled"]);
  });
});
