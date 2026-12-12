import { createContext, useContext, useLayoutEffect, useRef, type RefObject } from "react";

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

export const AdminContentEditorContext = createContext<RefObject<AdminContentEditor | null> | null>(null);

/** One editor owns the slot for this shell. Layout cleanup retires it before the next view can serve requests. */
export function useAdminContentEditor({ editor }: { editor: AdminContentEditor | null }, _optional = {}): void {
  const slot = useContext(AdminContentEditorContext);
  useLayoutEffect(() => {
    if (!slot || !editor) return;
    slot.current = editor;
    return () => { if (slot.current === editor) slot.current = null; };
  }, [editor, slot]);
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

interface PanelCommands {
  kind: "transfer" | "memory";
  read(input: Record<string, unknown>): ToolResult;
  update?(input: Record<string, unknown>): ToolResult;
}

export interface AdminLivePanel extends PanelCommands {
  mount: object;
  isCurrent(): boolean;
}

export function createAdminLivePanelSlot(_required: Record<string, never>, _optional = {}) {
  let current: AdminLivePanel | null = null;
  return {
    read: () => current,
    publish({ panel }: { panel: AdminLivePanel }) {
      current = panel;
      return () => { if (current === panel) current = null; };
    },
  };
}

export const AdminLivePanelContext = createContext<ReturnType<typeof createAdminLivePanelSlot> | null>(null);

/** A panel belongs to one mounted admin shell. Never serve its data during navigation. */
export function useAdminLivePanel(commands: PanelCommands, _optional = {}): void {
  const slot = useContext(AdminLivePanelContext);
  const mount = useRef({});
  useLayoutEffect(() => {
    if (!slot) return;
    const route = window.location.href;
    const panel = { ...commands, mount: mount.current, isCurrent: () => window.location.href === route };
    return slot.publish({ panel });
  }, [commands, slot]);
}

/** Only a snapshot issued to this attachment may change the mounted transfer controls.
 * Compare again at the bridge response boundary, after cancellation and any intervening UI edits. */
function createPanelExecutor({ ports }: { ports: ContentPorts }): Executor {
  let offered: { mount: object; binding?: string; revision: string; snapshot: string } | undefined;
  return async (capabilityId, input) => {
    const memory = capabilityId === "agent_plugin_memory_read";
    const panel = ports.readPanel?.();
    if (!ports.isAttached() || !panel?.isCurrent() || panel.kind !== (memory ? "memory" : "transfer")) {
      return { status: "unavailable", message: memory ? "Open the plugin’s Memory panel in the attached admin tab." : "Open Import or Export in the attached admin tab." };
    }
    if (memory) return panel.read(input);
    const binding = ports.readBinding?.();
    if (capabilityId === "site_transfer_context") {
      const state = panel.read({});
      if (state.status !== "ok") return state;
      const revision = mintEditorRevision({});
      offered = { revision, binding, mount: panel.mount, snapshot: JSON.stringify(state) };
      return { ...state, revision };
    }
    return () => {
      const current = ports.readPanel?.();
      const state = current?.isCurrent() && current.kind === "transfer" ? current.read({}) : undefined;
      if (!offered || !ports.isAttached() || !current?.update || !state || offered.mount !== current.mount ||
        offered.binding !== binding || binding !== ports.readBinding?.() || offered.revision !== input.expectedRevision ||
        input.id !== state.id || offered.snapshot !== JSON.stringify(state)) {
        return { status: "stale", message: "The transfer view changed. Read site_transfer_context again before updating it." };
      }
      const result = current.update(input);
      if (result.status === "updated") offered = undefined;
      return result;
    };
  };
}

interface ContentPorts {
  readPanel?(): AdminLivePanel | null;
  readScreen(): { path: string; section: string; view?: string } | undefined;
  readEditor(): AdminContentEditor | null;
  readPath(): string;
  isAttached(): boolean;
  readBinding?(): string | undefined;
}
type PreparedRestore = () => ToolResult;
type Executor = (capabilityId: string, input: Record<string, unknown>) => Promise<ToolResult | PreparedRestore>;

/** The session bridge checks cancellation immediately before its response hook. Commit the
 * working-copy change there so verification can finish safely after an invocation is cancelled. */
export function completeAdminContentResponse({ capabilityId, output }: { capabilityId: string; output: unknown }, _optional = {}): unknown {
  return (capabilityId === "content_draft_resolve" || capabilityId === "site_transfer_update") && typeof output === "function" ? output() : output;
}

function editorAtPath({ ports }: { ports: ContentPorts }, _optional = {}): AdminContentEditor | undefined {
  const editor = ports.readEditor();
  return editor?.path === ports.readPath() ? editor : undefined;
}

function readPageContext({ ports }: { ports: ContentPorts }, _optional = {}): ToolResult {
  const screen = ports.readScreen();
  const path = ports.readPath();
  if (!screen || screen.path.split("?", 1)[0] !== path) return { status: "view_changing" };
  const { section, view } = screen;
  const editor = editorAtPath({ ports });
  if (!editor) return { status: "ok", path, section, view };
  const { id, kind, mode, savedVersion, revision } = editor;
  return {
    status: "ok", path, section, view, entry: { id, kind },
    editor: { mode, savedVersion, draftRevision: revision, selection: editor.readSelection()?.slice(0, 500) },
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
}, _optional = {}): Promise<ToolResult | PreparedRestore> {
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
) => ToolResult | Promise<ToolResult | PreparedRestore> {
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

export function createAdminContentExecutors(ports: ContentPorts, _optional = {}) {
  const executePanel = createPanelExecutor({ ports });
  const executeRecovery = createRecoveryExecutor({ ports });
  const execute: Executor = async (capabilityId, input) => {
    if (!ports.isAttached()) return { status: "admin_session_unavailable" };
    if (capabilityId === "get_page_context") return readPageContext({ ports });
    const editor = editorAtPath({ ports });
    if (!editor || (input.id !== undefined && input.id !== editor.id)) return { status: "open_the_requested_editor" };
    if (capabilityId === "content_locate") return readLocator({ input, editor });
    return executeRecovery({ capabilityId, input, editor });
  };
  return { site_transfer_context: executePanel, site_transfer_update: executePanel, agent_plugin_memory_read: executePanel,
    get_page_context: execute, content_locate: execute, content_draft_state: execute, content_draft_resolve: execute };
}

/** getRandomValues also works on self-hosted HTTP admin surfaces. */
export function mintEditorRevision(_required: Record<string, never>, { random = crypto }: { random?: Pick<Crypto, "getRandomValues"> } = {}): string {
  return Array.from(random.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
}
