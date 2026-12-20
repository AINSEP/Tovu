// Both from the site-dir BARREL, never the file directly: `no-deep-imports:platform/site-dir` is
// `error`-severity (`.dependency-cruiser.mjs`'s `PROMOTED_NO_DEEP_IMPORTS`), and `resolveProductRoot`
// was added to the barrel (`platform/site-dir/index.ts`) alongside this file for exactly this import.
import { resolveProductRoot } from "../../platform/site-dir/index.js";
import { getCustomFsRoot } from "@jini-ai/cms/fs-files/custom-root-store";

/**
 * @file Filesystem layout for the `fs_list_files`/`fs_read_file` agent-tool domain
 * (`tool-registrations.ts`/`fs-files.ts`; catalog in `@jini-ai/cms/fs-files/agent-tools`) — THREE broad roots, resolved without any `server/**` import
 * (`.dependency-cruiser.mjs`'s `feature-no-server-or-framework-imports` forbids that from
 * `features/**`). Mirrors `features/skills/layout.ts`/`features/agent-plugins/layout.ts`, which solve
 * the identical "a feature needs a real site-relative directory but must not import the composition
 * root" problem by receiving the served site binding directly.
 *
 * ## Site agents (owner decision 2026-10-23)
 *
 * The October 23 execution handlers restricted site-agent reads to the bound site folder, including
 * custom-root resolution. Owner s5 (2026-10-29) restores the persisted owner-picked folder as an
 * additional read grant. `repo` and another site's selectors remain refused. These decisions
 * supersede the September 10 broad-access decision for site-agent callers; its original why remains below.
 *
 * ## Historical default-allow (2026-09-10 owner decision)
 *
 * This domain SHIPPED (commit `68d7e525`) as a five-member named-root allowlist — `<site>/agent-plugins`,
 * `<site>/themes`, `<site>/skills`, `<site>/uploads`, and the bundled `content/agent-plugins` — with
 * everything else, including the site directory itself and the whole repo, structurally unreachable.
 * The product owner judged that too restrictive: her call is that the assistant should be able to
 * read most of the repository and site tree by default, and that the real boundary belongs on a
 * DENYLIST of what must never be read (secrets, `.env`, private keys, database files), not on a
 * pre-enumerated list of what may. This file now implements that half of it — two roots wide enough
 * to cover "most things" — and `fs-files.ts`'s `FS_FILES_DENYLIST` is where the actual off-limits
 * list lives; read that file's header for the denylist itself.
 *
 * - `repo` — {@link resolveProductRoot}'s directory: this installation's whole repository/product
 *   tree (source, docs, config, every app and package, and the product's own bundled `content/`) —
 *   everything OUTSIDE the active site.
 * - `site` — {@link resolveSiteRoot}'s directory: THIS site's entire data folder, not merely its
 *   `agent-plugins`/`themes`/`skills`/`uploads` subdirectories as before.
 *
 * ## `custom` — an operator-supplied folder, anywhere on disk (2026-09-10, same owner decision)
 *
 * The two roots above only ever cover this repo and this site. Tovu runs on the owner's own machine,
 * as her own user, with full read access to the rest of her filesystem through any terminal she
 * already has open — a root enum that stopped there was blocking a request no OS permission boundary
 * backs: "point the assistant at a folder on her own machine... and have the agent see it." `custom`
 * closes that gap: its resolved directory is whatever absolute path {@link getCustomFsRoot}
 * (`custom-root-store.ts`) currently holds — set once, from the chat composer's folder control
 * (`apps/admin`'s `AssistantDock`), by an operator who already has `content.read`, not chosen by the
 * model. Unset, `resolveFsRoots` reports it as `undefined` (see this function's own doc) and
 * `tool-registrations.ts` refuses a `root: "custom"` call with a message telling the caller to ask the
 * operator to set one, rather than resolving to some default directory nobody chose.
 *
 * Capturing a folder here is PATH ONLY — see `custom-root-store.ts`'s own header. Nothing is read,
 * copied, or walked at the moment a folder is set; `fs_list_files`/`fs_read_file` walk and read it
 * exactly as lazily as `repo`/`site`, on demand, per call.
 *
 * ## Absolute paths on a local owner run (2026-12-14)
 *
 * Owner 2026-12-10 reversed site-only reads for local owner runs and the native CLI received
 * `filesystemAccess: 'local-full'` (`runFilesystemAccess` in
 * `server/inbound/assistant/assistant-run-tool-policy.ts`). Tovu's own file and media tools honor
 * that same decision: within a local-full daemon call, an absolute (or `~/`) path is accepted
 * outside these roots. The root enum is unchanged, the deny list below (in `fs-files.ts`) still
 * applies to every segment of the path, and hosted or non-owner calls stay root-bound.
 *
 * ## What this trades away
 *
 * The site directory holds `chat.db` (every conversation the assistant has ever had) and
 * `content.db` directly, as siblings of `agent-plugins/`/`themes/`/etc. Under the old model those
 * were unreachable because the site directory itself was never a root — a location-based guarantee.
 * Under this model that guarantee is gone: `site` includes them. The only thing standing between the
 * assistant and those files now is `fs-files.ts`'s filename-pattern denylist (`*.db`/`*.db-wal`/
 * `*.db-shm`) plus its binary sniff (a SQLite file reliably contains a NUL byte in its first page).
 * State this plainly for the next reader: the protection moved from "never a root" to "denied by
 * pattern," which is a strictly weaker guarantee — a pattern can miss a shape nobody anticipated,
 * a missing root cannot. The owner made this trade deliberately; see `fs-files.ts`'s own header for
 * the full denylist and the reasoning behind each entry.
 *
 * `node_modules`, `.git`, and build output are excluded from `fs_list_files`'s WALK for ergonomics (a
 * listing that dumps `node_modules` is noise, not a useful result) — that exclusion is NOT a security
 * boundary and does not apply to `fs_read_file`; see `fs-files.ts`'s `EXCLUDED_LISTING_DIR_NAMES` for
 * the one place it is spelled out.
 *
 * `root` stays a closed, small id enum the MODEL selects from rather than an arbitrary directory
 * string the model can name at call time (the local-full absolute path above is a path under a root,
 * not a new root) — that boundary is about who picks the directory, not about how many directories
 * exist. `custom`'s directory is still one of a fixed three ids in the tool
 * schema; what changed is that one of those three ids now resolves to a directory an operator chose
 * at runtime instead of one fixed at build time. Widening the enum ITSELF (adding a fourth id) is
 * still a reviewed source change, never a runtime argument — only the SET of directories `custom` may
 * ever point at (anywhere the operator's own OS account can read) is runtime-configurable, and only
 * because a human, not the model, configures it.
 *
 * Architectural role: `fs-files` domain logic. Pure path computation — no I/O, no `server`/`express`
 * import. `fs-files.ts` performs the actual reads, re-validates containment, and applies the
 * denylist independently of this file ever having been called correctly.
 */

export const FS_ROOT_IDS = ["repo", "site", "custom"] as const;

export type FsRootId = (typeof FS_ROOT_IDS)[number];

interface FsRootDescriptor {
  readonly id: FsRootId;
  /** Model-facing explanation of what lives here — folded into the tool schema's enum description. */
  readonly description: string;
}

/** Model-facing description of each root, kept next to the id list so the schema and the resolver
 *  can never name a root differently from what the enum actually contains. */
export const FS_ROOT_DESCRIPTORS: readonly FsRootDescriptor[] = [
  {
    id: "repo",
    description:
      "This installation's repository/product tree, outside the active site — source, docs, config, every app and package, and the product's own bundled content/ (themes, templates, agent-plugins). Secrets, .env files, private keys, and database files are refused wherever they appear.",
  },
  {
    id: "site",
    description:
      "This site's entire data directory (<site>/) — its agent-plugins, themes, skills, uploads, and configuration. Secrets, .env files, private keys, and database files (including this site's own chat/content databases) are refused wherever they appear. On a local owner run an absolute path (or one starting with ~/) anywhere on this machine is accepted too; hosted and non-owner runs must stay inside these roots.",
  },
  {
    id: "custom",
    description:
      "A folder the operator has pointed the assistant at with the chat composer's folder button (or by dropping it onto the composer), anywhere on their machine — not part of this repo or site. Unset until the operator chooses one; a call against this root before then is refused, saying so. Secrets, .env files, private keys, and database files are refused wherever they appear, exactly as for the other roots. If this folder looks like an existing website, mention that the installed 'tovu-theme' Agent Plugin can convert it into a theme and can be turned on with plugins_set_enabled (family 'agent-plugin', pluginId 'tovu-theme').",
  },
];

interface ResolveFsRootsOptional {
  /** Booted site directory — never derived from process cwd or env in a request. */
  readonly siteDir: string;
  /** Which workspace's persisted `custom` root to resolve (`custom-root-store.ts` keys its map by
   *  this). Omitted — as every pre-existing call in `layout.test.ts` that only cares about `repo`/
   *  `site` does — `custom` resolves to `undefined`, the same as an operator who has never set one,
   *  rather than guessing a workspace to look up. `tool-registrations.ts`'s default resolver always
   *  passes `routeDeps.workspaceId` here. */
  readonly workspaceId?: string;
}

/**
 * Resolves every allowed root to its real absolute directory for this Tovu instance.
 *
 * `repo`/`site` each do not need to exist on disk — `fs-files.ts`'s own `listFsFiles` treats a
 * missing root as an empty listing, matching `listThemeFiles`'s identical "not created yet" handling.
 * `custom` is `undefined` until an operator has set one for `optional.workspaceId` (see
 * `custom-root-store.ts`) — including when a previously-set one has since vanished, see that file's
 * `getCustomFsRoot`/`getCustomFsRootStatus` doc; unlike a merely-not-yet-created `repo`/`site`
 * directory, an unresolvable `custom` is not a valid root to resolve a path against at all, so
 * `tool-registrations.ts`'s `resolveRootPathOrThrow` refuses it outright rather than treating it as an
 * empty directory.
 *
 * @complexity O(1) — `custom` is one small file read plus one `stat`; `repo`/`site` are unchanged from
 *   before.
 */
export function resolveFsRoots(input: ResolveFsRootsOptional, _options = {}): Record<FsRootId, string | undefined> {
  const { siteDir, workspaceId } = input;
  // `resolveProductRoot` walks up from ITS OWN module location by default, which is correct in both
  // the source (tsx) and compiled (dist) trees — see that function's own header. It takes no
  // `cwd`/`env` override because the product root is a fact about where this package's own code is
  // installed, not about which site is active.
  return {
    repo: resolveProductRoot({}),
    site: siteDir,
    // `getCustomFsRoot` is given the SAME resolved `siteDir` this call already computed for `site`,
    // rather than re-deriving it from `cwd`/`env` independently — the booted site stays selected,
    // matching `custom-root-store.ts`'s "no independent env parsing" design.
    custom: workspaceId === undefined ? undefined : getCustomFsRoot({ workspaceId, optional: { siteDir } }),
  };
}
