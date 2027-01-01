import type { Page } from "@playwright/test";
import { expect, test as base } from "./_fixtures.js";
import { startFakeModelServer } from "@jini-ai/agent-runtime/eval/fake-model";
import { createAdminChatDriver } from "../support/admin-chat-driver.js";
import { configureScriptedByok, requestApi } from "../support/release-0113-fixtures.js";

// Use the same ready BYOK setup as the scripted assistant journeys. The real dock
// reads these settings, with no dependency on a CLI or daemon on the CI runner.
const test = base.extend<{ scriptedByok: void }>({
  scriptedByok: [async ({ request }, use) => {
    const fake = await startFakeModelServer({ protocol: "anthropic" });
    try {
      const restore = await configureScriptedByok({ api: requestApi({ request }), fake });
      try {
        await use();
      } finally {
        await restore();
      }
    } finally {
      await fake.close();
    }
  }, { auto: true }],
});

const HOLD_WINDOW_MS = 600; // Past the 450 ms hold threshold.

type FakeMic = {
  starts: number;
  stops: number;
  emit: (sample: number) => boolean;
  finishTranscript: (text?: string) => boolean;
};
declare global {
  interface Window {
    __fakeMic: FakeMic;
  }
}

/** Fake the Electron speech bridge and the hardware boundary, not the chat or voice hooks. */
function installFakeMic() {
  if (window.top !== window) return;
  type Frame = { inputBuffer: { getChannelData: () => Float32Array } };
  let live = false;
  let connected = false;
  let finish: ((text: string) => void) | undefined;
  const processor = {
    onaudioprocess: null as ((frame: Frame) => void) | null,
    connect: () => { connected = true; },
    disconnect: () => { connected = false; },
  };
  const fakeMic: FakeMic = {
    starts: 0,
    stops: 0,
    emit(sample) {
      if (!live || !connected || !processor.onaudioprocess) return false;
      processor.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array([sample]) } });
      return true;
    },
    finishTranscript(text = "hello") {
      if (!finish) return false;
      const complete = finish;
      finish = undefined;
      complete(text);
      return true;
    },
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
      transcribe: () => new Promise((resolve) => {
        finish = (text) => resolve({ text, elapsedMs: 0 });
      }),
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
  await expect(chat.ui.composer, "configured BYOK makes the real assistant composer editable").toBeEditable();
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
  expect(await page.evaluate(() => window.__fakeMic.emit(0.5))).toBe(false);

  await page.keyboard.down("Space");
  await page.clock.runFor(HOLD_WINDOW_MS);
  await expect(chat.ui.root.getByRole("button", { name: "Recording — release to insert" })).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => window.__fakeMic.emit(0.25))).toBe(true);

  await page.keyboard.up("Space");
  const afterRelease = await page.evaluate(() => {
    const mic = window.__fakeMic;
    return { captured: mic.emit(0.75), stops: mic.stops };
  });
  expect(afterRelease).toEqual({ captured: false, stops: 1 });
  // Transcription hasn't resolved yet. The mic is already off and a new audio frame is ignored.
  await expect(composer).toHaveValue("");
  await expect.poll(() => page.evaluate(() => window.__fakeMic.finishTranscript())).toBe(true);
  await expect(composer).toHaveValue("hello");
  await page.clock.runFor(HOLD_WINDOW_MS);
  expect(await chat.transcript()).toEqual(before);
  expect(sendRequests).toEqual([]);
});

test("an empty transcription leaves the draft empty so the next hold can insert hello", async ({ page }) => {
  const { chat, composer, mic } = await openVoiceComposer({ page });
  const recording = chat.ui.root.getByRole("button", { name: "Recording — release to insert" });

  await page.keyboard.down("Space");
  await page.clock.runFor(HOLD_WINDOW_MS);
  await expect(recording).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.up("Space");
  await expect.poll(() => page.evaluate(() => window.__fakeMic.finishTranscript(""))).toBe(true);
  await expect(mic).toHaveAttribute("aria-pressed", "false");
  await expect(composer).toHaveValue("");

  await page.keyboard.down("Space");
  await page.clock.runFor(HOLD_WINDOW_MS);
  await expect(recording).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.up("Space");
  await expect.poll(() => page.evaluate(() => window.__fakeMic.finishTranscript())).toBe(true);
  await expect(composer).toHaveValue("hello");
});

test("tapping Space types a normal space without starting capture", async ({ page }) => {
  const { composer, mic } = await openVoiceComposer({ page });
  await page.keyboard.press("Space");
  await page.clock.runFor(HOLD_WINDOW_MS);
  await expect(composer).toHaveValue(" ");
  await expect(mic).toHaveAttribute("aria-pressed", "false");
  expect(await page.evaluate(() => window.__fakeMic.starts)).toBe(0);
});

// A hold arms on any draft: the space the keydown typed is taken back out when the hold engages.
for (const draft of ["draft", " "]) {
  test(`holding Space on draft ${JSON.stringify(draft)} records and keeps the draft`, async ({ page }) => {
    const { chat, composer, mic } = await openVoiceComposer({ page });
    await composer.fill(draft);
    await composer.press("End");
    await page.keyboard.down("Space");
    await page.clock.runFor(HOLD_WINDOW_MS);
    await expect(chat.ui.root.getByRole("button", { name: "Recording — release to insert" })).toHaveAttribute("aria-pressed", "true");
    await expect(composer).toHaveValue(draft);
    await page.keyboard.up("Space");
    await expect.poll(() => page.evaluate(() => window.__fakeMic.finishTranscript(""))).toBe(true);
    await expect(mic).toHaveAttribute("aria-pressed", "false");
    await expect(composer).toHaveValue(draft);
    expect(await page.evaluate(() => window.__fakeMic.starts)).toBe(1);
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
  expect(await page.evaluate(() => window.__fakeMic.starts)).toBe(0);
});
