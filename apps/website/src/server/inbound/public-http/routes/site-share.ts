import type { Express, Request, Response } from "express";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { SHARE_DOWNLOAD_HEADERS } from "@jini-ai/devops/backup/site/share-service";
import type { SiteShareRegistry } from "#src/features/site-backup/share-registry";
import { failureReporterOf, reportServerFailure } from "../../shared/failure-recording.js";

type SharePorts = { registry?: SiteShareRegistry; reporter?: Pick<ErrorReporter, "record"> };

function failTransfer(
  { error, res, ports, secrets }: { error: unknown; res: Response; ports: SharePorts; secrets: readonly string[] },
  _optional = {},
): void {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  // Express sendFile signals a peer cancellation separately from storage and read errors.
  if (code === "ECONNABORTED" || code === "ECONNRESET") return;
  const { errorId } = reportServerFailure({ error, operation: "public.share.transfer" }, {
    reporter: ports.reporter ?? failureReporterOf({ res }), exactSecrets: secrets,
  });
  if (res.headersSent || res.destroyed) { res.destroy(); return; }
  res.removeHeader("Content-Disposition");
  res.status(500).type("text/plain").send(`The shared file could not be downloaded. Try again or report this error ID: ${errorId}`);
}

async function serveShare({ req, res, ports }: { req: Request; res: Response; ports: SharePorts }, _optional = {}): Promise<void> {
  res.set({ ...SHARE_DOWNLOAD_HEADERS });
  const { registry } = ports;
  if (!registry) { res.sendStatus(404); return; }
  const token = String(req.params.token), file = String(req.params.file);
  const secrets = [token, file, registry.directory];
  const row = await Promise.resolve().then(() => registry.findToken({ token, file })).catch(error => {
    // Lookup failures are indistinguishable from unknown tokens on the wire.
    reportServerFailure({ error, operation: "public.share.lookup" }, {
      reporter: ports.reporter ?? failureReporterOf({ res }), exactSecrets: secrets,
    });
    return null;
  });
  if (!row || (row.storage?.provider !== undefined && row.storage.provider !== "tovu-server")) { res.sendStatus(404); return; }
  if (res.destroyed) return;
  const archive = `${row.shareId}.tovu.zip`;
  const transferSecrets = [...secrets, row.file, archive];
  try {
    res.set("Content-Disposition", `attachment; filename="${row.file}"`);
    res.sendFile(archive, { root: registry.directory, cacheControl: false, lastModified: false, acceptRanges: false, dotfiles: "deny" }, error => {
      if (error) failTransfer({ error, res, ports, secrets: transferSecrets });
    });
  } catch (error) {
    failTransfer({ error, res, ports, secrets: transferSecrets });
  }
}

/** Bearer links terminate before normal request tracking and visitor analytics. */
export function registerPublicShareRoutes(
  { app, registry }: { app: Express; registry?: SiteShareRegistry },
  { reporter }: Pick<SharePorts, "reporter"> = {},
): void {
  const ports = { registry, reporter };
  app.get("/_share/:token/:file", (req, res) => {
    void serveShare({ req, res, ports });
  });
  app.use("/_share", (_req, res) => { res.set({ ...SHARE_DOWNLOAD_HEADERS }).sendStatus(404); });
}
