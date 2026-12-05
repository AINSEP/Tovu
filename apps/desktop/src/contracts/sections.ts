/**
 * The Runner top nav's sections, and the `desktop.*` tool surface the left-hand chat
 * drives them with.
 *
 * Two chats exist in this app and they must never blur:
 *
 *   - The LEFT chat is Runner's operator agent. It owns the fleet. Its tools are
 *     the `desktop.*` verbs declared here.
 *   - The RIGHT chat is Tovu's own site assistant, which arrives with the Tovu
 *     admin mounted into the main content area. It owns one site's content.
 *
 * ADR-014 fixes the direction: Runner composes site tools plus its own; Tovu never
 * imports Runner tools. Keeping every verb below under a `desktop.` prefix is what
 * makes that boundary mechanical instead of a convention — a site tool can never
 * collide with a fleet tool, so the left chat cannot accidentally edit a post.
 *
 * The converse half of that sentence used to read "and the right chat cannot stop a
 * process", with the prefix as the reason, then (ADR-061) a second, narrower allowlist
 * kept it away from the rest. Both claims were stale as of
 * 2026-08: the operator decided the two chats should carry identical capability (single
 * developer, single-user desktop app, no second party on either side of the Runner↔Tovu
 * line), accepting the residual exposure that user-supplied site content could prompt an
 * assistant to act on another project. The historical mirror represented that trust decision;
 * this checkout never imported it or supplied its advertised enforcement gates.
 * site-assistant-tools.ts (contracts/site-assistant-tools.ts) was deleted 2026-10-03: unused; see development/DELETED-CODE.md.
 * The prefix still does its own job (no
 * collisions, no unprefixed verb, Tovu never importing a Runner tool by accident); it
 * was just never what separated the two chats' capability, in either era.
 *
 * `RunnerSectionId` values are a public contract. They appear in agent tool schemas
 * and in URLs, so renaming one silently breaks saved conversations and deep links.
 * Add, deprecate, alias — but do not rename in place.
 */

export type RunnerSectionId =
  | 'home'
  | 'projects'
  | 'templates'
  | 'marketplace'
  | 'tasks'
  | 'generation'
  | 'activity'
  | 'updates'
  | 'deploy'
  | 'diagnostics'
  | 'api-keys'
  | 'settings'
  | 'account';

export interface RunnerSection {
  id: RunnerSectionId;
  label: string;
  /**
   * Hidden from the nav, but still registered. Seven sections are parked this way
   * (see the desktop backlog): six because twelve entries was more than the app can currently
   * justify and their shape isn't settled yet, plus `tasks` (owner request, 2026-09-12
   * — remove the icon from the nav without breaking the public `RunnerSectionId`
   * contract or dropping its verbs). Kept in the registry rather than deleted or
   * commented out: a literal comment would break the `RunnerSectionId` union and
   * silently drop their verbs from `runnerToolNames()`, which is a worse outcome than
   * one boolean. Flip to `false` — or delete the line — to bring one back.
   */
  hidden?: boolean;
  /**
   * Written for the model, not for the user. This is what the left chat reads to
   * decide whether a request belongs to this section, so it states what the section
   * governs rather than describing the screen.
   */
  agentDescription: string;
  /** The `desktop.*` verbs this section owns. Empty means read-only/navigation-only. */
  tools: readonly string[];
}

// RUNNER_SECTION_GROUPS (apps/desktop/src/contracts/sections.ts) was deleted 2026-10-03: unused; see development/DELETED-CODE.md.

export const RUNNER_SECTIONS = [
  {
    id: 'home',
    label: 'Home',
    agentDescription:
      'Fleet overview. How many projects exist, which are running, which are unhealthy.',
    tools: ['desktop.status'],
  },
  {
    // Label changed to 'Websites' (owner request, 2026-09-13: the top-nav tooltip should read
    // "Websites" rather than "Sites"). Was 'Sites' before that per an earlier vocabulary ruling
    // (a website project is a "site" — see Commit 4's ProjectRecord -> SiteRecord); that renaming
    // still lives on in code identifiers (`SiteRecord`, `openSites`, `inSites`, etc.), which this
    // change does not touch — only the user-facing label moves. Id stays `projects` deliberately:
    // RunnerSectionId values are a public contract in agent tool schemas and URLs (see this file's
    // header), same precedent as `id: 'generation'` keeping its id while only `label` moved to 'Media'.
    id: 'projects',
    label: 'Websites',
    agentDescription:
      'The project list and its lifecycle. Each project is one install dir served by one `tovu serve` OS process on one port, serving exactly one workspace for that process lifetime. Creating, starting, stopping, and opening projects all happen here.',
    // `create_site` keeps ADR-014's exact verb name rather than being renamed to fit
    // this file's shape — that name is already written down as an operator tool.
    tools: [
      'desktop.create_site',
      'desktop.project.list',
      'desktop.project.start',
      'desktop.project.stop',
      'desktop.project.restart',
      'desktop.project.open',
      'desktop.project.delete',
    ],
  },
  {
    id: 'templates',
    label: 'Templates',
    hidden: true,
    agentDescription:
      "Starter templates a new project is instantiated from. Per ADR-012, creating a site copies a template's data and config into a fresh install dir.",
    tools: ['desktop.template.list', 'desktop.template.inspect'],
  },
  {
    // Visible (not `hidden`) but tool-less on purpose: the owner wants the destination signposted
    // now — agent plugins, themes, and regular plugins will all live here eventually — while
    // `NavLink`'s existing `section.id !== 'projects'` rule keeps it grayed out and inert until one
    // of those three actually ships. An empty `tools` array is this file's documented spelling for
    // "read-only/navigation-only", so this grants the left chat nothing new.
    id: 'marketplace',
    label: 'Marketplace',
    agentDescription:
      'Where agent plugins, themes, and regular plugins will be discovered and installed across the fleet. Not built yet — no tools here.',
    tools: [],
  },
  {
    id: 'tasks',
    label: 'Tasks',
    hidden: true,
    agentDescription:
      'Long-running and queued operator jobs — anything that outlives a single chat turn, including bulk actions across many projects.',
    tools: ['desktop.queue_task', 'desktop.task.list', 'desktop.task.cancel'],
  },
  {
    // Id stays `generation` deliberately: `RunnerSectionId` values are a public contract that
    // appears in agent tool schemas and URLs (see this file's header), so the operator-facing
    // label is what changes here, not the identifier.
    id: 'generation',
    label: 'Media',
    agentDescription:
      'Image and video generation across projects, through the multi-provider media gateway.',
    tools: ['desktop.generate_video', 'desktop.generate_image'],
  },
  {
    id: 'activity',
    label: 'Activity',
    agentDescription:
      'Fleet-wide event log and per-project output: spawns, crashes, restarts, health transitions. `tovu serve` only writes to stdout, so if Runner does not capture it nobody can see why a site died.',
    tools: ['desktop.activity.tail', 'desktop.project.logs'],
  },
  {
    id: 'updates',
    label: 'Updates',
    agentDescription:
      'Schema-version drift across projects, and staggered upgrades. Each `tovu serve` self-migrates safely on its own; nothing coordinates or reports drift across the fleet, which is Runner-owned by design.',
    tools: ['desktop.migration.check_drift', 'desktop.migration.upgrade'],
  },
  {
    id: 'deploy',
    label: 'Deploy',
    hidden: true,
    agentDescription: 'Publishing a local project somewhere reachable, and its deploy status.',
    tools: ['desktop.deploy.publish', 'desktop.deploy.status'],
  },
  {
    id: 'diagnostics',
    label: 'Diagnostics',
    hidden: true,
    agentDescription:
      'Support bundles: collect logs, config, and health across projects with redaction applied.',
    tools: ['desktop.diagnostics.bundle'],
  },
  {
    id: 'api-keys',
    label: 'Keys & Access',
    hidden: true,
    agentDescription:
      'API keys per project. Tovu issues an `api_key` principal per site for headless access; managing many of them across the fleet is Runner-owned.',
    tools: ['desktop.apikey.issue', 'desktop.apikey.list', 'desktop.apikey.revoke'],
  },
  {
    id: 'settings',
    label: 'Settings',
    hidden: true,
    agentDescription:
      "Runner's own configuration, including how provider credentials are held across the fleet.",
    tools: ['desktop.settings.get', 'desktop.settings.set'],
  },
  {
    id: 'account',
    label: 'Account',
    hidden: true,
    agentDescription: 'Operator identity for Runner itself, distinct from any single site’s users.',
    tools: ['desktop.account.get'],
  },
] as const satisfies readonly RunnerSection[];

/** Navigation is itself a tool — the left chat can move the top nav, not just answer about it. */
export const RUNNER_NAVIGATE_TOOL = 'desktop.navigate';

/**
 * `RUNNER_SECTIONS` read through the interface instead of its literal tuple type.
 *
 * `as const` (above) narrows each entry to exactly the keys it wrote, so `section.hidden` is a type
 * error on the six sections that never declare it — correct, but useless to a filter that has to
 * ask every section. Widening once here lets filters read the optional key.
 */
const SECTIONS: readonly RunnerSection[] = RUNNER_SECTIONS;

const SECTIONS_BY_ID = new Map<string, RunnerSection>(SECTIONS.map((s) => [s.id, s]));

export function findSection({ id }: { id: string }, _options = {}): RunnerSection | undefined {
  return SECTIONS_BY_ID.get(id);
}

/** Every nav-visible section, in declaration order. Hidden sections stay registered. */
export function visibleSections(): readonly RunnerSection[] {
  return SECTIONS.filter((section) => section.hidden !== true);
}

/**
 * Every verb the left chat may call, `desktop.navigate` included. The tool executor
 * gates on this list, so a section that declares no tools grants the agent nothing
 * beyond navigating to it.
 */
export function runnerToolNames(): readonly string[] {
  return [RUNNER_NAVIGATE_TOOL, ...RUNNER_SECTIONS.flatMap((section) => section.tools)];
}

/**
 * How a `desktop.*` verb is spelled once it has crossed MCP into an agent's own tool namespace.
 *
 * MCP tool names are matched against `^[a-zA-Z0-9_-]{1,64}$` by every client that forwards them to
 * a model API, and `desktop.project.list` has dots in it. Underscores are the standard substitution,
 * and the mapping is reversible because no allowlisted verb contains an underscore-vs-dot ambiguity.
 * Lives in the shared contract rather than in main because BOTH ends need it: main advertises these
 * names over the bridge, and the renderer has to recognise them coming back (see
 * {@link desktopVerbForAgentToolName}).
 */
export function mcpToolNameForVerb({ verb }: { verb: string }, _options = {}): string {
  return verb.replace(/\./g, '_');
}

/**
 * Resolves an agent-reported tool name back to the `desktop.*` verb it invoked, or `undefined` when
 * it is not one of ours.
 *
 * Accepts both the bare MCP name and a client-namespaced one (Claude Code reports
 * `mcp__jini__desktop_project_list`), because the namespacing is the client's, not the server's, and
 * differs between clients.
 */
export function desktopVerbForAgentToolName({ agentToolName }: { agentToolName: string }, _options = {}): string | undefined {
  let bare = agentToolName;
  if (bare.startsWith('mcp__')) {
    const separator = bare.indexOf('__', 'mcp__'.length);
    if (separator === -1) return undefined;
    bare = bare.slice(separator + 2);
  }
  return runnerToolNames().find((verb) => mcpToolNameForVerb({ verb }) === bare);
}
