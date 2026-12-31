import { isOpenFileLoaded } from "./theme-explore-open-file.hooks";
import type { ThemeExploreFile, ThemeExploreView } from "./use-theme-explore.hooks";

/** The editor state a content-refresh read of the open file is checked against (see
 *  {@link shouldAdoptRefreshedText}). */
export interface OpenFileSnapshot {
  themeId: string;
  selected: string | null;
  source: string;
  savedSource: string;
  loadedFile: { themeId: string; path: string } | null;
}

/**
 * Whether `a` and `b` have the same theme and file open.
 *
 * @complexity O(1).
 */
export function isSameOpenFile(a: OpenFileSnapshot, b: OpenFileSnapshot): boolean {
  return a.themeId === b.themeId && a.selected === b.selected;
}

export function hasSameLoadedBuffer(current: OpenFileSnapshot, selected: string, loadedFile: OpenFileSnapshot["loadedFile"]): boolean {
  return current.selected === selected && current.loadedFile === loadedFile;
}

export function isUnchangedOpenSource(current: OpenFileSnapshot, started: OpenFileSnapshot): boolean {
  return isSameOpenFile(current, started) && current.source === started.source;
}

/**
 * The open file's path when a content refresh may re-read its text: the file is loaded and has no
 * unsaved edits. `null` otherwise, so unsaved edits are never read over, and a file that is not loaded
 * stays with the file-read effect.
 *
 * @complexity O(s) in the text length, for the buffer comparison.
 */
export function refreshableOpenFilePath(open: OpenFileSnapshot): string | null {
  if (!isOpenFileLoaded({ loaded: open.loadedFile, themeId: open.themeId, selected: open.selected })) return null;
  return open.source === open.savedSource ? open.selected : null;
}

/**
 * Whether a content-refresh read of the open file, started at `started`, may put `content` in the
 * editor now that the editor is at `current`. Only when the same file is still open and loaded, it has
 * no unsaved edits, no Save, Reset or read has changed its saved text since the read started (that text
 * is newer than the read), and `content` differs from it.
 *
 * @complexity O(s) in the text length, for the string comparisons.
 */
export function shouldAdoptRefreshedText({
  started,
  current,
  content,
}: {
  started: OpenFileSnapshot;
  current: OpenFileSnapshot;
  content: string;
}): boolean {
  if (!isSameOpenFile(current, started) || !isOpenFileLoaded({ loaded: current.loadedFile, themeId: started.themeId, selected: started.selected })) {
    return false;
  }
  return (
    current.source === current.savedSource &&
    current.savedSource === started.savedSource &&
    content !== current.savedSource
  );
}

/**
 * Whether `select` holds a click on `path` until that file's text is read, instead of opening it at
 * once. Only in the HTML view, only for a readable file other than the open one, and only while the
 * open file's text is loaded: that text stays on screen, editable and saveable as itself, until the
 * clicked file's text lands and both swap in one render. Opening at once shows the empty read-only
 * unloaded source for the whole read (2026-09-14 owner bug: "Theme editor goes blank and read-only
 * briefly on every file load"). With nothing loaded there is nothing better to show, and the Preview
 * view shows no source, so those still open at once.
 *
 * Also decides a `?file=`/`?page=` reselect, through {@link requestedSelectionMove}.
 *
 * @complexity O(1).
 */
export function shouldAwaitFileText({
  view,
  file,
  path,
  selected,
  sourceLoaded,
}: {
  view: ThemeExploreView;
  file: ThemeExploreFile | undefined;
  path: string;
  selected: string | null;
  sourceLoaded: boolean;
}): boolean {
  return view === "html" && file?.readable === true && path !== selected && sourceLoaded;
}

/**
 * The file the file-read effect is for: a click `select` is holding in `themeId`, else `selected`. A
 * hold from another theme is ignored, so a theme switch never reads the old theme's click against the
 * new one.
 *
 * @complexity O(1).
 */
export function readPathFor(
  { pending, themeId, selected }: { pending: { themeId: string; path: string } | null; themeId: string; selected: string | null },
  _options = {},
): string | null {
  return pending !== null && pending.themeId === themeId ? pending.path : selected;
}

/** `OpenFileSnapshot` plus the view: what a `?file=`/`?page=` reselect decides against (see {@link requestedSelectionMove}). */
export interface SelectionHoldSnapshot extends OpenFileSnapshot {
  view: ThemeExploreView;
}

/** Whether `files` lists `path` as a readable file. `null` never is.
 *
 * @complexity O(n) in `files.length`.
 */
function isListedReadable({ files, path }: { files: ThemeExploreFile[]; path: string | null }, _options = {}): boolean {
  return path !== null && files.find((f) => f.path === path)?.readable === true;
}

export type RequestedSelectionMove = { kind: "skip" } | { kind: "hold"; path: string } | { kind: "open"; path: string | null };

/**
 * What the initial-load effect does with the path `?file=`/`?page=` (or the default) resolved to, once `files` (the new
 * listing) has landed. `skip` when a click landed after the load started on this same theme's listing: the click is newer
 * and owns the selection. `hold` exactly when `select` would hold a click (see {@link shouldAwaitFileText}), and only while
 * the open file is still listed as readable, so the text kept on screen still has an entry to save to. `open` otherwise.
 * `open` is also the answer for a first load and a theme switch.
 *
 * @complexity O(n) in `files.length`.
 */
export function requestedSelectionMove({
  themeId,
  path,
  files,
  open,
  clickedSinceLoad,
  listedThemeId,
}: {
  themeId: string;
  path: string | null;
  files: ThemeExploreFile[];
  open: SelectionHoldSnapshot;
  clickedSinceLoad: boolean;
  listedThemeId: string | null;
}): RequestedSelectionMove {
  if (clickedSinceLoad && listedThemeId === themeId) return { kind: "skip" };
  if (path === null || !isListedReadable({ files, path: open.selected })) return { kind: "open", path };
  const hold = shouldAwaitFileText({
    view: open.view,
    file: files.find((f) => f.path === path),
    path,
    selected: open.selected,
    sourceLoaded: isOpenFileLoaded({ loaded: open.loadedFile, themeId: themeId, selected: open.selected }),
  });
  return hold ? { kind: "hold", path } : { kind: "open", path };
}
