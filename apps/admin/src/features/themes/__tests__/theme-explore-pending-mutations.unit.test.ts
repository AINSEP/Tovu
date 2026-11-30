import { act, renderHook, waitFor } from "@/__tests__/fetch-query-render";
import { publishContentRefresh, resetContentRefreshBus } from "@jini-ai/admin/shell/lib/content-refresh-bus";
import { afterEach, describe, expect, it } from "vitest";

import { createFakeThemeExplorePort } from "../hooks/theme-explore-dependencies.hooks";
import type { ThemeExplorePort } from "../hooks/theme-explore-port.hooks";
import { useThemeExplore, type ThemeExploreController } from "../hooks/use-theme-explore.hooks";
import { THEME_FILES_RESOURCE } from "../rules";
import { resetThemePreviewRefresh } from "../theme-preview-refresh";

const INDEX = "pages/index.html";
const ABOUT = "pages/about.html";
const STYLE = "css/a.css";
const RENAMED = "css/b.css";

function fixture(_required = {}, _optional = {}): ThemeExplorePort {
  return createFakeThemeExplorePort({
    files: [
      { path: INDEX, group: "page", readable: true, editable: true, resettable: true },
      { path: ABOUT, group: "page", readable: true, editable: true, resettable: true },
      { path: STYLE, group: "style", readable: true, editable: true, resettable: true },
    ],
    contents: { [INDEX]: "Home", [ABOUT]: "About", [STYLE]: "body{}" },
  });
}

/** Capture bytes before the mutation: a real HTTP response can arrive after its file is gone. */
function holdRead({ port, path }: { port: ThemeExplorePort; path: string }, _optional = {}) {
  let release: () => void = () => {};
  let signalStarted: () => void = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { signalStarted = resolve; });
  const read = port.getThemeFile;
  port.getThemeFile = async (args, _options = {}) => {
    const response = await read(args);
    if (args.path !== path) return response;
    signalStarted();
    await gate;
    return response;
  };
  return { started, release };
}

type ControllerRef = { current: ThemeExploreController };

async function renameStyle({ result }: { result: ControllerRef }, _optional = {}): Promise<void> {
  act(() => result.current.startRename(STYLE));
  act(() => result.current.setRenameDraft("b.css"));
  await act(async () => { result.current.commitRename(); });
  await waitFor(() => expect(result.current.notice).toBe(`Renamed to ${RENAMED}`));
}

async function deleteStyle({ result }: { result: ControllerRef }, _optional = {}): Promise<void> {
  act(() => result.current.openDeleteConfirm(STYLE));
  await act(async () => { await result.current.confirmDelete(); });
}

afterEach(() => {
  resetContentRefreshBus();
  resetThemePreviewRefresh();
  window.history.replaceState(null, "", "/");
});

describe("Explore pending selections across file identity changes", () => {
  it.each([
    { change: "rename another file", open: INDEX, after: INDEX },
    { change: "delete another file", open: INDEX, after: INDEX },
    { change: "rename the open file", open: STYLE, after: RENAMED },
    { change: "delete the open file", open: STYLE, after: INDEX },
    { change: "externally remove the open file", open: STYLE, after: INDEX },
  ])("keeps the pending page and its URL when we $change", async ({ change, open, after }) => {
    window.history.replaceState(null, "", "/admin/themes/explore?theme=basic&panel=source#editor");
    const port = fixture();
    const held = holdRead({ port, path: ABOUT });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: key => key } }));
    await waitFor(() => expect(result.current.source).toBe("Home"));
    act(() => result.current.select(open));
    await waitFor(() => expect(result.current.selected).toBe(open));
    await waitFor(() => expect(result.current.sourceLoaded).toBe(true));
    act(() => result.current.setView("html"));
    act(() => result.current.select(ABOUT));
    await held.started;
    if (change.startsWith("rename")) await renameStyle({ result });
    else if (change.startsWith("delete")) await deleteStyle({ result });
    else {
      await port.deleteThemeFile({ themeId: "basic", path: STYLE });
      act(() => publishContentRefresh({ resources: [THEME_FILES_RESOURCE] }));
      await waitFor(() => expect(result.current.files.some(file => file.path === STYLE)).toBe(false));
    }
    expect(result.current.selected).toBe(after);
    expect(result.current.highlightedPath).toBe(ABOUT);
    expect(new URLSearchParams(window.location.search).get("page")).toBe("about");
    await act(async () => { held.release(); });
    await waitFor(() => expect(result.current.source).toBe("About"));
    expect(result.current.selected).toBe(ABOUT);
    expect(result.current.sourceLoaded).toBe(true);
    expect(result.current.error).toBeNull();
    expect(new URLSearchParams(window.location.search).get("panel")).toBe("source");
    expect(window.location.hash).toBe("#editor");
  });

  it("follows a renamed pending stylesheet and ignores the old path's late text", async () => {
    window.history.replaceState(null, "", "/admin/themes/explore?theme=basic&page=index");
    const port = fixture();
    const held = holdRead({ port, path: STYLE });
    const opened: Array<string | null> = [];
    const { result } = renderHook(() => {
      const controller = useThemeExplore({ themeId: "basic", dependencies: { port, t: key => key } });
      opened.push(controller.selected);
      return controller;
    });
    await waitFor(() => expect(result.current.source).toBe("Home"));
    act(() => result.current.setView("html"));
    act(() => result.current.select(STYLE));
    await held.started;
    opened.length = 0;
    await renameStyle({ result });
    await waitFor(() => expect(result.current.selected).toBe(RENAMED));
    expect(result.current.source).toBe("body{}");
    expect(new URLSearchParams(window.location.search).get("file")).toBe(RENAMED);
    expect(new URLSearchParams(window.location.search).get("page")).toBeNull();
    await act(async () => { held.release(); });
    expect(result.current.selected).toBe(RENAMED);
    expect(result.current.sourceLoaded).toBe(true);
    expect(result.current.error).toBeNull();
    expect(opened).not.toContain(STYLE);
  });

  it("follows a pending page rename through its confirmation and updates the short page URL", async () => {
    window.history.replaceState(null, "", "/admin/themes/explore?theme=basic&page=index");
    const port = fixture();
    const held = holdRead({ port, path: ABOUT });
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: key => key } }));
    await waitFor(() => expect(result.current.source).toBe("Home"));
    act(() => result.current.setView("html"));
    act(() => result.current.select(ABOUT));
    await held.started;
    act(() => result.current.startRename(ABOUT));
    act(() => result.current.setRenameDraft("team.html"));
    act(() => result.current.commitRename());
    expect(result.current.pageRenameWarning).toEqual({ path: ABOUT, name: "team.html" });
    expect(result.current.files.some(file => file.path === ABOUT)).toBe(true);
    await act(async () => { await result.current.confirmPageRename(); });
    await waitFor(() => expect(result.current.selected).toBe("pages/team.html"));
    expect(new URLSearchParams(window.location.search).get("page")).toBe("team");
    expect(new URLSearchParams(window.location.search).get("file")).toBeNull();
    await act(async () => { held.release(); });
    expect(result.current.selected).toBe("pages/team.html");
    expect(result.current.source).toBe("About");
    expect(result.current.sourceLoaded).toBe(true);
    expect(result.current.error).toBeNull();
  });

  it("keeps a newer pending click made while a rename request is in flight", async () => {
    window.history.replaceState(null, "", "/admin/themes/explore?theme=basic");
    const port = fixture();
    const held = holdRead({ port, path: ABOUT });
    const rename = port.renameThemeFile;
    let release: () => void = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    port.renameThemeFile = async (args, _optional = {}) => { await gate; return rename(args); };
    const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: key => key } }));
    await waitFor(() => expect(result.current.source).toBe("Home"));
    act(() => result.current.setView("html"));
    act(() => result.current.startRename(STYLE));
    act(() => result.current.setRenameDraft("b.css"));
    act(() => result.current.commitRename());
    await waitFor(() => expect(result.current.renaming).toBe(true));
    act(() => result.current.select(ABOUT));
    await held.started;
    await act(async () => { release(); });
    await waitFor(() => expect(result.current.notice).toBe(`Renamed to ${RENAMED}`));
    expect(result.current.highlightedPath).toBe(ABOUT);
    expect(new URLSearchParams(window.location.search).get("page")).toBe("about");
    await act(async () => { held.release(); });
    await waitFor(() => expect(result.current.source).toBe("About"));
    expect(result.current.selected).toBe(ABOUT);
    expect(result.current.error).toBeNull();
  });

  it.each(["local deletion", "external deletion", "external rename"] as const)(
    "cancels a removed pending target after %s and keeps the open file's typed edits",
    async change => {
      window.history.replaceState(null, "", "/admin/themes/explore?theme=basic&page=index");
      const port = fixture();
      const held = holdRead({ port, path: STYLE });
      const { result } = renderHook(() => useThemeExplore({ themeId: "basic", dependencies: { port, t: key => key } }));
      await waitFor(() => expect(result.current.source).toBe("Home"));
      act(() => result.current.setView("html"));
      act(() => result.current.select(STYLE));
      await held.started;
      // The old editor stays usable until the pending file arrives.
      act(() => result.current.setSource("Home with unsaved edits"));
      if (change === "local deletion") await deleteStyle({ result });
      else {
        if (change === "external rename") await port.renameThemeFile({ themeId: "basic", path: STYLE, name: "b.css" });
        else await port.deleteThemeFile({ themeId: "basic", path: STYLE });
        act(() => publishContentRefresh({ resources: [THEME_FILES_RESOURCE] }));
        await waitFor(() => expect(result.current.files.some(file => file.path === STYLE)).toBe(false));
      }
      expect(result.current.highlightedPath).toBe(INDEX);
      expect(new URLSearchParams(window.location.search).get("page")).toBe("index");
      expect(new URLSearchParams(window.location.search).get("file")).toBeNull();
      await act(async () => { held.release(); });
      expect(result.current.selected).toBe(INDEX);
      expect(result.current.source).toBe("Home with unsaved edits");
      expect(result.current.sourceLoaded).toBe(true);
      expect(result.current.dirty).toBe(true);
      expect(result.current.error).toBeNull();
    },
  );
});
