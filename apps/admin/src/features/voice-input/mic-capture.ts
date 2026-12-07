import type { VoiceInputPort } from "./voice-input-port";

export interface PushToTalkCapture {
  start(): Promise<void>;
  cancel(): Promise<void>;
  stopAndTranscribe(): Promise<string>;
}

/** The speech bridge recognizes one utterance. Only this recorder has access to live audio. */
export function createMicPushToTalkCapture({ voicePort }: { voicePort: VoiceInputPort }, _optional = {}): PushToTalkCapture {
  let stream: MediaStream | undefined;
  let context: AudioContext | undefined;
  let processor: ScriptProcessorNode | undefined;
  const chunks: Float32Array[] = [];
  let cancelled = false;

  // Disconnect and stop the tracks before returning, even if AudioContext.close is still pending.
  function stop(): Promise<void> | undefined {
    const audioContext = context;
    context = undefined;
    stream?.getTracks().forEach((track) => track.stop());
    stream = undefined;
    if (processor) {
      processor.onaudioprocess = null;
      processor.disconnect();
      processor = undefined;
    }
    return audioContext?.close();
  }

  async function cancel() {
    cancelled = true;
    chunks.length = 0;
    await stop();
  }

  async function start() {
    const granted = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (cancelled) {
      // getUserMedia cannot be aborted. A late grant never gets a recording graph.
      granted.getTracks().forEach((track) => track.stop());
      return;
    }
    stream = granted;
    try {
      context = new AudioContext();
      processor = context.createScriptProcessor(4096, 1, 1);
      processor.onaudioprocess = (event) => {
        chunks.push(new Float32Array(event.inputBuffer.getChannelData(0)));
      };
      context.createMediaStreamSource(stream).connect(processor);
      // Chromium only fires the processing callback for a connected graph.
      processor.connect(context.destination);
    } catch (error) {
      await cancel();
      throw error;
    }
  }

  async function stopAndTranscribe() {
    const sampleRate = context?.sampleRate ?? 16000;
    await stop();
    if (cancelled) return "";
    const samples = new Float32Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
    let offset = 0;
    for (const chunk of chunks) {
      samples.set(chunk, offset);
      offset += chunk.length;
    }
    chunks.length = 0;
    return (await voicePort.transcribe({ samples, sampleRate })).text;
  }

  return { start, cancel, stopAndTranscribe };
}
