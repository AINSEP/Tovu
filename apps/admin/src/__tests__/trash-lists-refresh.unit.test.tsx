import { publishContentRefresh, resetContentRefreshBus } from "@jini-ai/admin/shell/lib/content-refresh-bus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { act, renderHook, waitFor } from "@/__tests__/fetch-query-render";
import { useWiredCollectionEntries } from "@/features/collections/hooks/use-collection-entries.hooks";
import { useWiredCollections } from "@/features/collections/hooks/use-collections.hooks";
import { defaultCollectionEntriesPort, defaultCollectionsPort } from "@/features/collections/collections-host-ports";
import { emailApi } from "@/features/email/email-api";
import { useWiredEmailTemplates } from "@/features/email/email-hooks-host";
import { useWiredMenus } from "@/features/menus/hooks/use-menus.hooks";
import { defaultMenusPort } from "@/features/menus/menus-host-ports";
import { useSkills } from "@/features/skills/skills-host.hooks";
import { createFakeHeldBackThemesPort } from "@/features/themes/hooks/held-back-themes-dependencies.hooks";
import { useHeldBackThemes } from "@/features/themes/hooks/use-held-back-themes.hooks";
import { useWiredUsers } from "@/features/users/hooks/use-wired-users.hooks";
import { defaultUsersPort } from "@/features/users/users-host-binding";

/**
 * @file Every list that offers trash or restore reloads when something outside it (the assistant,
 * another tab) changes content. Screens opt in one by one, so a list without a row here has nothing
 * to say it ever does. Add the row with the list.
 */

const heldBackPort = createFakeHeldBackThemesPort({ themes: [] });
const skillsPort = { listSkills: vi.fn(), enableSkill: vi.fn(), removeSkill: vi.fn() };
const identity = (key: string): string => key;
const noop = (): void => {};

const LISTS: Array<[name: string, spyOnList: () => { mock: { calls: unknown[] } }, useList: () => unknown]> = [
  ["menus", () => vi.spyOn(defaultMenusPort, "listMenus").mockResolvedValue({ items: [] } as never), () => useWiredMenus()],
  ["content types", () => vi.spyOn(defaultCollectionsPort, "listContentTypes").mockResolvedValue({ items: [] }), () => useWiredCollections()],
  [
    "collection entries",
    () => {
      vi.spyOn(defaultCollectionEntriesPort, "listContentTypes").mockResolvedValue({ items: [] });
      return vi.spyOn(defaultCollectionEntriesPort, "listEntries").mockResolvedValue({ items: [] } as never);
    },
    () => useWiredCollectionEntries({ contentTypeKey: "recipe" }),
  ],
  ["email templates", () => vi.spyOn(emailApi, "listTemplates").mockResolvedValue({ templates: [] }), () => useWiredEmailTemplates()],
  ["users", () => vi.spyOn(defaultUsersPort, "listUsers").mockResolvedValue({ users: [] }), () => useWiredUsers()],
  ["skills", () => skillsPort.listSkills.mockResolvedValue([]), () => useSkills({ port: skillsPort })],
  ["held-back themes", () => vi.spyOn(heldBackPort, "list"), () => useHeldBackThemes({ port: heldBackPort, t: identity, onRestored: noop })],
];

beforeEach(() => {
  resetContentRefreshBus();
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: [], roles: [], policies: [], user: { id: "u1" } })));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("lists with trash or restore", () => {
  it.each(LISTS)("%s reloads after an outside content change", async (_name, spyOnList, useList) => {
    const list = spyOnList();
    renderHook(() => useList());
    await waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(0));
    // Let the first load settle, so nothing still in flight can pass for the reload.
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    const loads = list.mock.calls.length;

    act(() => publishContentRefresh());

    await waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(loads));
  });
});
