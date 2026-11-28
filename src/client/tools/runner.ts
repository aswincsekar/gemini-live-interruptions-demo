/**
 * Runs the tool calls that the model sends and returns the results.
 *
 * The Live API does not run tools. The client gets a `toolCall`, does the
 * work, and sends a `FunctionResponse` with the same call ID.
 */
import type { FunctionCall, FunctionResponse } from "@google/genai";
import type { BookingDesk } from "./booking";
import { findLoadsResult } from "./loads";

export interface ToolRunnerDeps {
  desk: BookingDesk;
  /** Sends function responses to the Live API session. */
  send(responses: FunctionResponse[]): void;
  log(kind: "tool" | "cancel" | "warn", text: string): void;
  /** If true, a user interruption puts bookings on hold. */
  holdOnInterrupt(): boolean;
  /** The delay of the fast lookup tool. Tests set it to 0. */
  lookupDelayMs?: number;
  wait?: (ms: number) => Promise<void>;
}

export class ToolRunner {
  /** Call IDs that the server cancelled. These calls get no response. */
  private readonly cancelledCalls = new Set<string>();

  constructor(private readonly deps: ToolRunnerDeps) {}

  async handleToolCall(calls: readonly FunctionCall[]): Promise<void> {
    await Promise.all(calls.map((call) => this.run(call)));
  }

  /** The server cancelled these calls because the user interrupted. */
  handleCancellation(ids: readonly string[]): void {
    for (const id of ids) {
      this.cancelledCalls.add(id);
    }
    const stopped = this.deps.desk.cancelByCallIds(ids, "The server cancelled the tool call.");
    this.deps.log("cancel", `toolCallCancellation for ${ids.join(", ")}. Bookings stopped: ${stopped}.`);
  }

  /** The server sent `interrupted`. */
  onUserInterrupted(): void {
    if (!this.deps.holdOnInterrupt()) {
      return;
    }
    const held = this.deps.desk.holdAll("The user interrupted. Waiting for a decision.");
    if (held > 0) {
      this.deps.log("cancel", `Booking on hold: the user interrupted before it was complete.`);
    }
  }

  private async run(call: FunctionCall): Promise<void> {
    const id = call.id ?? "";
    const name = call.name ?? "";
    const args = call.args ?? {};
    this.deps.log("tool", `toolCall ${name}(${JSON.stringify(args)}) id=${id}`);

    let output: unknown;
    switch (name) {
      case "find_loads": {
        await (this.deps.wait ?? defaultWait)(this.deps.lookupDelayMs ?? 400);
        output = findLoadsResult(args);
        break;
      }
      case "book_load": {
        const result = await this.deps.desk.book(id, String(args.load_id ?? ""));
        if (result === null) {
          return; // The server cancelled this call.
        }
        output = result;
        break;
      }
      case "cancel_booking": {
        output = this.deps.desk.cancelLoad(String(args.load_id ?? ""), "The driver asked to cancel.");
        break;
      }
      default: {
        output = { error: `Unknown tool: ${name}` };
      }
    }

    if (this.cancelledCalls.has(id)) {
      this.deps.log("warn", `No response sent for ${name} id=${id}: the server cancelled it.`);
      return;
    }
    this.deps.send([{ id, name, response: { output } }]);
    this.deps.log("tool", `toolResponse ${name} id=${id} -> ${JSON.stringify(output).slice(0, 140)}`);
  }
}

function defaultWait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
