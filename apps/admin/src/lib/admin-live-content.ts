import { createContext, useContext, useLayoutEffect, type RefObject } from "react";
import { orFallback } from "@jini-ai/core/errors/idioms";

interface Locator {
  basis: "saved" | "live-draft";
  text?: string;
  region?: string;
}

type ToolResult = { status: string; [key: string]: unknown };

export interface RecoveredPostRestore {
  id: string;
  principal: string;
  token: string;
  savedVersion: number;
}

interface RecoverablePost {
  snapshot: RecoveredPostRestore & { dirty: boolean };
  read(): RecoverablePost["snapshot"] | undefined;
  verify(required: Record<string, never>, optional?: {}): Promise<boolean>;
  restore(): void;
}

export interface AdminContentEditor {
  path: string;
  id: string;
  kind: string;
  mode: string;
  savedVersion: number;
  revision: string;
  readSelection(): string | undefined;
  locate(required: Locator, optional?: {}): ToolResult;
  recovery?: RecoverablePost;
}

export interface MenuOrder { id: string; children?: MenuOrder[] }
export type DetailPanel = { id: string; version: number } & (
  | { kind: "collection_content_type"; contentTypeKey: string; status: string }
  | { kind: "collection_entry"; contentTypeKey: string; status: string }
  | { kind: "menu"; mode: string; order: MenuOrder[] }
  | { kind: "widget_instance"; status: string }
  | { kind: "widget_region"; regionKey: string; placements: { placementId: string; widgetEntryId: string; enabled: boolean }[] }
  | { kind: "form_definition" | "webhook_subscription"; status: string }
  | { kind: "email_template"; dirty: boolean }
);

interface ActivePanel {
  path: string;
  panel: DetailPanel;
  draftRevision?: string;
  selectedPlacement?(): string | undefined;
  move?(required: { itemId: string; direction: -1 | 1 }): boolean;
}
export type PanelCommands =
  | { kind: "memory"; read(input: Record<string, unknown>): ToolResult }
  | { kind: "transfer"; read(): ToolResult; update(input: Record<string, unknown>): ToolResult };

interface CommandPanel {
  path: string;
  commands: PanelCommands;
  mount: object;
  isCurrent(): boolean;
}
export type AdminContentTarget = AdminContentEditor | ActivePanel | CommandPanel;

export const AdminContentEditorContext = createContext<RefObject<AdminContentTarget | null> | null>(null);

/** One editor owns the slot for this shell. Layout cleanup retires it before the next view can serve requests. */
export function useAdminContentEditor({ editor }: { editor: AdminContentTarget | null }, _optional = {}): void {
  const slotRef = useContext(AdminContentEditorContext);
  useLayoutEffect(() => {
    if (!slotRef || !editor) return;
    slotRef.current = editor;
    return () => { if (slotRef.current === editor) slotRef.current = null; };
  }, [editor, slotRef]);
}

type ContentRegion = { id: string; text: string };

function matchesContentRegion({ candidate, region, query }: {
  candidate: ContentRegion; region: string | undefined; query: string | undefined;
}): boolean {
  return (region === undefined || candidate.id === region) && (!query || candidate.text.toLowerCase().includes(query));
}

export function locateContent({ text, region, regions }: Omit<Locator, "basis"> & {
  regions: Iterable<ContentRegion>;
}, _optional = {}): ToolResult {
  const query = text?.toLowerCase();
  const matches: string[] = [];
  for (const candidate of regions) {
    if (!matchesContentRegion({ candidate, region, query })) continue;
    matches.push(candidate.id);
    if (matches.length === 20) return { status: "ambiguous", matches, limited: true };
  }
  const status = matches.length === 0 ? "missing" : matches.length === 1 ? "matched" : "ambiguous";
  return { status, matches };
}

function restoreStatus({ input, candidate }: {
  input: RecoveredPostRestore; candidate: RecoverablePost["snapshot"] | undefined;
}, _optional = {}): "stale" | "human_review" | "ready" {
  if (!candidate || candidate.id !== input.id || candidate.principal !== input.principal
      || candidate.token !== input.token || candidate.savedVersion !== input.savedVersion) return "stale";
  return candidate.dirty ? "human_review" : "ready";
}

/** A prepared Restore revalidates just before calling the same working-copy handler as the banner. */
export function prepareRecoveredPostRestore({ input, read, restore }: {
  input: RecoveredPostRestore;
  read(): RecoverablePost["snapshot"] | undefined;
  restore(): void;
}, _optional = {}): () => ToolResult {
  return () => {
    const status = restoreStatus({ input, candidate: read() });
    if (status !== "ready") return { status };
    restore();
    return { status: "restored" };
  };
}

interface ContentPorts {
  readScreen(): { path: string; section: string; view?: string; entry?: { id: string; kind: string } } | undefined;
  readEditor(): AdminContentTarget | null;
  readPath(): string;
  isAttached(): boolean;
  readBinding?(): string | undefined;
}
type PreparedContentAction = () => ToolResult;
type Executor = (capabilityId: string, input: Record<string, unknown>) => Promise<ToolResult | PreparedContentAction>;

/** The session bridge checks cancellation immediately before its response hook. Commit the
 * working-copy change there so verification can finish safely after an invocation is cancelled. */
export function completeAdminContentResponse({ capabilityId, output }: { capabilityId: string; output: unknown }, _optional = {}): unknown {
  return (capabilityId === "content_draft_resolve" || capabilityId === "site_transfer_update") && typeof output === "function" ? output() : output;
}

function editorAtPath({ ports }: { ports: ContentPorts }, _optional = {}): AdminContentEditor | undefined {
  const editor = ports.readEditor();
  return editor?.path === ports.readPath() && !("panel" in editor) && !("commands" in editor) ? editor : undefined;
}

function currentScreen(ports: ContentPorts) {
  const screen = ports.readScreen();
  const path = ports.readPath();
  if (!screen || screen.path.split("?", 1)[0] !== path) return;
  const target = ports.readEditor();
  return { ...screen, path, target: target?.path === path && (!("commands" in target) || target.isCurrent()) ? target : null };
}

function readPanelContext(editor: ActivePanel) {
  const selectedPlacementId = editor.selectedPlacement?.();
  return { ...editor.panel, ...(editor.draftRevision && { draftRevision: editor.draftRevision }),
    ...(selectedPlacementId && { selectedPlacementId }) };
}

const MAX_PAGE_CONTEXT_SELECTION = 500;

function selectionPreview({ selection }: { selection: string | undefined }, _optional = {}) {
  return {
    selection: selection?.slice(0, MAX_PAGE_CONTEXT_SELECTION),
    ...(selection !== undefined && selection.length > MAX_PAGE_CONTEXT_SELECTION ? { selectionTruncated: true } : {}),
  };
}

function readPageContext(screen: ReturnType<typeof currentScreen>): ToolResult {
  if (!screen) return { status: "view_changing", guidance: "The screen is changing. Read get_page_context again." };
  const { section, view, path, entry, target: editor } = screen;
  // A screen with no live editor (the media detail dialog) still names the item it has open.
  if (!editor || "commands" in editor) {
    return { status: "ok", path, section, view, ...(entry && { entry: { id: entry.id, kind: entry.kind } }) };
  }
  if ("panel" in editor) {
    return { status: "ok", path, section, view, panel: readPanelContext(editor) };
  }
  const { id, kind, mode, savedVersion, revision } = editor;
  return {
    status: "ok", path, section, view, entry: { id, kind },
    editor: { mode, savedVersion, draftRevision: revision, ...selectionPreview({ selection: editor.readSelection() }) },
  };
}

function locatorTerm(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim().slice(0, 300) || undefined : undefined;
}

function readLocator({ input, editor }: { input: Record<string, unknown>; editor: AdminContentEditor }, _optional = {}): ToolResult {
  const { basis, text, region } = input;
  if (basis !== "saved" && basis !== "live-draft") return { status: "choose_saved_or_live_draft" };
  const search = locatorTerm(text);
  const target = locatorTerm(region);
  if (!search && !target) return { status: "provide_text_or_region" };
  return { ...editor.locate({ basis, text: search, region: target }),
    basis, id: editor.id, savedVersion: editor.savedVersion, draftRevision: basis === "live-draft" ? editor.revision : undefined };
}

function readRestoreRequest({ input, principal }: {
  input: Record<string, unknown>; principal: string;
}): RecoveredPostRestore | undefined {
  const { id, expectedDraftRevision: token, expectedSavedVersion: savedVersion, action } = input;
  if (action !== "restore" || typeof id !== "string" || typeof token !== "string" || typeof savedVersion !== "number") return;
  return { id, token, savedVersion, principal };
}

async function resolveRecoveredPost({ ports, input, recovery }: {
  ports: ContentPorts; input: Record<string, unknown>; recovery: RecoverablePost;
}, _optional = {}): Promise<ToolResult | PreparedContentAction> {
  const expected = readRestoreRequest({ input, principal: recovery.snapshot.principal });
  if (!expected) return { status: "provide_restore_id_draft_revision_and_saved_version" };
  const status = restoreStatus({ input: expected, candidate: recovery.read() });
  if (status !== "ready") return { status };
  const binding = ports.readBinding?.();
  const readCurrent = () => ports.isAttached() && binding === ports.readBinding?.() ? editorAtPath({ ports })?.recovery : undefined;
  const verified = await orFallback<boolean | undefined>({ work: () => recovery.verify({}), fallback: undefined, step: "Verify the recovered draft" });
  if (verified === undefined) return { status: "could_not_verify_draft", guidance: "Review the recovered draft in the editor's Restore banner." };
  if (!verified) return { status: "stale" };
  return prepareRecoveredPostRestore({ input: expected,
    read: () => readCurrent()?.read(), restore: () => readCurrent()?.restore() });
}

/** A recovery token must have been offered on the attachment that will commit it. */
function createRecoveryExecutor({ ports }: { ports: ContentPorts }, _optional = {}): (
  required: { capabilityId: string; input: Record<string, unknown>; editor: AdminContentEditor },
) => ToolResult | Promise<ToolResult | PreparedContentAction> {
  let offered: { token: string; binding: string | undefined } | undefined;
  return ({ capabilityId, input, editor }) => {
    const recovery = editor.recovery;
    if (!recovery) return { status: "no_recovered_draft" };
    const candidate = recovery.read();
    if (!candidate) return { status: "no_recovered_draft" };
    const { id, token, savedVersion, dirty } = candidate;
    const binding = ports.readBinding?.();
    if (capabilityId === "content_draft_state") {
      offered = { token, binding };
      return { status: "recovered", id, draftRevision: token, savedVersion, dirty, restoreHandle: "post-autosave-restore" };
    }
    if (capabilityId !== "content_draft_resolve") return { status: "unsupported_editor_action" };
    if (!offered || offered.token !== token || offered.binding !== binding) return { status: "read_recovered_draft_state_first" };
    return resolveRecoveredPost({ ports, input, recovery });
  };
}

type PanelOffer = { revision: string; binding: string | undefined } & (
  | { kind: "move"; version: number }
  | { kind: "transfer"; mount: object; snapshot: string }
);

function applyTransferChange({ active, basis, input, id, stale, consumeOffer }: {
  active: AdminContentTarget;
  basis: PanelOffer;
  input: Record<string, unknown>;
  id: unknown;
  stale: ToolResult;
  consumeOffer: () => void;
}): ToolResult {
  if (basis.kind !== "transfer" || !("commands" in active) || active.commands.kind !== "transfer" ||
      active.mount !== basis.mount) return stale;
  const state = active.commands.read();
  if (state.id !== id || JSON.stringify(state) !== basis.snapshot) return stale;
  const result = active.commands.update(input);
  if (result.status === "updated") consumeOffer();
  return result;
}

function isCurrentMovePanel(active: AdminContentTarget, { basis, id, expectedSavedVersion }: {
  basis: PanelOffer;
  id: unknown;
  expectedSavedVersion: unknown;
}): active is ActivePanel & { move: NonNullable<ActivePanel["move"]> } {
  return basis.kind === "move" && "panel" in active && active.draftRevision === basis.revision &&
    active.panel.id === id && basis.version === expectedSavedVersion && active.panel.version === basis.version && Boolean(active.move);
}

function applyMoveChange({ active, basis, itemId, direction, id, expectedSavedVersion, stale, consumeOffer }: {
  active: AdminContentTarget;
  basis: PanelOffer;
  itemId: unknown;
  direction: unknown;
  id: unknown;
  expectedSavedVersion: unknown;
  stale: ToolResult;
  consumeOffer: () => void;
}): ToolResult {
  if (!isCurrentMovePanel(active, { basis, id, expectedSavedVersion })) return stale;
  if (typeof itemId !== "string" || (direction !== "up" && direction !== "down") ||
      !active.move({ itemId, direction: direction === "up" ? -1 : 1 })) {
    return { status: "unavailable", guidance: "That item cannot move in this direction. Check its ID and order with get_page_context." };
  }
  consumeOffer();
  return { status: "moved", guidance: "The draft changed. Read get_page_context again for the new order before continuing." };
}

/** A move edits only the mounted working copy. Revalidate at the bridge's commit point,
 * after cancellation and even if another edit landed since preparation. */
function preparePanelChange({ ports, capability, input, readOffer, consumeOffer }: {
  ports: ContentPorts;
  capability: string;
  input: Record<string, unknown>;
  readOffer: () => PanelOffer | undefined;
  consumeOffer: () => void;
}): PreparedContentAction {
  const transfer = capability === "site_transfer_update";
  const expected = transfer ? input.expectedRevision : input.expectedDraftRevision;
  const { itemId, direction, id, expectedSavedVersion } = input;
  const binding = ports.readBinding?.();
  const basis = readOffer();
  const stale = transfer
    ? { status: "stale", message: "The transfer view changed. Read site_transfer_context again before updating it." }
    : { status: "stale", guidance: "The panel or order changed. Read get_page_context again before moving an item." };
  const apply = transfer ? applyTransferChange : applyMoveChange;
  const bindingStillMatches = (offer: PanelOffer) => offer.binding === binding && binding === ports.readBinding?.();
  return () => {
    const active = currentScreen(ports)?.target;
    if (!basis || readOffer() !== basis || !ports.isAttached() || !bindingStillMatches(basis) ||
        basis.revision !== expected || !active) return stale;
    return apply({ active, basis, input, itemId, direction, id, expectedSavedVersion, stale, consumeOffer });
  };
}

function readTransferPanel({ panel, ports, offer }: {
  panel: CommandPanel | undefined;
  ports: ContentPorts;
  offer: (basis: PanelOffer) => void;
}): ToolResult {
  if (panel?.commands.kind !== "transfer") {
    return { status: "unavailable", message: "Open Import or Export in the attached admin tab." };
  }
  const state = panel.commands.read();
  if (state.status !== "ok") return state;
  const revision = mintEditorRevision({});
  offer({ kind: "transfer", revision, binding: ports.readBinding?.(), mount: panel.mount, snapshot: JSON.stringify(state) });
  return { ...state, revision };
}

function offerMove({ target, ports }: { target: AdminContentTarget | null | undefined; ports: ContentPorts }): PanelOffer | undefined {
  if (!target || !("panel" in target) || !target.draftRevision) return undefined;
  return { kind: "move", revision: target.draftRevision, version: target.panel.version, binding: ports.readBinding?.() };
}

function createPanelExecutor(ports: ContentPorts) {
  let offered: PanelOffer | undefined;
  return (capability: string, input: Record<string, unknown>): ToolResult | PreparedContentAction => {
    const screen = currentScreen(ports);
    const target = screen?.target;
    const panel = target && "commands" in target ? target : undefined;
    if (capability === "agent_plugin_memory_read") {
      return panel?.commands.kind === "memory" ? panel.commands.read(input)
        : { status: "unavailable", message: "Open the plugin’s Memory panel in the attached admin tab." };
    }
    if (capability === "site_transfer_context") {
      offered = undefined;
      return readTransferPanel({ panel, ports, offer: basis => { offered = basis; } });
    }
    if (capability === "get_page_context") {
      offered = offerMove({ target, ports });
      return readPageContext(screen);
    }
    return preparePanelChange({
      ports, capability, input,
      readOffer: () => offered,
      consumeOffer: () => { offered = undefined; },
    });
  };
}

const PANEL_CAPABILITIES = new Set(["get_page_context", "agent_plugin_memory_read", "site_transfer_context", "site_transfer_update"]);

export function createAdminContentExecutors(ports: ContentPorts, _optional = {}) {
  const executeRecovery = createRecoveryExecutor({ ports });
  const executePanel = createPanelExecutor(ports);
  const execute: Executor = async (capabilityId, input) => {
    if (!ports.isAttached()) return { status: "admin_session_unavailable", guidance: "Reconnect the admin tab and try again." };
    if (PANEL_CAPABILITIES.has(capabilityId) || (capabilityId === "content_draft_resolve" && input.action === "move")) {
      return executePanel(capabilityId, input);
    }
    const editor = editorAtPath({ ports });
    if (!editor || (input.id !== undefined && input.id !== editor.id)) return { status: "open_the_requested_editor" };
    if (capabilityId === "content_locate") return readLocator({ input, editor });
    return executeRecovery({ capabilityId, input, editor });
  };
  return { site_transfer_context: execute, site_transfer_update: execute, agent_plugin_memory_read: execute,
    get_page_context: execute, content_locate: execute, content_draft_state: execute, content_draft_resolve: execute };
}

/** getRandomValues also works on self-hosted HTTP admin surfaces. */
export function mintEditorRevision(_required: Record<string, never>, { random = crypto }: { random?: Pick<Crypto, "getRandomValues"> } = {}): string {
  return Array.from(random.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
}
