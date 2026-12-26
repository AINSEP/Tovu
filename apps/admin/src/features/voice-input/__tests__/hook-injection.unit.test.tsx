import { JiniChatProvider, type useT } from "@jini-ai/chat/react";
import type { ChatTransport } from "@jini-ai/chat";
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PushToTalkMicButton } from "../PushToTalkMicButton";
import type { VoiceInputPort } from "../voice-input-port";

/** @file The mic button's copy goes through the translator, injected or from the chat provider. */

afterEach(cleanup);

/** A translator that is visibly not the key, so an assertion proves the injected hook ran. */
const useQuotingT: typeof useT = () => (key) => `«${key}»`;

const FR: Record<string, string> = { "Hold to talk": "Maintenir pour parler" };

const port: VoiceInputPort = { isAvailable: async () => ({ available: true }), transcribe: async () => ({ text: "", elapsedMs: 0 }) };
const createSource = (bridge: VoiceInputPort) => ({
  isAvailable: () => bridge.isAvailable(),
  createCapture: () => ({ start: async () => {}, cancel: async () => {}, stopAndTranscribe: async () => ({ text: "", elapsedMs: 0 }) }),
});

/** The real chat provider with a French adapter; the mic does not read the transport, so a bare object stands in for it. */
function inFrench(children: ReactNode) {
  const i18n = { locale: "fr", t: (key: string) => FR[key] ?? key };
  return <JiniChatProvider transport={{} as ChatTransport} i18n={i18n}>{children}</JiniChatProvider>;
}

describe("PushToTalkMicButton copy", () => {
  it("renders the label through the injected translator", async () => {
    render(<PushToTalkMicButton voicePort={port} createSource={createSource} onTranscript={vi.fn()} useTHook={useQuotingT} />);
    expect(await screen.findByRole("button", { name: "«Hold to talk»" })).toBeInTheDocument();
  });

  it("renders the translated label from the real provider, not the key", async () => {
    render(inFrench(<PushToTalkMicButton voicePort={port} createSource={createSource} onTranscript={vi.fn()} />));
    expect(await screen.findByRole("button", { name: "Maintenir pour parler" })).toBeInTheDocument();
  });
});
