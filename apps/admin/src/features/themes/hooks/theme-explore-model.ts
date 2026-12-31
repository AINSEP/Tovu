import { isOpenFileLoaded } from "./theme-explore-open-file.hooks";
import type { ThemeFileGroup } from "../api/themes-api.types";
import type { ThemePageSlugCollision } from "@jini-ai/admin/pages/hooks/theme-pages-port.hooks";

export type ThemeExploreView = "preview" | "html";

/** One entry in the Explore file list. */
export interface ThemeExploreFile {
  /** Path relative to the theme root, e.g. `pages/about.html` or `css/styles.css`. */
  path: string;
  /** What to show in the list. */
  label: string;
  kind: ThemeFileGroup;
  /** Whether the raw source can be fetched/displayed as text at all. False only for binary assets
   *  (images, fonts) — `readFileSync(…, "utf8")` on those returns mojibake. Independent of
   *  `editable`: a script is readable (you can look at it) but not editable (you can't save it). */
  readable: boolean;
  /** Whether the file can be SAVED — false for binaries (which are also not `readable`) and for
   *  read-only groups (`script`, `other`) even though those stay `readable`. 2026-08-11: this used
   *  to be the same flag as `readable` (`editable`), which meant "make scripts read-only" had no way
   *  to also keep them viewable without a bigger change than the ask called for — splitting the two
   *  concepts is what unblocks that. */
  editable: boolean;
  /** Inherited bundled template source; the loader supplies it read-only. */
  inherited?: boolean;
  /** False for files the author added, which have no original to restore from. */
  resettable: boolean;
  /**
   * Whether the file's bytes differ from its catalog original — `null` exactly when `resettable` is
   * false, since with no original there is nothing to be modified FROM. Straight from the server's
   * byte comparison (`explore.ts`'s `describeThemeFile`), so a CRLF-only difference counts. Decides
   * whether Reset is offered ({@link canResetThemeFile}) and whether the file list marks the file
   * ({@link isThemeFileModified}).
   */
  modified: boolean | null;
  /**
   * Whether this file is currently a publicly reachable page — `null` for every file the question
   * does not apply to at all (every non-page file, plus a page that is `index`/`404` or a declared
   * Post/Page template shell), so the publish-row control (`ThemeExplore.tsx`) can tell "no publish
   * state for this file" apart from an actual off state, the same `readable`/`editable` split
   * pattern this file already uses for a different pair of questions. `true`/`false` for a real
   * standalone page, straight from the server's own `isStandaloneThemePage` — this can never drift
   * from what public routing actually does.
   */
  published: boolean | null;
  /**
   * The live content record occupying this page's own slug, or `null` for every file `published`
   * is also `null` for (same candidate-page gate) plus a real candidate page with no such record.
   *
   * A page can read `published: true` here and STILL not be what a visitor gets — or read
   * `published: false` and still resolve to someone ELSE's content — because
   * `resolveMarketingPageOrOverride` (`server/inbound/public-http/routes/site/pages.ts`) lets a live
   * Post/Page row at the same slug win independent of this toggle. `ThemeExplorePublishToggle`
   * surfaces this as its own warning precisely BECAUSE toggling this switch does not, by itself,
   * determine what a visitor sees at this URL.
   */
  collidingContent: ThemePageSlugCollision | null;
}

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
