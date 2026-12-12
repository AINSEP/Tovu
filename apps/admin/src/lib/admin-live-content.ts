import { createContext, useContext, useLayoutEffect, type RefObject } from "react";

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
export type AdminContentTarget = AdminContentEditor | ActivePanel;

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

export function locateContent({ text, region, regions }: Omit<Locator, "basis"> & {
  regions: Iterable<{ id: string; text: string }>;
}, _optional = {}): ToolResult {
  const query = text?.toLowerCase();
  const matches: string[] = [];
  for (const candidate of regions) {
    if (region !== undefined && candidate.id !== region) continue;
    if (query && !candidate.text.toLowerCase().includes(query)) continue;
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
  readScreen(): { path: string; section: string; view?: string } | undefined;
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
  return capabilityId === "content_draft_resolve" && typeof output === "function" ? output() : output;
}

function editorAtPath({ ports }: { ports: ContentPorts }, _optional = {}): AdminContentEditor | undefined {
  const editor = ports.readEditor();
  return editor?.path === ports.readPath() && !("panel" in editor) ? editor : undefined;
}

function currentScreen(ports: ContentPorts) {
  const screen = ports.readScreen();
  const path = ports.readPath();
  if (!screen || screen.path.split("?", 1)[0] !== path) return;
  const target = ports.readEditor();
  return { ...screen, path, target: target?.path === path ? target : null };
}

function readPageContext(screen: ReturnType<typeof currentScreen>): ToolResult {
  if (!screen) return { status: "view_changing", guidance: "The screen is changing. Read get_page_context again." };
  const { section, view, path, target: active } = screen;
  if (!active) return { status: "ok", path, section, view };
  if ("panel" in active) {
    const selectedPlacementId = active.selectedPlacement?.();
    return { status: "ok", path, section, view, panel: { ...active.panel,
      ...(active.draftRevision && { draftRevision: active.draftRevision }),
      ...(selectedPlacementId && { selectedPlacementId }) } };
  }
  const { id, kind, mode, savedVersion, revision } = active;
  return {
    status: "ok", path, section, view, entry: { id, kind },
    editor: { mode, savedVersion, draftRevision: revision, selection: active.readSelection()?.slice(0, 500) },
  };
}

function readLocator({ input, editor }: { input: Record<string, unknown>; editor: AdminContentEditor }, _optional = {}): ToolResult {
  const { basis, text, region } = input;
  if (basis !== "saved" && basis !== "live-draft") return { status: "choose_saved_or_live_draft" };
  const search = typeof text === "string" ? text.trim().slice(0, 300) : undefined;
  const target = typeof region === "string" ? region.trim().slice(0, 300) : undefined;
  if (!search && !target) return { status: "provide_text_or_region" };
  return { ...editor.locate({ basis, text: search || undefined, region: target || undefined }),
    basis, id: editor.id, savedVersion: editor.savedVersion, draftRevision: basis === "live-draft" ? editor.revision : undefined };
}

async function resolveRecoveredPost({ ports, input, recovery }: {
  ports: ContentPorts; input: Record<string, unknown>; recovery: RecoverablePost;
}, _optional = {}): Promise<ToolResult | PreparedContentAction> {
  const { id, expectedDraftRevision: token, expectedSavedVersion: savedVersion, action } = input;
  if (action !== "restore" || typeof id !== "string" || typeof token !== "string" || typeof savedVersion !== "number") {
    return { status: "provide_restore_id_draft_revision_and_saved_version" };
  }
  const expected = { id, token, savedVersion, principal: recovery.snapshot.principal };
  const status = restoreStatus({ input: expected, candidate: recovery.read() });
  if (status !== "ready") return { status };
  const binding = ports.readBinding?.();
  const readCurrent = () => ports.isAttached() && binding === ports.readBinding?.() ? editorAtPath({ ports })?.recovery : undefined;
  try {
    if (!await recovery.verify({})) return { status: "stale" };
  } catch {
    return { status: "could_not_verify_draft", guidance: "Review the recovered draft in the editor's Restore banner." };
  }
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
    const candidate = recovery?.read();
    if (!recovery || !candidate) return { status: "no_recovered_draft" };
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

/** A move edits only the mounted working copy. Revalidate at the bridge's commit point,
 * after cancellation and even if another edit landed since preparation. */
function createPanelExecutor(ports: ContentPorts) {
  let offered: { revision: string; binding: string | undefined } | undefined;
  return (capability: string, input: Record<string, unknown>): ToolResult | PreparedContentAction => {
    if (capability === "get_page_context") {
      const screen = currentScreen(ports);
      const revision = screen?.target && "panel" in screen.target ? screen.target.draftRevision : undefined;
      offered = revision ? { revision, binding: ports.readBinding?.() } : undefined;
      return readPageContext(screen);
    }
    const { itemId, direction, id, expectedSavedVersion, expectedDraftRevision } = input;
    const basis = offered;
    return () => {
      const active = currentScreen(ports)?.target;
      if (!basis || offered !== basis || !ports.isAttached() || basis.binding !== ports.readBinding?.() ||
          basis.revision !== expectedDraftRevision || !active || !("panel" in active) || active.draftRevision !== basis.revision ||
          active.panel.id !== id || active.panel.version !== expectedSavedVersion || !active.move) {
        return { status: "stale", guidance: "The panel or order changed. Read get_page_context again before moving an item." };
      }
      if (typeof itemId !== "string" || (direction !== "up" && direction !== "down") ||
          !active.move({ itemId, direction: direction === "up" ? -1 : 1 })) {
        return { status: "unavailable", guidance: "That item cannot move in this direction. Check its ID and order with get_page_context." };
      }
      offered = undefined;
      return { status: "moved", guidance: "The draft changed. Read get_page_context again for the new order before continuing." };
    };
  };
}

export function createAdminContentExecutors(ports: ContentPorts, _optional = {}): Record<"get_page_context" | "content_locate" | "content_draft_state" | "content_draft_resolve", Executor> {
  const executeRecovery = createRecoveryExecutor({ ports });
  const executePanel = createPanelExecutor(ports);
  const execute: Executor = async (capabilityId, input) => {
    if (!ports.isAttached()) return { status: "admin_session_unavailable", guidance: "Reconnect the admin tab and try again." };
    if (capabilityId === "get_page_context" || (capabilityId === "content_draft_resolve" && input.action === "move")) return executePanel(capabilityId, input);
    const editor = editorAtPath({ ports });
    if (!editor || (input.id !== undefined && input.id !== editor.id)) return { status: "open_the_requested_editor" };
    if (capabilityId === "content_locate") return readLocator({ input, editor });
    return executeRecovery({ capabilityId, input, editor });
  };
  return { get_page_context: execute, content_locate: execute, content_draft_state: execute, content_draft_resolve: execute };
}

/** getRandomValues also works on self-hosted HTTP admin surfaces. */
export function mintEditorRevision(_required: Record<string, never>, { random = crypto }: { random?: Pick<Crypto, "getRandomValues"> } = {}): string {
  return Array.from(random.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
}
