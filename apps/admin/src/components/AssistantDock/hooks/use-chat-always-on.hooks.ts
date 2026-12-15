import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { ChatAlwaysOnPort } from "@jini-ai/chat/react";
import { loadChatAlwaysOn, saveChatAlwaysOn } from "../../../lib/assistant-chats";

// Jini binds the dialog once, outside the active conversation's render.
export const ActiveChatContext = createContext<string | null>(null);

export function useChatAlwaysOn({ open }: { open: boolean },
  { load = loadChatAlwaysOn, save = saveChatAlwaysOn } = {}): ChatAlwaysOnPort | undefined {
  const id = useContext(ActiveChatContext);
  const [setting, setSetting] = useState<{ id: string; on: boolean; locked: boolean }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);

  useEffect(() => {
    if (!open || !id) return;
    const current = ++request.current;
    setSetting(undefined);
    setBusy(true);
    setError(null);
    void load({ id }).then(value => {
      if (current === request.current) setSetting({ id, ...value });
    }, () => {
      if (current === request.current) setError("Could not load Always on. Reopen chat settings to try again.");
    }).finally(() => { if (current === request.current) setBusy(false); });
    return () => { request.current++; };
  }, [id, open, load]);

  if (!id) return undefined;
  const active = setting?.id === id ? setting : undefined;
  return {
    on: active?.on ?? false, locked: active?.locked, busy: busy || !active, error,
    onChange({ on }) {
      if (!open || !active || active.locked || busy) return;
      const current = ++request.current;
      setBusy(true);
      setError(null);
      void save({ id, on }).then(value => {
        if (current === request.current) setSetting({ id, ...value });
      }, () => {
        if (current === request.current) setError("Could not update Always on. Reopen chat settings and try again.");
      }).finally(() => { if (current === request.current) setBusy(false); });
    },
  };
}
