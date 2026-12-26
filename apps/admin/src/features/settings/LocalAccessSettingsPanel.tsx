import { useEffect, useState } from "react";
import { createDictionaryTranslator } from "@jini-ai/core/text";
import { useAdminLocale } from "@/hooks/use-admin-locale.hooks";
import { WORKSPACE_ID } from "@jini-ai/admin/shell/lib/admin-http/config";
import { ApiError, describeApiError, requestOnce } from "../../lib/admin-http/request";
import { createAdminToolInvoke } from "../../lib/admin-http/tool-invoke";

type Mode = "open" | "locked";
type Settings = { localAccess: Mode };
const invoke = createAdminToolInvoke({ request: requestOnce, workspaceId: WORKSPACE_ID });

const translate = createDictionaryTranslator({ featureDictionary: {
  es: {
    "Local access": "Acceso local",
    "Local access mode": "Modo de acceso local",
    "Open": "Abierto",
    "Locked": "Bloqueado",
    "This mode applies to all sites this Desktop runs. Both modes block foreign browser requests.": "Este modo se aplica a todos los sitios que ejecuta esta aplicación de escritorio. Ambos modos bloquean las solicitudes de navegadores externos.",
    "Open trusts local clients on this computer. Locked requires Desktop credentials for admin access and a bearer token for MCP.": "El modo abierto confía en los clientes locales de este equipo. El modo bloqueado requiere las credenciales de la aplicación de escritorio para el acceso de administración y un token de portador para MCP.",
    "Copy MCP connection": "Copiar conexión MCP",
    "Could not confirm the change. Reopen Privacy to check the current mode.": "No se pudo confirmar el cambio. Vuelve a abrir Privacidad para comprobar el modo actual.",
    "Copied the MCP URL and bearer. Keep them private.": "Se copiaron la URL y el token de MCP. Mantenlos en privado.",
    "Could not copy the connection. Check the current mode and clipboard permissions.": "No se pudo copiar la conexión. Comprueba el modo actual y los permisos del portapapeles.",
  },
} });

function isAccessRefused({ error }: { error: unknown }): boolean {
  return error instanceof ApiError && [401, 403].includes(error.status);
}

export function LocalAccessSettingsPanel({ useAdminLocaleHook = useAdminLocale }: { useAdminLocaleHook?: typeof useAdminLocale } = {}) {
  const locale = useAdminLocaleHook();
  const t = (key: string) => translate({ locale, key });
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
      } catch (error) {
        if (!active) return;
        setMode(undefined);
        // A shell without access keeps this section hidden. Unexpected failures need diagnostics.
        if (!isAccessRefused({ error })) console.warn(describeApiError({
          e: error, fallback: "Could not read the local access mode.",
        }, { includeCode: true }));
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
      const detail = describeApiError({
        e: error, fallback: "Could not confirm the change. Reopen Privacy to check the current mode.",
      }, { includeCode: true });
      if (isAccessRefused({ error })) {
        setMode(undefined);
        console.warn(detail);
      }
      setNotice(detail);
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
    } catch (error) {
      setNotice(describeApiError({
        e: error, fallback: "Could not copy the connection. Check the current mode and clipboard permissions.",
      }, { includeCode: true }));
    } finally {
      setBusy(false);
    }
  }

  if (!mode) return null;
  return (
    <section className="jini-settings-section" aria-label={t("Local access")}>
      <div className="jini-settings-subsection">
        <div className="jini-section-head"><div>
          <h4>{t("Local access")}</h4>
          <p className="jini-hint">
            <strong>{mode === "open" ? t("Open") : t("Locked")}</strong>{" "}
            {t("This mode applies to all sites this Desktop runs. Both modes block foreign browser requests.")}{" "}
            {t("Open trusts local clients on this computer. Locked requires Desktop credentials for admin access and a bearer token for MCP.")}
          </p>
        </div></div>
        <div role="group" aria-label={t("Local access mode")} style={{ display: "flex", gap: 8 }}>
          <button type="button" className={mode === "open" ? "jini-button jini-button-primary" : "jini-button"}
            aria-pressed={mode === "open"} disabled={busy || mode === "open"} onClick={() => change({ localAccess: "open" })}>{t("Open")}</button>
          <button type="button" className={mode === "locked" ? "jini-button jini-button-primary" : "jini-button"}
            aria-pressed={mode === "locked"} disabled={busy || mode === "locked"} onClick={() => change({ localAccess: "locked" })}>{t("Locked")}</button>
        </div>
        {mode === "locked" && <button type="button" className="jini-button jini-button-ghost" disabled={busy} onClick={copy}>{t("Copy MCP connection")}</button>}
        <p className="jini-hint" role="status">{notice ? t(notice) : ""}</p>
      </div>
    </section>
  );
}
