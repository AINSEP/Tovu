import type { Page } from "@playwright/test";
import { expect, test } from "./_fixtures.js";
import { createAdminChatDriver } from "../support/admin-chat-driver.js";

const HOLD_WINDOW_MS = 600; // Past the 450 ms hold threshold.

type FakeMic = {
  starts: number;
  stops: number;
  frames: number;
  transcribed: number[][];
  emit: (sample: number) => boolean;
  finishTranscript: () => void;
};
type FakeMicWindow = Window & { __fakeMic: FakeMic };

/** Fake the Electron speech bridge and the hardware boundary, not the chat or voice hooks. */
function installFakeMic() {
  if (window.top !== window) return;
  type Frame = { inputBuffer: { getChannelData: () => Float32Array } };
  let live = false;
  let connected = false;
  let finish = () => {};
  const processor = {
    onaudioprocess: null as ((frame: Frame) => void) | null,
    connect: () => { connected = true; },
    disconnect: () => { connected = false; },
  };
  const fakeMic: FakeMic = {
    starts: 0,
    stops: 0,
    frames: 0,
    transcribed: [],
    emit(sample) {
      if (!live || !connected || !processor.onaudioprocess) return false;
      fakeMic.frames++;
      processor.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array([sample]) } });
      return true;
    },
    finishTranscript: () => finish(),
  };

  Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
    value: async () => {
      fakeMic.starts++;
      live = true;
      // The speech bridge transcribes PCM. Stopping capture belongs to this media track.
      return { getTracks: () => [{ stop: () => { fakeMic.stops++; live = false; } }] };
    },
  });
  Object.defineProperty(window, "AudioContext", {
    value: class {
      sampleRate = 16000;
      destination = {};
      createScriptProcessor() { return processor; }
      createMediaStreamSource() { return { connect() {} }; }
      async close() {}
    },
  });
  Object.defineProperty(window, "tovuVoice", {
    value: {
      isAvailable: async () => ({ available: true }),
      transcribe: ({ samples }: { samples: Float32Array }) => {
        fakeMic.transcribed.push(Array.from(samples));
        return new Promise((resolve) => {
          finish = () => resolve({ text: "hello", elapsedMs: 0 });
        });
      },
    },
  });
  Object.defineProperty(window, "__fakeMic", { value: fakeMic });
}

async function openVoiceComposer({ page }: { page: Page }) {
  await page.clock.install();
  await page.addInitScript(installFakeMic);
  const chat = createAdminChatDriver({ page }, { adminPath: "/admin/posts" });
  await chat.open({ navigate: true });
  const mic = chat.ui.root.getByRole("button", { name: "Hold to talk", exact: true });
  await expect(mic).toBeEnabled();
  await chat.ui.composer.fill("");
  await chat.ui.composer.focus();
  return { chat, mic, composer: chat.ui.composer };
}

test("hold Space records only until release and inserts hello without sending", async ({ page }) => {
  const sendRequests: string[] = [];
  await page.route(
    (url) => /^\/api\/(?:runs(?:\/[^/]+\/messages)?|admin\/v1\/assistant\/byok-turn|assistant\/chats\/[^/]+\/messages)$/.test(url.pathname),
    async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      sendRequests.push(route.request().url());
      await route.abort();
    },
  );

  const { chat, composer } = await openVoiceComposer({ page });
  const before = await chat.transcript();
  expect(await page.evaluate(() => (window as FakeMicWindow).__fakeMic.emit(0.5))).toBe(false);

  await page.keyboard.down("Space");
  await page.clock.runFor(HOLD_WINDOW_MS);
  await expect(chat.ui.root.getByRole("button", { name: "Recording — release to insert" })).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => (window as FakeMicWindow).__fakeMic.emit(0.25))).toBe(true);

  await page.keyboard.up("Space");
  const afterRelease = await page.evaluate(() => {
    const mic = (window as FakeMicWindow).__fakeMic;
    return { captured: mic.emit(0.75), stops: mic.stops, frames: mic.frames };
  });
  expect(afterRelease).toEqual({ captured: false, stops: 1, frames: 1 });
  await expect.poll(() => page.evaluate(() => (window as FakeMicWindow).__fakeMic.transcribed)).toEqual([[0.25]]);
  // Transcription hasn't resolved yet. The mic is already off and a new audio frame is ignored.
  await expect(composer).toHaveValue(" ");
  await page.evaluate(() => (window as FakeMicWindow).__fakeMic.finishTranscript());
  await expect(composer).toHaveValue("hello");
  await page.clock.runFor(HOLD_WINDOW_MS);
  expect(await chat.transcript()).toEqual(before);
  expect(sendRequests).toEqual([]);
});

test("tapping Space types a normal space without starting capture", async ({ page }) => {
  const { composer, mic } = await openVoiceComposer({ page });
  await page.keyboard.press("Space");
  await page.clock.runFor(HOLD_WINDOW_MS);
  await expect(composer).toHaveValue(" ");
  await expect(mic).toHaveAttribute("aria-pressed", "false");
  expect(await page.evaluate(() => (window as FakeMicWindow).__fakeMic.starts)).toBe(0);
});

for (const draft of ["draft", " "]) {
  test(`holding Space on draft ${JSON.stringify(draft)} does not arm voice`, async ({ page }) => {
    const { composer, mic } = await openVoiceComposer({ page });
    await composer.fill(draft);
    await composer.press("End");
    await page.keyboard.down("Space");
    await page.clock.runFor(HOLD_WINDOW_MS);
    await expect(mic).toHaveAttribute("aria-pressed", "false");
    await page.keyboard.up("Space");
    await expect(composer).toHaveValue(draft + " ");
    expect(await page.evaluate(() => (window as FakeMicWindow).__fakeMic.starts)).toBe(0);
  });
}

test("holding Space during IME composition does not arm voice", async ({ page }) => {
  const { composer, mic } = await openVoiceComposer({ page });
  await composer.dispatchEvent("compositionstart");
  await composer.dispatchEvent("keydown", { key: " ", code: "Space", isComposing: true });
  await page.clock.runFor(HOLD_WINDOW_MS);
  await expect(mic).toHaveAttribute("aria-pressed", "false");
  await composer.dispatchEvent("keyup", { key: " ", code: "Space", isComposing: true });
  await composer.dispatchEvent("compositionend");
  expect(await page.evaluate(() => (window as FakeMicWindow).__fakeMic.starts)).toBe(0);
});
