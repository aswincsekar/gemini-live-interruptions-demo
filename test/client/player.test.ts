import { beforeEach, describe, expect, it } from "vitest";
import { PlaybackQueue, type AudioSink } from "../../src/client/audio/player";

class FakeSink implements AudioSink {
  time = 0;
  played: { when: number; length: number; stopped: boolean }[] = [];
  now(): number {
    return this.time;
  }
  play(samples: Float32Array, _rate: number, when: number) {
    const entry = { when, length: samples.length, stopped: false };
    this.played.push(entry);
    return { stop: () => (entry.stopped = true) };
  }
}

const RATE = 24000;
const second = () => new Float32Array(RATE);

describe("PlaybackQueue", () => {
  let sink: FakeSink;
  let queue: PlaybackQueue;

  beforeEach(() => {
    sink = new FakeSink();
    queue = new PlaybackQueue(sink, RATE, 0);
  });

  it("plays chunks one after the other", () => {
    queue.enqueue(second());
    queue.enqueue(second());
    queue.enqueue(second());
    expect(sink.played.map((p) => p.when)).toEqual([0, 1, 2]);
    expect(queue.bufferedSeconds()).toBe(3);
  });

  it("holds more audio than the user heard when the server sends fast", () => {
    for (let i = 0; i < 5; i++) {
      queue.enqueue(second());
    }
    sink.time = 1.5; // The user heard 1.5 s of 5 s.
    expect(queue.bufferedSeconds()).toBeCloseTo(3.5);
    expect(queue.isPlaying()).toBe(true);
  });

  it("flush stops the sound and reports the audio that the user did not hear", () => {
    for (let i = 0; i < 5; i++) {
      queue.enqueue(second());
    }
    sink.time = 1.5;
    expect(queue.flush()).toBeCloseTo(3.5);
    expect(sink.played.map((p) => p.stopped)).toEqual([false, true, true, true, true]);
    expect(queue.bufferedSeconds()).toBe(0);
    expect(queue.isPlaying()).toBe(false);
  });

  it("starts the next reply immediately after a flush", () => {
    queue.enqueue(second());
    queue.enqueue(second());
    sink.time = 0.5;
    queue.flush();
    queue.enqueue(second());
    expect(sink.played.at(-1)?.when).toBe(0.5);
  });

  it("does not schedule in the past after a pause", () => {
    queue.enqueue(second());
    sink.time = 10;
    queue.enqueue(second());
    expect(sink.played.at(-1)?.when).toBe(10);
    expect(queue.flush()).toBeCloseTo(1);
  });

  it("ignores empty chunks", () => {
    queue.enqueue(new Float32Array(0));
    expect(sink.played.length).toBe(0);
  });
});
