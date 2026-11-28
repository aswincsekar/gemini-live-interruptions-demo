import { describe, expect, it } from "vitest";
import { base64ToPcm16, floatToPcm16, pcm16ToBase64, pcm16ToFloat, resampleLinear, rms } from "../../src/client/audio/pcm";

describe("pcm", () => {
  it("converts float samples to 16-bit PCM and limits the range", () => {
    expect([...floatToPcm16(new Float32Array([0, 1, -1, 2, -2, 0.5]))]).toEqual([0, 32767, -32768, 32767, -32768, 16384]);
  });

  it("keeps the samples through base64", () => {
    const pcm = new Int16Array([0, 1, -1, 32767, -32768, 1234]);
    expect([...base64ToPcm16(pcm16ToBase64(pcm))]).toEqual([...pcm]);
  });

  it("writes little-endian bytes", () => {
    expect(atob(pcm16ToBase64(new Int16Array([0x0102]))).charCodeAt(0)).toBe(0x02);
  });

  it("ignores an odd last byte", () => {
    expect(base64ToPcm16(btoa("\x01\x00\x02")).length).toBe(1);
  });

  it("converts PCM to float", () => {
    const out = pcm16ToFloat(new Int16Array([0, 16384, -32768]));
    expect([...out]).toEqual([0, 0.5, -1]);
  });

  it("changes the sample rate", () => {
    const input = new Float32Array(480).fill(0.25);
    const out = resampleLinear(input, 48000, 16000);
    expect(out.length).toBe(160);
    expect(out[80]).toBeCloseTo(0.25);
    expect(resampleLinear(input, 16000, 16000)).toBe(input);
  });

  it("measures the level", () => {
    expect(rms(new Float32Array([0.5, -0.5, 0.5, -0.5]))).toBeCloseTo(0.5);
    expect(rms(new Float32Array(0))).toBe(0);
  });
});
