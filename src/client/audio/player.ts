/**
 * The playback queue. This is the most important file for barge-in.
 *
 * The Live API sends audio faster than real time. The client puts each chunk
 * in a queue and plays the chunks one after the other. When the user
 * interrupts, the server stops the model, but the audio that is already in
 * this queue continues to play. `flush()` stops it.
 */

export interface PlayHandle {
  stop(): void;
}

/** The audio output. The browser version uses Web Audio. Tests use a fake. */
export interface AudioSink {
  /** The clock of the audio device, in seconds. */
  now(): number;
  /** Plays `samples` at time `when` on the device clock. */
  play(samples: Float32Array, sampleRate: number, when: number): PlayHandle;
}

interface ScheduledChunk {
  handle: PlayHandle;
  start: number;
  end: number;
}

export class PlaybackQueue {
  private chunks: ScheduledChunk[] = [];
  private nextStart = 0;

  constructor(
    private readonly sink: AudioSink,
    private readonly sampleRate: number,
    /** A small delay before the first chunk, so playback has no clicks. */
    private readonly leadSeconds = 0.05,
  ) {}

  /** Adds one chunk to the end of the queue. */
  enqueue(samples: Float32Array): void {
    if (samples.length === 0) {
      return;
    }
    const now = this.sink.now();
    this.chunks = this.chunks.filter((chunk) => chunk.end > now);
    const start = Math.max(this.nextStart, now + this.leadSeconds);
    const end = start + samples.length / this.sampleRate;
    const handle = this.sink.play(samples, this.sampleRate, start);
    this.chunks.push({ handle, start, end });
    this.nextStart = end;
  }

  /** Audio that the client holds but the user did not hear yet, in seconds. */
  bufferedSeconds(): number {
    return Math.max(0, this.nextStart - this.sink.now());
  }

  isPlaying(): boolean {
    return this.bufferedSeconds() > 0;
  }

  /**
   * Stops the sound that plays now and drops all chunks that wait.
   * Call this when the server sends `interrupted`.
   * @returns the seconds of audio that the user did not hear.
   */
  flush(): number {
    const now = this.sink.now();
    let dropped = 0;
    for (const chunk of this.chunks) {
      if (chunk.end > now) {
        dropped += chunk.end - Math.max(chunk.start, now);
        chunk.handle.stop();
      }
    }
    this.chunks = [];
    this.nextStart = 0;
    return dropped;
  }
}

/** Plays chunks through a Web Audio context. */
export class WebAudioSink implements AudioSink {
  constructor(private readonly context: AudioContext) {}

  now(): number {
    return this.context.currentTime;
  }

  play(samples: Float32Array, sampleRate: number, when: number): PlayHandle {
    const buffer = this.context.createBuffer(1, samples.length, sampleRate);
    buffer.getChannelData(0).set(samples);
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.context.destination);
    source.start(when);
    return {
      stop: () => {
        try {
          source.stop();
        } catch {
          // The chunk already stopped.
        }
        source.disconnect();
      },
    };
  }
}
