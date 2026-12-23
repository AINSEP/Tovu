/** S3 trusted sites-home bridge. The CLI owns persistence; main owns dialogs, files and scheduling.
 * Shared keys are project references: nothing here copies a key into a site or opens an owner store.
 */
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { describeErrorForLog } from '@jini-ai/core/model-facing-tool-errors';
import { createKeyedSerializer } from '@jini-ai/sidecar/supervisor';
import { ownerStoreFailure } from './owner-store-cli.ts';
import { OWNER_STORE_CHANNELS, type LegacyImportReport, type LegacyImportSource, type OwnerStoreAction,
  type OwnerStoreCliFields, type OwnerStoreReply, type SharedOAuthDisconnectReport } from './contracts/owner-store.ts';

type OwnerStoreRun = <A extends OwnerStoreAction>(input: {
  action: A; fields: OwnerStoreCliFields[A];
}, options?: {}) => Promise<OwnerStoreReply<A>>;
interface OwnerStorePorts {
  run: OwnerStoreRun;
  reporter?: Pick<ErrorReporter, "record">;
  /** Native open dialog for a legacy backup; never a renderer-supplied path. */
  pickBackup: () => Promise<string | null>;
  /** Native confirmation listing the dry run; true imports. */
  confirmImport: (input: { report: LegacyImportReport }) => Promise<boolean>;
  confirmDisconnect?: (input: { report: SharedOAuthDisconnectReport }) => Promise<boolean>;
}
interface OwnerStoreEvent { senderFrame: { url: string; parent: unknown } | null }
type Serialize = <T>(required: { work: () => Promise<T> }, options?: {}) => Promise<T>;
interface OwnerStoreController {
  execute: (input: { action: OwnerStoreAction; input: unknown }, options?: {}) => Promise<OwnerStoreReply>;
}

const INVALID_REQUEST = 'Invalid shared-key request.';
class InvalidOwnerRequest extends Error {}

/** Small strict outer request: destination paths/profile/unknown fields cannot become CLI options.
 * @throws A fixed error for invalid input; no submitted values are interpolated.
 * @complexity O(request bytes), capped at 64 KiB before spawning.
 */
function requestInput({ action, input }: { action: OwnerStoreAction; input: unknown }, _options = {}): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new InvalidOwnerRequest(INVALID_REQUEST);
  const fields: Record<OwnerStoreAction, readonly string[]> = { status: [], list: ['store'], put: ['entry', 'store'], delete: ['id', 'expectedRevision'],
    disconnect: ['id', 'expectedRevision'],
    import: ['source', 'passphrase'] };
  if (Object.keys(input).some(field => !fields[action].includes(field))) throw new InvalidOwnerRequest(INVALID_REQUEST);
  if ('store' in input && input.store !== 'project') throw new InvalidOwnerRequest(INVALID_REQUEST);
  if (Buffer.byteLength(JSON.stringify(input)) > 64 * 1024) throw new InvalidOwnerRequest(INVALID_REQUEST);
  return input as Record<string, unknown>;
}

/** Validate required string fields without exposing content in thrown errors. */
function requiredString({ value }: { value: unknown }, _options = {}): string {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) throw new InvalidOwnerRequest(INVALID_REQUEST);
  return value;
}

/** The import's fixed source fields: a backup needs a passphrase and a main-picked file. */
async function importFields({ request, ports }: { request: Record<string, unknown>; ports: OwnerStorePorts }, _options = {}): Promise<Omit<OwnerStoreCliFields['import'], 'apply'> | null> {
  const source = request.source as LegacyImportSource;
  if (source === 'owner-store') {
    if (request.passphrase !== undefined) throw new InvalidOwnerRequest(INVALID_REQUEST);
    return { source };
  }
  if (source !== 'backup') throw new InvalidOwnerRequest(INVALID_REQUEST);
  const passphrase = requiredString({ value: request.passphrase });
  const filePath = await ports.pickBackup();
  return filePath === null ? null : { source, filePath, passphrase };
}

/** Dry run first, always; the native confirmation lists it; only a confirmed run writes.
 * The dialogs can stay open indefinitely, so only the CLI calls join the queue: an open picker or
 * confirmation must not stall other shared-key operations. The passphrase lives only in this call.
 * @complexity Two bounded CLI calls at most; cancelling either dialog never writes.
 */
async function importRequest({ request, ports, serialize }: {
  request: Record<string, unknown>; ports: OwnerStorePorts; serialize: Serialize;
}, _options = {}): Promise<OwnerStoreReply<'import'>> {
  const fields = await importFields({ request, ports });
  if (fields === null) return ownerStoreFailure({ action: 'import', code: 'cancelled' });
  const dryRun = await serialize({ work: () => ports.run({ action: 'import', fields: { ...fields, apply: false } }) });
  if (!dryRun.ok || !dryRun.data.items.some(item => item.status === 'new')) return dryRun;
  if (!await ports.confirmImport({ report: dryRun.data })) return ownerStoreFailure({ action: 'import', code: 'cancelled' });
  // The CLI rereads the source; naming the confirmed dry run's digest refuses a source replaced meanwhile.
  const expectedDigest = dryRun.data.sourceDigest;
  return serialize({ work: () => ports.run({ action: 'import', fields: { ...fields, apply: true, ...(expectedDigest === undefined ? {} : { expectedDigest }) } }) });
}

/** Only main binds the apply to the source digest; the renderer's reply never carries it. */
function withoutSourceDigest(reply: OwnerStoreReply<'import'>): OwnerStoreReply<'import'> {
  if (!reply.ok) return reply;
  const { sourceDigest: _mainOnly, ...data } = reply.data;
  return { ...reply, data };
}

/** Main confirms the selected connection's current sites; renderers cannot supply apply/digest. */
async function disconnectRequest({ request, ports, serialize }: {
  request: Record<string, unknown>; ports: OwnerStorePorts; serialize: Serialize;
}): Promise<OwnerStoreReply<'disconnect'>> {
  const id = requiredString({ value: request.id });
  const expectedRevision = request.expectedRevision;
  if (typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw new InvalidOwnerRequest(INVALID_REQUEST);
  const fields = { id, expectedRevision };
  const reviewed = await serialize({ work: () => ports.run({ action: 'disconnect', fields: { ...fields, apply: false } }) });
  if (!reviewed.ok) return reviewed;
  if (!ports.confirmDisconnect || !await ports.confirmDisconnect({ report: reviewed.data })) return ownerStoreFailure({ action: 'disconnect', code: 'cancelled' });
  const result = await serialize({ work: () => ports.run({ action: 'disconnect', fields: { ...fields, apply: true, expectedDigest: reviewed.data.sourceDigest } }) });
  if (!result.ok) return result;
  const { sourceDigest: _mainOnly, ...data } = result.data;
  return { ...result, data };
}

/** Fixed-action dispatch; vault payload/revision validation stays with the CLI's existing owner.
 * @complexity O(request bytes) plus delegated work. Unknown actions fail before a spawn.
 */
async function executeRequest({ action, input, ports, serialize }: {
  action: OwnerStoreAction; input: unknown; ports: OwnerStorePorts; serialize: Serialize;
}): Promise<OwnerStoreReply> {
  const request = requestInput({ action, input });
  // A total Record keeps the exhaustiveness check without a switch.
  const handlers: Record<OwnerStoreAction, () => Promise<OwnerStoreReply>> = {
    status: () => serialize({ work: () => ports.run({ action: 'status', fields: {} }) }),
    list: () => serialize({ work: () => ports.run({ action: 'list', fields: request.store === 'project' ? { store: 'project' } : {} }) }),
    // Project attachments reference the original row; a save never creates a site copy.
    put: () => serialize({ work: () => ports.run({ action: 'put', fields: { store: 'project', entry: request.entry as OwnerStoreCliFields['put']['entry'] } }) }),
    delete: () => serialize({ work: () => ports.run({ action: 'delete', fields: { id: requiredString({ value: request.id }), expectedRevision: request.expectedRevision as number } }) }),
    import: async () => withoutSourceDigest(await importRequest({ request, ports, serialize })),
    disconnect: () => disconnectRequest({ request, ports, serialize }),
  };
  return handlers[action]();
}

function exactImportSecrets({ action, input }: { action: OwnerStoreAction; input: unknown }, _optional = {}): string[] {
  if (action !== "import" || !input || typeof input !== "object" || !("passphrase" in input)) return [];
  return typeof input.passphrase === "string" ? [input.passphrase] : [];
}

/** Serialize CLI work using the shell's existing keyed queue.
 * @param ports CLI, native backup picker and import confirmation; all effects are injected.
 * @returns The execute port. Opaque I/O errors become fixed wire failures.
 * @complexity One bounded CLI call per operation (two for a confirmed import).
 * @example const store = createOwnerStoreController({ run, pickBackup, confirmImport });
 */
export function createOwnerStoreController(ports: OwnerStorePorts, _options = {}): OwnerStoreController {
  const queue = createKeyedSerializer({});
  const serialize: Serialize = ({ work }, _options = {}) => queue.run({ key: 'owner-store', fn: work });
  return {
    execute: async ({ action, input }, _options = {}) => {
      try { return await executeRequest({ action, input, ports, serialize }); }
      catch (error) {
        const incident = error instanceof InvalidOwnerRequest ? undefined : ports.reporter?.record({
          error, operation: "desktop.owner-store", step: "Use Shared Keys",
        }, { exactSecrets: exactImportSecrets({ action, input }) });
        return ownerStoreFailure({ action, code: 'operation-failed' }, incident);
      }
    },
  };
}

const SKIPPED: Record<NonNullable<LegacyImportReport['items'][number]['reason']>, string> = {
  'different-secret': 'a different key already uses its id',
  'label-taken': 'another project key already uses its name',
  kind: 'this kind of key cannot be a project key yet',
  owner: 'it belongs to another app',
  unreadable: 'it cannot be read here; save a replacement in Shared Keys',
};

/** The native confirmation's text for a dry run: what imports, what does not and why, which sites
 * keep their own copies. Labels/providers/site folders are metadata; no secret is in the report.
 * @complexity O(items + pending); pure.
 * @example const { message, detail } = importConfirmation({ report });
 */
export function importConfirmation({ report }: { report: LegacyImportReport }, _options = {}): { message: string; detail: string } {
  const name = (item: LegacyImportReport['items'][number]) => item.provider ? `${item.label} (${item.provider})` : item.label;
  const fresh = report.items.filter(item => item.status === 'new');
  const skipped = report.items.filter((item): item is typeof item & { reason: NonNullable<typeof item.reason> } => item.reason !== undefined);
  const same = report.items.filter(item => item.status === 'already-imported').length;
  const lines = [`Imports into your project:`, ...fresh.map(item => `• ${name(item)}`)];
  if (skipped.length) lines.push('', 'Not imported:', ...skipped.map(item => `• ${name(item)}: ${SKIPPED[item.reason]}`));
  if (same) lines.push('', `Already in your project: ${same}`);
  if (report.pending.length) {
    lines.push('', 'These sites keep their own copies. To use the project key there, attach it on that site\'s Keys screen:',
      ...[...new Set(report.pending.map(row => row.site))].map(site => `• ${site}`));
  }
  lines.push('', 'No site is changed, no default key changes, and the source is never modified.');
  return { message: `Import ${fresh.length} key${fresh.length === 1 ? '' : 's'} into your project?`, detail: lines.join('\n') };
}

/** Confirm the shared connection only; independent local sign-ins remain separate. */
export function disconnectConfirmation({ report }: { report: SharedOAuthDisconnectReport }, _options = {}): { message: string; detail: string } {
  const sites = report.sites.length ? report.sites.map(site => `• ${site}`).join('\n') : 'No sites currently use this shared connection.';
  return { message: 'Disconnect this shared connection from every site on this Mac?',
    detail: `${report.label}\n\n${sites}\n\nFuture use stops immediately. Requests already sent may finish. Independent local connections remain connected. Provider revocation is reported separately.` };
}

/** Desktop start: delete a legacy owner store only when a read-only check finds it empty (0 entries
 * AND 0 grants); keep one that holds anything and say an import is available. Nothing creates an
 * owner store any more, so an empty one is only a leftover of an older start.
 * @param required The status CLI call, the four-file removal and the existing native notice.
 * @returns What it found; failures keep every file and stay silent beyond the log.
 * @complexity One bounded CLI call; at most four file removals.
 * @example await settleLegacyOwnerStore({ run, removeFiles, notify, log });
 */
export async function settleLegacyOwnerStore({ run, removeFiles, notify, log }: {
  run: OwnerStoreRun; removeFiles: () => void; notify: () => void; log: (required: { message: string }) => void;
}, _options = {}): Promise<'none' | 'removed' | 'available' | 'settled' | 'failed'> {
  try {
    const reply = await run({ action: 'status', fields: {} });
    if (!reply.ok) { log({ message: 'tovu desktop: the older shared-key store could not be checked; it was left in place.' }); return 'failed'; }
    if (reply.data.legacy === 'empty') { removeFiles(); return 'removed'; }
    if (reply.data.legacy === 'available') notify();
    return reply.data.legacy;
  } catch (error) {
    log({ message: `tovu desktop: the older shared-key store could not be checked; it was left in place. Cause: ${describeErrorForLog({ err: error })}` });
    return 'failed';
  }
}

/** Register the fixed channels before opening sites home; refuse subframes and navigated pages.
 * @param required Main IPC registration, exact trusted URL predicate, controller execution port.
 * @returns Nothing; untrusted senders throw before parsing, dialogs or CLI work.
 * @complexity O(1) registration and frame check; request processing is delegated.
 * @example registerOwnerStoreIpc({ ipcMain, allowed, controller });
 */
export function registerOwnerStoreIpc({ ipcMain, allowed, controller }: {
  ipcMain: { handle: (channel: string, listener: (event: OwnerStoreEvent, input: unknown) => Promise<OwnerStoreReply>) => void };
  allowed: (required: { url: string }) => boolean; controller: Pick<OwnerStoreController, 'execute'>;
}, _options = {}): void {
  for (const action of Object.keys(OWNER_STORE_CHANNELS) as OwnerStoreAction[]) {
    ipcMain.handle(OWNER_STORE_CHANNELS[action], (event, input) => {
      // Same S2 boundary: sharing the file URL does not make an embedded subframe sites home.
      if (!event.senderFrame || event.senderFrame.parent !== null || !allowed({ url: event.senderFrame.url })) {
        throw new Error('Shared keys are only available in the sites home window.');
      }
      return controller.execute({ action, input });
    });
  }
}
