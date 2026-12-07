import { JiniChatProvider, type useT } from "@jini-ai/chat/react";
import type { ChatTransport } from "@jini-ai/chat";
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PushToTalkMicButton } from "../PushToTalkMicButton";
import type { useSpaceHoldToTalk } from "../hooks/use-space-hold-to-talk.hooks";

/** @file Each voice-input component receives every hook it calls as a prop defaulted to the real hook. */

afterEach(cleanup);

/** A translator that is visibly not the key, so an assertion proves the injected hook ran. */
const useQuotingT: typeof useT = () => (key) => `«${key}»`;

const FR: Record<string, string> = { "Hold to talk": "Maintenir pour parler" };

/** The real chat provider with a French adapter; the mic does not read the transport, so a bare object stands in for it. */
function inFrench(children: ReactNode) {
  const i18n = { locale: "fr", t: (key: string) => FR[key] ?? key };
  return <JiniChatProvider transport={{} as ChatTransport} i18n={i18n}>{children}</JiniChatProvider>;
}

describe("PushToTalkMicButton hooks", () => {
  const view = { className: "jini-push-to-talk", disabled: false, isRecording: false, label: "Hold to talk", ariaLive: "polite" } as const;
  const talk = { available: true as const, unavailableReason: undefined, indicator: { label: "Hold to talk", ariaLive: "polite" as const, isRecording: false }, startHold: vi.fn(() => true), endHold: vi.fn() };

  it("renders the view and translator supplied through the injected hooks", () => {
    const useSpaceHoldToTalkHook = vi.fn<typeof useSpaceHoldToTalk>();
    render(
      <PushToTalkMicButton
        voicePort={null}
        onTranscript={vi.fn()}
        useTHook={useQuotingT}
        usePushToTalkHook={() => talk}
        useMicButtonViewHook={() => view}
        useSpaceHoldToTalkHook={useSpaceHoldToTalkHook}
      />,
    );
    expect(screen.getByRole("button", { name: "«Hold to talk»" })).toBeInTheDocument();
    const [bindings] = useSpaceHoldToTalkHook.mock.calls[0];
    expect(bindings.enabled).toBe(true);
    bindings.onEngage();
    bindings.onRelease();
    expect(talk.startHold).toHaveBeenCalledTimes(1);
    expect(talk.endHold).toHaveBeenCalledTimes(1);
  });

  it("renders the translated label from the real provider, not the key", () => {
    render(
      inFrench(
        <PushToTalkMicButton voicePort={null} onTranscript={vi.fn()} usePushToTalkHook={() => talk} useMicButtonViewHook={() => view} useSpaceHoldToTalkHook={vi.fn()} />,
      ),
    );
    expect(screen.getByRole("button", { name: "Maintenir pour parler" })).toBeInTheDocument();
  });
});
