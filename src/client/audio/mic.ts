/**
 * Microphone capture. Sends 16-bit PCM at 16 kHz in chunks of about 30 ms,
 * which is the size that the Live API docs recommend (20 to 40 ms).
 */
import { INPUT_SAMPLE_RATE } from "../../shared/constants";
import { floatToPcm16, resampleLinear, rms } from "./pcm";

export interface MicOptions {
  /** Browser echo cancellation. Set to false to show the echo problem with speakers. */
  echoCancellation: boolean;
}

export type MicChunkHandler = (pcm: Int16Array, level: number) => void;

export class Microphone {
  private context: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: AudioWorkletNode | null = null;
  muted = false;

  async start(options: MicOptions, onChunk: MicChunkHandler): Promise<void> {
    await this.stop();
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: options.echoCancellation,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });

    // Chrome converts the microphone to the context rate. Other browsers can
    // refuse 16 kHz, so the code below also resamples when the rates differ.
    this.context = new AudioContext({ sampleRate: INPUT_SAMPLE_RATE });
    await this.context.audioWorklet.addModule("/mic-worklet.js");
    const source = this.context.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(this.context, "mic-capture");
    const contextRate = this.context.sampleRate;

    this.node.port.onmessage = (event: MessageEvent<Float32Array>) => {
      const samples = this.muted ? new Float32Array(event.data.length) : event.data;
      const at16k = resampleLinear(samples, contextRate, INPUT_SAMPLE_RATE);
      onChunk(floatToPcm16(at16k), rms(at16k));
    };
    source.connect(this.node);
  }

  async stop(): Promise<void> {
    this.node?.disconnect();
    this.node = null;
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
    if (this.context) {
      await this.context.close();
      this.context = null;
    }
  }
}
