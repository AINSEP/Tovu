import Highlight from "@tiptap/extension-highlight";
import Subscript from "@tiptap/extension-subscript";
import Superscript from "@tiptap/extension-superscript";
import { TextStyle, Color, BackgroundColor, FontFamily, FontSize, LineHeight } from "@tiptap/extension-text-style";
import Typography from "@tiptap/extension-typography";
import CodeBlockLowlight from "@tiptap/extension-code-block-lowlight";
import { createLowlight, common } from "lowlight";
import Youtube from "@tiptap/extension-youtube";
import Mention from "@tiptap/extension-mention";
import { CharacterCount } from "@tiptap/extensions";
import InvisibleCharacters from "@tiptap/extension-invisible-characters";
import { Table, TableRow, TableCell, TableHeader } from "@tiptap/extension-table";
import { TaskList, TaskItem } from "@tiptap/extension-list";

import { MediaImage } from "@/lib/media-image-extension";
import { Media } from "@/lib/media-embed-extension";
import { WidgetEmbed } from "@/lib/widget-embed-extension";

/**
 * @file The body nodes and marks every rich-text editor here shares, so a document written in one
 * keeps its formatting in another. Each editor adds its own StarterKit, TextAlign and input chrome.
 */

/**
 * Registers lowlight's `common` grammar set once at module load (2026-08-11, code-block
 * highlighting) — `createLowlight` builds a language registry, not per-editor state, so this is a
 * plain module-level singleton rather than something built inside the hook on every mount.
 * `common` (not `all`): a curated, smaller set of the languages an author actually reaches for
 * (js/ts/python/bash/json/css/…) — `all` registers every `highlight.js` grammar and would bloat
 * this bundle for languages nothing in `rules.ts`'s `CODE_LANGUAGE_OPTIONS` even offers picking.
 */
const lowlight = createLowlight(common);

export const CONTENT_BODY_EXTENSIONS = [
  // `multicolor: true` (2026-08-11, owner: "anything and everything i can get") — allows a
  // `color` attr on the mark rather than a single fixed highlight color. The toolbar button
  // below is a plain toggle only (no color picker, matching Bold/Italic's own simplicity), so
  // in practice this ships with NO `color` attr and renders through the browser's own `<mark>`
  // default (yellow) — `multicolor: true` is still set so a `color` attr from anywhere else
  // (pasted content, a future richer picker) round-trips instead of being schema-rejected. See
  // `render.ts`'s `"highlight"` mark case for the public-render half.
  Highlight.configure({ multicolor: true }),
  Subscript,
  Superscript,
  // `Color`/`BackgroundColor` are both `Extension`s that attach a global attribute to the
  // shared `textStyle` mark (`TextStyle`, the actual mark carrying `<span>` in the doc) rather
  // than marks of their own — one mark can carry `color` and `backgroundColor` at once. See
  // `render.ts`'s `"textStyle"` case for the public-render half, including why the two style
  // declarations are combined into one `style=""` attribute there rather than nesting two spans.
  TextStyle,
  Color,
  BackgroundColor,
  // Same shared-`textStyle`-mark shape as Color/BackgroundColor just above — all five style
  // extensions default `types: ["textStyle"]`, so no `.configure()` call is needed for any of
  // them. The toolbar's font-family/size/line-height controls are closed `<select>` dropdowns
  // (not free text), so every value they can produce is one of a small preset list — the
  // renderer's own allowlist (`safeCssFontFamily`/`safeCssLength`, render.ts) still exists as
  // defense-in-depth against `bodyJson` written some other way, same reasoning `safeCssColor`'s
  // own doc gives.
  FontFamily,
  FontSize,
  LineHeight,
  // Typography (2026-08-11) — an `Extension`, not a mark or node: pure `textInputRule`s that
  // replace a typed pattern (`--`, `...`, a straight quote after whitespace, `(c)`, …) with the
  // matching Unicode character (em dash, ellipsis, curly quote, ©, …) AS THE AUTHOR TYPES IT.
  // The result is plain text in a `text` node — `render.ts` needed no new case, since its
  // existing `"text"` case already `escapeHtml`s and emits whatever Unicode the doc carries.
  Typography,
  // Code block syntax highlighting (2026-08-11, coordinator MSG #1, option (c)) — highlights
  // in-browser via `lowlight` (module-level singleton above); only `attrs.language` is ever
  // persisted to `bodyJson`, never the highlighted markup itself. See `render.ts`'s `"codeBlock"`
  // case for the public-render half: it emits the language as a `class="language-X"` token and
  // does nothing further — no server-side highlighter dependency, per the coordinator's own
  // stated reasoning for rejecting options (a)/(b).
  CodeBlockLowlight.configure({ lowlight }),
  CharacterCount,
  // Focus: REMOVED 2026-08-12, the same day it was added as a "low-priority free extra". Its
  // `.has-focus` decoration rendered a left rule on the focused block; the owner saw it live and
  // asked what the black lines were for, which answers whether the affordance was wanted. The
  // caret already marks the focused block. Registering it without the CSS would leave a class
  // toggling in the DOM with no effect — the same dead-weight argument that got UniqueID and
  // TableOfContents dropped in that same pass — so the extension goes with the rule.
  // InvisibleCharacters (2026-08-12, B2 — confirmed MIT) — same editor-only-chrome, no-doc-
  // vocabulary shape as Focus just above (a DECORATION showing a middle-dot for spaces/a pilcrow
  // for paragraph breaks, never written to `bodyJson`). `visible: false` overrides the
  // extension's own default (`true`) deliberately: there is no toolbar button wired up in this
  // pass to toggle it (out of scope for a "low-priority free extra" — a real toggle control is
  // its own small UI decision, not an extension-registration one), so defaulting to `true` would
  // make every space/paragraph mark in the editor permanently visible with no way to turn it back
  // off — an uninvited, surprising visual change nobody asked for. Registered inert-but-available
  // (`editor.commands.toggleInvisibleCharacters()` already works from a console or a future
  // toolbar button) rather than left uninstalled, matching `Mention`'s own precedent above
  // (registered so the node type/command exist, even before every trigger path is wired).
  InvisibleCharacters.configure({ visible: false }),
  // Table (2026-08-11) — `resizable: false` (the extension's own default, kept explicit here
  // rather than relied on implicitly) since `render.ts`'s `"table"` case emits a plain
  // `<table>` with no `<colgroup>`; a resizable editor would let an author set column widths
  // this renderer then silently drops, a worse gap than not offering resize at all. See that
  // case's own comment for the full scope-limit disclosure.
  Table.configure({ resizable: false }),
  TableRow,
  TableCell,
  TableHeader,
  // TaskList/TaskItem (2026-08-11) — `@tiptap/extension-list`'s own bullet/ordered/list-item
  // machinery is deliberately NOT imported from this same package: `StarterKit` above already
  // bundles those three, and importing this package's own copies alongside would register two
  // competing implementations of the same node names. `nested: false` is `TaskItem`'s own
  // default (kept explicit rather than relied on implicitly) — see `render.ts`'s `"taskItem"`
  // case for what that means for the public render.
  TaskList,
  TaskItem.configure({ nested: false }),
  // YouTube (2026-08-11, coordinator MSG #1 licensing sweep — confirmed MIT) — inline defaults
  // kept (no `.configure()`): `render.ts`'s `"youtube"` case ignores the node's own stored
  // `width`/`height` anyway (a responsive CSS box replaces them), so there is nothing this
  // config would change that the public render would ever see.
  Youtube,
  // Mention (2026-08-11, coordinator MSG #1 licensing sweep) — "mention another post". Left
  // at its own default `suggestion: {}` deliberately: `@tiptap/suggestion`'s own default
  // `render = () => ({})` (confirmed against the installed dist) means typing "@" triggers the
  // suggestion state machine internally but renders nothing — no half-built live-filter popup.
  // Mentions are inserted instead through the toolbar's own picker `<select>` + button
  // (`PostEditor.tsx`, reading `mentionablePosts` below), the same "closed picker, not a typed
  // trigger" idiom `CODE_LANGUAGE_OPTIONS`/`FONT_FAMILY_OPTIONS` already use elsewhere on this
  // toolbar — registering the extension here is what makes the `mention` node type/schema exist
  // and `insertContent({ type: "mention", ... })` valid, independent of the "@" trigger path.
  Mention,
  MediaImage,
  // Media (2026-09-11, generic media node) — see `lib/media-embed-extension.tsx`'s own file
  // header for the full "one node, dispatch by content type" reasoning. Registered alongside
  // `MediaImage`, not in place of it: `image` stays exactly as it is for backward compatibility
  // (pre-existing `bodyJson`) and for `PostEditor.tsx`'s "Img by URL" toolbar button (its
  // legacy `src`-only `setImage`), which is explicitly out of this feature's scope. `handleFileDrop`/`handleFilePaste` and
  // `EmbedInsertControl`'s "Media" picker (below/`components/EmbedInsertControl`) now insert
  // THIS node type going forward, so a dropped/pasted/picked video asset actually plays instead
  // of rendering the broken `<img>` an `image`-typed ref would produce for the same asset.
  Media,
  WidgetEmbed,
];
