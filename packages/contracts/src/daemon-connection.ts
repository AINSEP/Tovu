/** Private inherited-IPC grammar between the desktop agent service and the site server; both ends parse with these schemas. Never persisted. */
import { z } from "zod/v3";

// `siteId` is the site's workspace id and stays its data identity inside the scope. It is NOT
// unique: every local site is `workspace-local`. The shared desktop daemon routes scopes by
// `scopeKey` instead, which the desktop derives from the server it launched (never the server's claim).
const scopeKey = z.string().min(1).max(128).optional();
export const daemonSiteRegistration = z.object({
  siteId: z.string().min(1).max(1024), env: z.record(z.string().optional()), token: z.string().min(1), scopeKey,
}).strict();
export type DaemonSiteRegistration = z.infer<typeof daemonSiteRegistration>;
export const localAccessReply = z.object({ localAccess: z.enum(["open", "locked"]) }).strict();
export const localMcpConnection = z.object({ url: z.string().url(), token: z.string().min(1) }).strict();
const idleRequest = z.object({
  operation: z.literal("stopIfIdle"), inspectOnly: z.boolean().optional(), rssQuietMs: z.number().int().nonnegative().optional(),
}).strict();
export type SiteIdleRequest = Omit<z.infer<typeof idleRequest>, "operation">;
export const daemonControlRequest = z.discriminatedUnion("operation", [
  daemonSiteRegistration.extend({ operation: z.literal("register") }),
  z.object({ operation: z.literal("withdraw"), siteId: z.string().min(1), scopeKey }).strict(),
  z.object({ operation: z.literal("ready") }).strict(),
  idleRequest,
  z.object({ operation: z.literal("parking"), pid: z.number().int().positive() }).strict(),
  z.object({ operation: z.literal("unavailable"), pid: z.number().int().positive() }).strict(),
]);
/** Only the owning main and its site have local control. The shared daemon has none. */
export const desktopControlRequest = z.discriminatedUnion("operation", [
  ...daemonControlRequest.options,
  localAccessReply.extend({ operation: z.literal("localAccess.apply") }),
  localAccessReply.extend({ operation: z.literal("localAccess.set") }),
  z.object({ operation: z.literal("localAccess.connection") }).strict(),
]);
/** Only a strict idle result can acknowledge guarded shutdown; invalid replies mean busy. */
export const siteIdleStopReply = z.object({ idle: z.boolean(), activeRuns: z.number().int().nonnegative().optional() }).strict();
export const daemonEndpoint = z.object({ url: z.string().url(), pid: z.number().int().positive() });
export const daemonConnection = daemonEndpoint.extend({ token: z.string().min(1) });
export type AssistantDaemonConnection = Readonly<z.infer<typeof daemonConnection>>;
