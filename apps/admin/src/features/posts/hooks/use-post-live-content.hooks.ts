import { isNonArrayRecord } from "@jini-ai/core/records";
import { withTitleNode } from "@jini-ai/cms/react/posts/post-editor-input.rules";
import { useMemo, type RefObject } from "react";
import type { Editor } from "@tiptap/react";
import type { AdminPost } from "@jini-ai/admin/posts/api/posts-api.types";
import { useRouteLocation } from "@jini-ai/admin/shell/lib/router";
import { locateContent, useAdminContentEditor, type AdminContentEditor } from "@/lib/admin-live-content";
import { matchesRecoveredDraft, type StandingDraftAutosaveSnapshot } from "@/hooks/use-standing-draft-autosave.hooks";
import type { PostEditorPort } from "./post-editor-dependencies.hooks";

type Recovery = NonNullable<AdminContentEditor["recovery"]>;
interface PostLiveContent {
  post: AdminPost | null;
  routeId: string;
  editor: Editor;
  mode: string;
  bodyVersion: number;
  title: string;
  slug: string;
  author: string;
  showAuthor: boolean;
  dirty: boolean;
  draft: StandingDraftAutosaveSnapshot | null;
  consumed: RefObject<StandingDraftAutosaveSnapshot | null>;
  restore(): void;
}

interface RecoveryPorts extends Pick<PostEditorPort, "getPost" | "getAutosave" | "getBackupPrincipalId"> {
  readLocal(required: { entryId: string }, optional: { principalId: string }): StandingDraftAutosaveSnapshot | null;
  newToken(): string;
}

function blockText({ node }: { node: unknown }, _optional = {}): string {
  const candidate = { value: node };
  if (!isNonArrayRecord(candidate)) return "";
  const { text, content } = candidate.value;
  if (typeof text === "string") return text;
  return Array.isArray(content) ? content.map(child => blockText({ node: child })).join("") : "";
}

function postBlocks({ body }: { body: unknown }, _optional = {}): { id: string; text: string }[] {
  const candidate = { value: body };
  if (!isNonArrayRecord(candidate) || !Array.isArray(candidate.value.content)) return [];
  return candidate.value.content.map((node: unknown, index: number) => {
    const row = { value: node };
    const attrs = { value: isNonArrayRecord(row) ? row.value.attrs : undefined };
    const id = isNonArrayRecord(attrs) && typeof attrs.value.id === "string" ? attrs.value.id : "block-" + (index + 1);
    return { id, text: blockText({ node }) };
  });
}

function buildRecovery({ input, post, ports, token }: {
  input: PostLiveContent; post: AdminPost; ports: RecoveryPorts; token: string;
}, _optional = {}): Recovery | undefined {
  const { draft, editor, consumed, dirty, restore } = input;
  const principal = ports.getBackupPrincipalId?.({});
  if (!draft || !principal || draft.bodyFormat !== "doc" || !draft.bodyJson || draft.savedByPrincipalId !== principal) return;
  const doc = editor.state.doc;
  const snapshot = { id: post.id, principal, token, savedVersion: post.version, dirty };
  return {
    snapshot,
    read() {
      if (consumed.current === draft || editor.isDestroyed || ports.getBackupPrincipalId?.({}) !== principal) return;
      return { ...snapshot, dirty: dirty || editor.state.doc !== doc };
    },
    restore,
    async verify() {
      const [{ post: saved }, { autosave: server }] = await Promise.all([ports.getPost({ id: post.id }), ports.getAutosave({ id: post.id })]);
      if (saved.id !== post.id || saved.version !== post.version || draft.baseVersion !== saved.version) return false;
      const local = ports.readLocal({ entryId: post.id }, { principalId: principal });
      return matchesRecoveredDraft({ shown: draft, local, server, principal });
    },
  };
}

export function usePostLiveContent(input: PostLiveContent, ports: RecoveryPorts): void {
  const { editor, post, routeId, mode, draft, title, slug, author, showAuthor, bodyVersion } = input;
  const path = useRouteLocation().split("?", 1)[0]!;
  const revision = useMemo(() => ports.newToken(), [ports.newToken, post, title, slug, author, showAuthor, bodyVersion]);
  const draftToken = useMemo(() => ports.newToken(), [ports.newToken, draft, post, path]);
  const active = post && (post.id === routeId || post.slug === routeId) && !editor.isDestroyed;
  useAdminContentEditor({ editor: active ? {
    path, id: post.id, kind: post.kind, mode, savedVersion: post.version, revision,
    recovery: buildRecovery({ input, post, ports, token: draftToken }),
    readSelection() {
      if (mode !== "edit" || editor.isDestroyed) return;
      const { doc, selection: { from, to } } = editor.state;
      return doc.textBetween(from, Math.min(to, from + 500), " ");
    },
    locate({ basis, text, region }) {
      if (basis === "live-draft" && editor.isDestroyed) return { status: "editor_unavailable" };
      const body = basis === "saved" ? withTitleNode({ bodyJson: post.bodyJson, title: post.title }) : editor.getJSON();
      return locateContent({ text, region, regions: postBlocks({ body }) });
    },
  } : null });
}
