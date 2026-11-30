import { isIP } from "node:net";
import { readPromptFromFlags } from "@jini-ai/cli";
import { isLoopbackHost } from "@jini-ai/devops/local-dev";
import { ValidationError } from "#src/platform/site-dir/index";

/** HTTP credentials are permitted only for a loopback IP explicitly named by the operator. */
function isExportProtocolAllowed({ url }: { url: URL }, _optional = {}): boolean {
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  return url.protocol === "https:" || Boolean(url.protocol === "http:" && isIP(hostname) && isLoopbackHost({ host: hostname }));
}

/** Match `tovu import`'s origin contract; reject before reading private stdin. */
export function contentExportServer({ server }: { server: string }, _optional = {}): URL {
  let url: URL;
  try { url = new URL(server); }
  catch { throw new ValidationError({ message: "content export: --server must be an admin server origin." }); }
  if (!isExportProtocolAllowed({ url }) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new ValidationError({ message: "content export: use an HTTPS server origin, or HTTP loopback for local development, without credentials or a path." });
  }
  return url;
}

/** Credentials follow the existing stdin-only CLI convention and never become argv. */
export async function contentExportCredential(
  { readRequest }: { readRequest?: () => Promise<string> }, _optional = {},
): Promise<string> {
  const text = await readPromptFromFlags({ flags: { "prompt-file": "-" } }, { maxBytes: 16 * 1024, readStdin: readRequest });
  let raw: unknown;
  try { raw = JSON.parse(String(text)); }
  catch { throw new ValidationError({ message: "content export: stdin must contain one JSON authorization object." }); }
  const authorization = raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>).authorization : undefined;
  if (typeof authorization !== "string" || !/^Bearer [^\s]{1,4096}$/.test(authorization)) {
    throw new ValidationError({ message: "content export: provide a Bearer API-key authorization in stdin JSON." });
  }
  return authorization.slice("Bearer ".length);
}
