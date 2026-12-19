import { useEffect, useState } from "react";
import { WORKSPACE_ID } from "@jini-ai/admin/shell/lib/admin-http/config";
import { ApiError, requestOnce } from "../../lib/admin-http/request";
import { createAdminToolInvoke } from "../../lib/admin-http/tool-invoke";

type Mode = "open" | "locked";
type Settings = { localAccess: Mode };
const invoke = createAdminToolInvoke({ request: requestOnce, workspaceId: WORKSPACE_ID });

export function LocalAccessSettingsPanel() {
  const [mode, setMode] = useState<Mode>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");

  // Only the owning Desktop can read this setting. Recheck on focus after a change elsewhere.
  useEffect(() => {
    if (busy) return;
    let active = true;
    async function refresh() {
      try {
        const result = await invoke<Settings>({ toolId: "settings.local_access.get", input: {} });
        if (active) setMode(result.localAccess);
      } catch {
        if (active) setMode(undefined);
      }
    }
    if (!mode) void refresh();
    window.addEventListener("focus", refresh);
    return () => {
      active = false;
      window.removeEventListener("focus", refresh);
    };
  }, [busy, mode]);

  async function change({ localAccess }: Settings) {
    setBusy(true);
    setNotice("");
    try {
      const result = await invoke<Settings>({ toolId: "settings.local_access.set", input: { localAccess } });
      setMode(result.localAccess);
    } catch (error) {
      if (error instanceof ApiError && [401, 403].includes(error.status)) setMode(undefined);
      setNotice("Could not confirm the change. Reopen Privacy to check the current mode.");
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    setBusy(true);
    setNotice("");
    try {
      const { url, token } = await requestOnce<{ url: string; token: string }>({
        path: "/local-access/mcp-connection", init: { cache: "no-store" },
      }, { requireJson: true });
      await navigator.clipboard.writeText(JSON.stringify({ url, token }));
      setNotice("Copied the MCP URL and bearer. Keep them private.");
    } catch {
      setNotice("Could not copy the connection. Check the current mode and clipboard permissions.");
    } finally {
      setBusy(false);
    }
  }

  if (!mode) return null;
  return (
    <section className="jini-settings-section" aria-label="Local access">
      <div className="jini-settings-subsection">
        <div className="jini-section-head"><div>
          <h4>Local access</h4>
          <p className="jini-hint"><strong>{mode === "open" ? "Open" : "Locked"}</strong> applies to all sites this Desktop runs. Both modes block foreign browser requests.
            Open lets local browsers reach admin and sign in with their credentials. Locked requires Desktop credentials for admin access and a bearer token for MCP.</p>
        </div></div>
        <div role="group" aria-label="Local access mode" style={{ display: "flex", gap: 8 }}>
          <button type="button" className={mode === "open" ? "jini-button jini-button-primary" : "jini-button"}
            aria-pressed={mode === "open"} disabled={busy || mode === "open"} onClick={() => change({ localAccess: "open" })}>Open</button>
          <button type="button" className={mode === "locked" ? "jini-button jini-button-primary" : "jini-button"}
            aria-pressed={mode === "locked"} disabled={busy || mode === "locked"} onClick={() => change({ localAccess: "locked" })}>Locked</button>
        </div>
        {mode === "locked" && <button type="button" className="jini-button jini-button-ghost" disabled={busy} onClick={copy}>Copy MCP connection</button>}
        <p className="jini-hint" role="status">{notice}</p>
      </div>
    </section>
  );
}
