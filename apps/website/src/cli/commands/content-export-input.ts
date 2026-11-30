import { isIP } from "node:net";
import { readPromptFromFlags } from "@jini-ai/cli";
import { isLoopbackHost } from "@jini-ai/devops/local-dev";
import { ValidationError } from "#src/platform/site-dir/index";
import type { PeerHttpClient } from "@jini-ai/cms/publish/content/peer-transport";
import { createDefaultHttpClient } from "#src/platform/http/client";
import { createPublishContentPeerEgressPolicy } from "#src/platform/http/egress-policies";

type TransferOptions = { operation?: "export" | "import-plan" };

/** Bind the CLI's explicit origin to the existing guarded transport, without redirects. */
export function contentTransferHttpClient({ server }: { server: URL }, _optional = {}): PeerHttpClient {
  return createDefaultHttpClient({ policy: {
    ...createPublishContentPeerEgressPolicy([]),
    allowedSchemes: [server.protocol.slice(0, -1)],
    // This is an operator-invoked CLI, so the explicit loopback origin is its local capability.
    loopbackOriginAllowlist: [server.origin],
  } });
}

/** HTTP credentials are permitted only for a loopback IP explicitly named by the operator. */
function isExportProtocolAllowed({ url }: { url: URL }, _optional = {}): boolean {
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  return url.protocol === "https:" || Boolean(url.protocol === "http:" && isIP(hostname) && isLoopbackHost({ host: hostname }));
}

/** Match `tovu import`'s origin contract; reject before reading private stdin. */
export function contentExportServer({ server }: { server: string }, { operation = "export" }: TransferOptions = {}): URL {
  let url: URL;
  try { url = new URL(server); }
  catch { throw new ValidationError({ message: `content ${operation}: --server must be an admin server origin.` }); }
  if (!isExportProtocolAllowed({ url }) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new ValidationError({ message: `content ${operation}: use an HTTPS server origin, or HTTP loopback for local development, without credentials or a path.` });
  }
  return url;
}

/** Credentials follow the existing stdin-only CLI convention and never become argv. */
export async function contentExportCredential(
  { readRequest }: { readRequest?: () => Promise<string> }, { operation = "export" }: TransferOptions = {},
): Promise<string> {
  const text = await readPromptFromFlags({ flags: { "prompt-file": "-" } }, { maxBytes: 16 * 1024, readStdin: readRequest });
  let raw: unknown;
  try { raw = JSON.parse(String(text)); }
  catch { throw new ValidationError({ message: `content ${operation}: stdin must contain one JSON authorization object.` }); }
  const authorization = raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>).authorization : undefined;
  if (typeof authorization !== "string" || !/^Bearer [^\s]{1,4096}$/.test(authorization)) {
    throw new ValidationError({ message: `content ${operation}: provide a Bearer API-key authorization in stdin JSON.` });
  }
  return authorization.slice("Bearer ".length);
}
