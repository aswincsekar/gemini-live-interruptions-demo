/**
 * A slow tool with a side effect: it books a load.
 *
 * A booking has two phases. "Preparing" takes some seconds and is safe to
 * stop. "Booked" is the side effect. Until the booking is booked, three
 * things can stop it:
 *
 *   1. The server sends toolCallCancellation for the call.
 *   2. The user interrupts. The job goes on hold until the model decides.
 *   3. The model calls cancel_booking, or the operator presses Cancel.
 *
 * The desk also removes duplicates: a second book_load call for the same load
 * joins the job that is in progress. A user must never get two bookings.
 */
import { getLoad } from "./loads";

export type JobState = "preparing" | "on_hold" | "booked" | "cancelled";

export interface BookingResult {
  status: "booked" | "cancelled" | "reversed" | "not_found";
  load_id: string;
  confirmation?: string;
  reason?: string;
}

export interface Job {
  loadId: string;
  state: JobState;
  /** All book_load call IDs that wait for this job. */
  callIds: string[];
  reason?: string;
  confirmation?: string;
  /** Preparation time that is complete, without the part that runs now. */
  preparedMs: number;
  /** When the preparation started or continued. Null while it does not run. */
  runningSince: number | null;
}

export interface Clock {
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface BookingDeskOptions {
  /** How long the preparation phase is. */
  prepareMs: number;
  /** How long a job stays on hold before the desk cancels it. */
  holdTimeoutMs: number;
  clock?: Clock;
  onChange?: (job: Job) => void;
}

type Waiter = (result: BookingResult | null) => void;

export class BookingDesk {
  private readonly jobs = new Map<string, Job>();
  private readonly waiters = new Map<string, Waiter>();
  private readonly timers = new Map<string, unknown>();
  private readonly clock: Clock;
  private confirmations = 1000;

  constructor(private readonly options: BookingDeskOptions) {
    this.clock = options.clock ?? systemClock;
  }

  /**
   * Starts a booking, or joins the booking for the same load.
   * Resolves with the result to send to the model. Resolves with null when
   * the server cancelled the call, because a cancelled call gets no response.
   */
  book(callId: string, loadId: string): Promise<BookingResult | null> {
    const load = getLoad(loadId);
    if (!load) {
      return Promise.resolve({ status: "not_found", load_id: loadId, reason: "There is no load with this ID." });
    }
    const existing = this.jobs.get(load.id);
    if (existing?.state === "booked") {
      return Promise.resolve({
        status: "booked",
        load_id: load.id,
        confirmation: existing.confirmation,
        reason: "This load was already booked. No second booking was made.",
      });
    }

    const promise = new Promise<BookingResult | null>((resolve) => this.waiters.set(callId, resolve));
    if (existing && (existing.state === "preparing" || existing.state === "on_hold")) {
      existing.callIds.push(callId);
      if (existing.state === "on_hold") {
        this.resume(existing);
      } else {
        this.changed(existing);
      }
      return promise;
    }

    const job: Job = { loadId: load.id, state: "preparing", callIds: [callId], preparedMs: 0, runningSince: null };
    this.jobs.set(load.id, job);
    this.resume(job);
    return promise;
  }

  /** The user interrupted. Stops the clock on all bookings that are not complete. */
  holdAll(reason: string): number {
    let held = 0;
    for (const job of this.jobs.values()) {
      if (job.state !== "preparing") {
        continue;
      }
      this.stopTimer(job);
      job.preparedMs += this.clock.now() - (job.runningSince ?? this.clock.now());
      job.runningSince = null;
      job.state = "on_hold";
      job.reason = reason;
      this.timers.set(
        job.loadId,
        this.clock.setTimeout(() => this.cancel(job, "No decision came after the interruption."), this.options.holdTimeoutMs),
      );
      this.changed(job);
      held++;
    }
    return held;
  }

  /** The server sent toolCallCancellation. These calls get no response. */
  cancelByCallIds(callIds: readonly string[], reason: string): number {
    let cancelled = 0;
    for (const job of this.jobs.values()) {
      if (!this.isOpen(job) || !job.callIds.some((id) => callIds.includes(id))) {
        continue;
      }
      for (const id of callIds) {
        this.settleWaiter(id, null);
      }
      this.cancel(job, reason);
      cancelled++;
    }
    return cancelled;
  }

  /** The model called cancel_booking. Reverses the booking if it is already complete. */
  cancelLoad(loadId: string, reason: string): BookingResult {
    const id = getLoad(loadId)?.id ?? loadId;
    const job = this.jobs.get(id);
    if (!job || job.state === "cancelled") {
      return { status: "not_found", load_id: id, reason: "There is no active booking for this load." };
    }
    if (job.state === "booked") {
      job.state = "cancelled";
      job.reason = `Reversed: ${reason}`;
      this.changed(job);
      return { status: "reversed", load_id: id, reason: "The booking was complete. It is now reversed." };
    }
    this.cancel(job, reason);
    return { status: "cancelled", load_id: id, reason: "The booking was stopped before it was complete." };
  }

  /** Cancels all bookings that are not complete. Used by the Cancel button. */
  cancelAll(reason: string): number {
    let cancelled = 0;
    for (const job of this.jobs.values()) {
      if (this.isOpen(job)) {
        this.cancel(job, reason);
        cancelled++;
      }
    }
    return cancelled;
  }

  list(): Job[] {
    return [...this.jobs.values()];
  }

  /** Preparation progress from 0 to 1. */
  progress(job: Job): number {
    if (job.state === "booked") {
      return 1;
    }
    const running = job.runningSince === null ? 0 : this.clock.now() - job.runningSince;
    return Math.min(1, (job.preparedMs + running) / this.options.prepareMs);
  }

  private isOpen(job: Job): boolean {
    return job.state === "preparing" || job.state === "on_hold";
  }

  private resume(job: Job): void {
    this.stopTimer(job);
    job.state = "preparing";
    job.reason = undefined;
    job.runningSince = this.clock.now();
    const remaining = Math.max(0, this.options.prepareMs - job.preparedMs);
    this.timers.set(
      job.loadId,
      this.clock.setTimeout(() => this.commit(job), remaining),
    );
    this.changed(job);
  }

  private commit(job: Job): void {
    this.stopTimer(job);
    job.state = "booked";
    job.preparedMs = this.options.prepareMs;
    job.runningSince = null;
    job.confirmation = `BK-${++this.confirmations}`;
    this.settleJob(job, { status: "booked", load_id: job.loadId, confirmation: job.confirmation });
    this.changed(job);
  }

  private cancel(job: Job, reason: string): void {
    this.stopTimer(job);
    if (job.runningSince !== null) {
      job.preparedMs += this.clock.now() - job.runningSince;
      job.runningSince = null;
    }
    job.state = "cancelled";
    job.reason = reason;
    this.settleJob(job, { status: "cancelled", load_id: job.loadId, reason });
    this.changed(job);
  }

  private settleJob(job: Job, result: BookingResult): void {
    for (const id of job.callIds) {
      this.settleWaiter(id, result);
    }
  }

  private settleWaiter(callId: string, result: BookingResult | null): void {
    const waiter = this.waiters.get(callId);
    if (waiter) {
      this.waiters.delete(callId);
      waiter(result);
    }
  }

  private stopTimer(job: Job): void {
    const timer = this.timers.get(job.loadId);
    if (timer !== undefined) {
      this.clock.clearTimeout(timer);
      this.timers.delete(job.loadId);
    }
  }

  private changed(job: Job): void {
    this.options.onChange?.(job);
  }
}
