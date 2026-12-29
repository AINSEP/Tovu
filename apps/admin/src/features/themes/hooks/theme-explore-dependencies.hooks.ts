import { themesApi } from "@/features/themes/api/themes-api";
import type { ThemeExploreDetailResponse, ThemeExploreFileEntry, ThemeExplorePort } from "./theme-explore-port.hooks";

/**
 * @file The only place under `features/themes` that reaches `lib/api` for the six
 * `ThemeExplorePort` routes — see `theme-explore-port.hooks.ts` for why the split exists.
 */

/** The live implementation, as a module-level singleton — matches `integrations/jini-admin/redirects-ports.ts`'s `redirectsHostPorts`. Each method narrows the real route's wider response down
 *  to what the port declares (see `theme-explore-port.hooks.ts`'s own doc comment on why). */
export const defaultThemeExplorePort: ThemeExplorePort = {
  getThemeDetail: ({ themeId }, _optional = {}) => themesApi.getThemeDetail({ themeId }),
  getThemeFile: ({ themeId, path }, _optional = {}) => themesApi.getThemeFile({ themeId, path }),
  putThemeFile: ({ themeId, path, content }, optional = {}) => themesApi.putThemeFile({ themeId, path, content }, optional),
  resetThemeFile: ({ themeId, path }, _optional = {}) => themesApi.resetThemeFile({ themeId, path }),
  saveThemeOriginal: ({ themeId }, _optional = {}) => themesApi.saveThemeOriginal({ themeId }),
  renameThemeFile: ({ themeId, path, name }, _optional = {}) => themesApi.renameThemeFile({ themeId, path, name }),
  copyThemeFile: ({ themeId, path }, _optional = {}) => themesApi.copyThemeFile({ themeId, path }),
  deleteThemeFile: ({ themeId, path }, _optional = {}) => themesApi.deleteThemeFile({ themeId, path }),
  setPagePublished: ({ themeId, page, published }, _optional = {}) => themesApi.setThemePagePublished({ themeId, page, published }),
};

/** Seed state for {@link createFakeThemeExplorePort}. */
interface FakeThemeExplorePortOptions {
  detail?: Omit<ThemeExploreDetailResponse, "files">;
  files?: ThemeExploreFileEntry[];
  /** File contents keyed by path — what `getThemeFile`/successful saves/resets resolve to. */
  contents?: Record<string, string>;
}

function fakeThemeContents({ contents }: { contents: Map<string, string> }): Pick<ThemeExplorePort, "getThemeFile" | "putThemeFile" | "resetThemeFile"> {
  return {
    async getThemeFile({ themeId: _themeId, path }, _optional = {}) {
      const content = contents.get(path);
      if (content === undefined) throw new Error(`fake theme file not found: ${path}`);
      return { content };
    },

    async putThemeFile({ themeId: _themeId, path, content }, _optional = {}) {
      contents.set(path, content);
      return { path, bytes: content.length };
    },

    async resetThemeFile({ themeId: _themeId, path }, _optional = {}) {
      const original = contents.get(path) ?? "";
      return { content: original };
    },
  };
}

/**
 * An in-memory {@link ThemeExplorePort} for tests — lets a test describe "this theme has these
 * files, this one has this source" directly, instead of hand-building `Response` objects and
 * stubbing global `fetch`. Shipped alongside the real binding per the pattern's "every port gets a
 * fake" rule.
 */
export function createFakeThemeExplorePort(options: FakeThemeExplorePortOptions = {}): ThemeExplorePort {
  let detail = options.detail ?? { id: "basic", name: "Basic", tier: "declarative", status: "active", errors: [], hasOriginal: true };
  let files = [...(options.files ?? [{ path: "pages/index.html", group: "page" as const, readable: true, editable: true, resettable: true }])];
  const contents = new Map(Object.entries(options.contents ?? { "pages/index.html": "<html></html>" }));

  return {
    async getThemeDetail() {
      return { ...detail, files: [...files] };
    },

    ...fakeThemeContents({ contents }),

    /** Like the server: refused when there already is one; afterwards every file is resettable. */
    async saveThemeOriginal({ themeId }, _optional = {}) {
      if (detail.hasOriginal) throw new Error(`theme '${themeId}' already has a stored original`);
      detail = { ...detail, hasOriginal: true };
      files = files.map((f) => ({ ...f, resettable: true }));
      return { saved: true };
    },

    async renameThemeFile({ themeId: _themeId, path, name }, _optional = {}) {
      const nextPath = path.slice(0, path.lastIndexOf("/") + 1) + name;
      const content = contents.get(path);
      if (content !== undefined) {
        contents.delete(path);
        contents.set(nextPath, content);
      }
      files = files.map((f) => (f.path === path ? { ...f, path: nextPath } : f));
      return { path: nextPath };
    },

    async copyThemeFile({ themeId: _themeId, path }, _optional = {}) {
      const base = path.slice(path.lastIndexOf("/") + 1);
      const dot = base.lastIndexOf(".");
      const copyName = dot > 0 ? `${base.slice(0, dot)}-1${base.slice(dot)}` : `${base}-1`;
      const nextPath = path.slice(0, path.lastIndexOf("/") + 1) + copyName;
      const original = files.find((f) => f.path === path);
      if (original) files = [...files, { ...original, path: nextPath }];
      const content = contents.get(path);
      if (content !== undefined) contents.set(nextPath, content);
      return { path: nextPath };
    },

    async deleteThemeFile({ themeId: _themeId, path }, _optional = {}) {
      files = files.filter((f) => f.path !== path);
      contents.delete(path);
      return { path };
    },

    async setPagePublished({ themeId: _themeId, page, published }, _optional = {}) {
      // Same basename-minus-`.html` derivation `explore.ts`'s `pageIdForPagePath` uses — a fake
      // stand-in for that lookup, not a second copy of the real predicate this port has no business
      // re-implementing.
      const target = files.find((f) => f.group === "page" && f.path.slice(f.path.lastIndexOf("/") + 1) === `${page}.html`);
      if (!target) throw new Error(`fake theme page not found: ${page}`);
      files = files.map((f) => (f === target ? { ...f, published } : f));
      return { page, published };
    },
  };
}
