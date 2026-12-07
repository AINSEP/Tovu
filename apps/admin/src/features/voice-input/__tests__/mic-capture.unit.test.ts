import { afterEach, describe, expect, it, vi } from "vitest";

import { createMicPushToTalkCapture } from "../mic-capture";

function fakeMicrophone() {
  type Frame = { inputBuffer: { getChannelData: () => Float32Array } };
  const stopTrack = vi.fn();
  const stream = { getTracks: () => [{ stop: stopTrack }] };
  let grant!: (value: typeof stream) => void;
  const pending = new Promise<typeof stream>((resolve) => { grant = resolve; });
  const processor = {
    onaudioprocess: null as ((frame: Frame) => void) | null,
    connect: vi.fn(),
    disconnect: vi.fn(),
  };
  const openGraph = vi.fn(() => processor);
  const close = vi.fn(async () => {});
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: () => pending } });
  vi.stubGlobal("AudioContext", class {
    sampleRate = 16_000;
    destination = {};
    createScriptProcessor = openGraph;
    createMediaStreamSource = () => ({ connect: vi.fn() });
    close = close;
  });
  const transcribe = vi.fn(async () => ({ text: "hello", elapsedMs: 0 }));
  const capture = createMicPushToTalkCapture({ voicePort: { isAvailable: async () => ({ available: true }), transcribe } });
  return { capture, grant: () => grant(stream), stopTrack, processor, openGraph, close, transcribe };
}

afterEach(() => vi.unstubAllGlobals());

describe("microphone capture", () => {
  it("stops a late grant without opening an audio graph after cancel", async () => {
    const mic = fakeMicrophone();
    const start = mic.capture.start();
    await mic.capture.cancel();
    mic.grant();
    await start;

    expect(mic.stopTrack).toHaveBeenCalledTimes(1);
    expect(mic.openGraph).not.toHaveBeenCalled();
    expect(mic.transcribe).not.toHaveBeenCalled();
  });

  it("stops a late grant without opening an audio graph after stop", async () => {
    const mic = fakeMicrophone();
    const start = mic.capture.start();
    const text = await mic.capture.stopAndTranscribe();
    mic.grant();
    await start;

    expect(text).toBe("");
    expect(mic.stopTrack).toHaveBeenCalledTimes(1);
    expect(mic.openGraph).not.toHaveBeenCalled();
    expect(mic.transcribe).not.toHaveBeenCalled();
  });

  it("disconnects immediately and ignores any queued audio frames after stop", async () => {
    const mic = fakeMicrophone();
    const start = mic.capture.start();
    mic.grant();
    await start;
    const onFrame = mic.processor.onaudioprocess!;
    onFrame({ inputBuffer: { getChannelData: () => new Float32Array([0.25]) } });

    const result = mic.capture.stopAndTranscribe();
    expect(mic.stopTrack).toHaveBeenCalledTimes(1);
    expect(mic.processor.disconnect).toHaveBeenCalledTimes(1);
    expect(mic.processor.onaudioprocess).toBeNull();
    onFrame({ inputBuffer: { getChannelData: () => new Float32Array([0.75]) } });

    await expect(result).resolves.toBe("hello");
    expect(mic.close).toHaveBeenCalledTimes(1);
    expect(mic.transcribe).toHaveBeenCalledExactlyOnceWith({ samples: new Float32Array([0.25]), sampleRate: 16_000 });
  });
});
