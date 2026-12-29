import { useEffect, useRef } from "react";
import type { AdminWorkspaceResponse as AdminWorkspace } from "@jini-ai/core/contracts/site/cms-workspace";
import { authenticatedAdminRequest } from "@/lib/admin-http/request";
import { WORKSPACE_ID } from "@jini-ai/admin/shell/lib/admin-http/config";
import type { WorkspacePort } from "@jini-ai/admin/screens/workspace/hooks/workspace-port.hooks";
import type { WorkspaceController } from "@jini-ai/admin/screens/workspace/Workspace";
import { useWorkspace } from "@jini-ai/admin/screens/workspace/hooks/use-workspace.hooks";
import { useAdminLocale } from "@/hooks/use-admin-locale.hooks";
import { describeApiError } from "../rules";
import { t } from "../workspace-i18n";

/**
 * @file The only place under `features/workspace` that reaches `lib/api` — see
 * `@jini-ai/admin/screens/workspace/hooks/workspace-port.hooks` for why the split exists.
 */

/** The live implementation, as a module-level singleton — matches `integrations/jini-admin/redirects-ports.ts`'s `redirectsHostPorts`. */
export const workspaceHostPort = {
  getWorkspace: (_required = {}, _optional = {}) =>
    authenticatedAdminRequest<{ workspace: AdminWorkspace }>({ method: "GET", path: `/workspaces/${WORKSPACE_ID}` }),
  updateWorkspace: ({ patch }: Parameters<WorkspacePort["updateWorkspace"]>[0] = { patch: {} }, _optional = {}) =>
    authenticatedAdminRequest<{ workspace: AdminWorkspace }>({ method: "PATCH", path: `/workspaces/${WORKSPACE_ID}`, body: patch }),
} satisfies WorkspacePort;

/** Seed state for {@link createFakeWorkspacePort}. */
interface FakeWorkspacePortOptions {
  workspace?: AdminWorkspace;
}

const DEFAULT_FAKE_WORKSPACE: AdminWorkspace = {
  id: "fake-ws",
  name: "Fake Workspace",
  slug: "fake-workspace",
  createdAt: new Date(0).toISOString(),
  version: 1,
};

/**
 * An in-memory {@link WorkspacePort} for tests — the fake that lets a test describe "the workspace
 * is named X" directly, instead of hand-building `Response` objects and stubbing global `fetch`.
 * Shipped alongside the real binding per the pattern's "every port gets a fake" rule.
 */
export function createFakeWorkspacePort(options: FakeWorkspacePortOptions = {}): WorkspacePort & {
  /** The fake's current workspace record. */
  readonly current: AdminWorkspace;
} {
  let current = options.workspace ?? DEFAULT_FAKE_WORKSPACE;

  return {
    get current() {
      return current;
    },

    async getWorkspace() {
      return { workspace: current };
    },

    async updateWorkspace({ patch }) {
      current = { ...current, ...patch };
      return { workspace: current };
    },
  };
}

/**
 * Binds the real `/api/.../workspaces/{id}` client — see {@link workspaceHostPort} above.
 *
 * The zero-argument-dependencies half of the `useX(dependencies)` / `useWiredX()` pair, so
 * `Workspace.tsx` composes this and a test composes `useWorkspace` (now
 * `@jini-ai/admin/screens/workspace/hooks/use-workspace.hooks`) with `createFakeWorkspacePort`.
 * This install's locale (`useAdminLocale()`), its workspace dictionary and its error-code copy
 * (`rules.ts`'s `describeApiError`) are injected here, because the shared hook owns none of them.
 */
export function useWiredWorkspace(): WorkspaceController {
  const locale = useAdminLocale();
  const controller = useWorkspace({ port: workspaceHostPort, locale, translate: t, describeError: describeApiError });
  const { saved, workspace, name, slug, setName, setSlug } = controller;
  const submitted = useRef<Pick<WorkspaceController, "name" | "slug"> | null>(null);
  // The server stores the name trimmed and the slug lower-cased, but the shared hook keeps the typed
  // spelling in its drafts, so a save of "  My Site " would leave the form differing from the saved
  // workspace: Save stays enabled and the saved confirmation never shows. Adopt the stored spelling
  // when a save lands. Only a save finishing runs this (`saved` rises once per save), so an unsaved
  // edit made while the workspace reloads in the background is never replaced.
  useEffect(() => {
    const draft = submitted.current;
    if (!saved || !workspace || !draft) return;
    submitted.current = null;
    // The fields stay editable during the request. Normalize only the values that were saved.
    if (name === draft.name) setName(workspace.name);
    if (slug === draft.slug) setSlug(workspace.slug);
  }, [saved, workspace, name, slug, setName, setSlug]);
  return {
    ...controller,
    onSave(event) {
      submitted.current = { name, slug };
      return controller.onSave(event);
    },
  };
}
