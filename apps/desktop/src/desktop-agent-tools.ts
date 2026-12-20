/** Desktop tools only; the host prepares actual site descriptors per run. */
import type { ToolExecutionContext, ToolPolicy, ToolRegistration } from "@jini-ai/core";
import { describeSitesMcpTools, runSitesMcpTool, type ToolContext } from "./sites-mcp-tools.ts";

/** Prefix every desktop verb carries in the agent's tool namespace. */
const DESKTOP_TOOL_PREFIX = "desktop.";

/** The turn's addressee, captured at turn start (REQ-05). `null` = no site on screen. */
interface TurnAddressee {
  siteDir: string;
  name: string;
}

/** Ports {@link buildDesktopAgentTools} needs. */
interface DesktopAgentToolDeps {
  /** What the shared desktop table needs (`projectsPath`, `revealPath`, …). */
  sitesToolContext: ToolContext;
  /** Pushes `workspace:chat:navigate` to the shell renderer (REQ-17). */
  navigate: (required: { section: string }) => void;
}

/**
 * Every tool here is the local operator's own, reached only over loopback by a run this process
 * started — so the policy is allow. Destructive verbs (`desktop.project.delete`) are deliberately
 * NOT in this set until REQ-11's confirmation transport exists; that absence is the gate.
 */
const OPERATOR_POLICY: ToolPolicy = Object.freeze({ authorize: () => "allow" as const });

/** The navigable top-level sections (`contracts/sections.ts` ids the shell enables today). */
const NAVIGABLE_SECTIONS = Object.freeze(["projects", "marketplace"]);

/**
 * Adapts the shared desktop MCP table into Jini `ToolRegistration`s, one per row, ids prefixed
 * `desktop.`. The MCP result's text is what the model reads, so it is returned verbatim with the
 * structured payload alongside; an `isError` row stays a result (the model should read and correct),
 * matching `runSitesMcpTool`'s own "answers, not transport errors" rule.
 *
 * @complexity O(n) in the table size.
 */
function sharedDesktopTools({ context }: { context: ToolContext }, _optional = {}): ToolRegistration[] {
  return describeSitesMcpTools({}, { legacyOnly: true }).map(({ name, description, inputSchema, annotations }) => ({
    descriptor: {
      id: `${DESKTOP_TOOL_PREFIX}${name}`,
      description,
      inputSchema,
      readOnly: annotations.readOnlyHint === true,
    },
    policy: OPERATOR_POLICY,
    handler: async ({ input }: ToolExecutionContext) => {
      const result = await runSitesMcpTool({ name, args: (input ?? {}) as Record<string, unknown>, context });
      return { text: result.content.map((part) => part.text).join("\n"), structured: result.structuredContent, isError: result.isError === true };
    },
  }));
}

/** `desktop.navigate` — moves the shell's top nav (REQ-17). @complexity O(1). */
function navigateTool({ navigate }: { navigate: DesktopAgentToolDeps["navigate"] }, _optional = {}): ToolRegistration {
  return {
    descriptor: {
      id: `${DESKTOP_TOOL_PREFIX}navigate`,
      description:
        `Switch the Tovu desktop app's visible top-level screen to one of its supported sections (${NAVIGABLE_SECTIONS.join(", ")}).\n` +
        "Use when: the user asks to open or switch to a top-level section of the Tovu desktop shell, such as Projects or Marketplace.\n" +
        "Don't use when: opening or focusing a specific tracked site's tab (use site_open if the desktop MCP host exposes it), opening a site's folder in the OS file manager (use desktop.reveal_site_folder instead), listing tracked sites (use desktop.list_sites instead), or navigating pages inside a website's admin panel.\n" +
        `Arguments: section — required string; must be one of: ${NAVIGABLE_SECTIONS.join(", ")}.\n` +
        'Returns: { text: "Switched to <section>." } on success, or { text: "Unknown section ...", isError: true } when section is invalid.\n' +
        "Side effects: Switches the active top-level screen shown in the Tovu desktop app window; changes no site files, content, or tracked-project data.\n" +
        `Fails when: returns { isError: true, text } (no error code) if section is missing, not a string, or not one of: ${NAVIGABLE_SECTIONS.join(", ")}.\n` +
        'Keywords: switch desktop screen, open marketplace, go to projects. Example requests: "Take me to the Marketplace in the desktop app"; "Go back to the Projects screen".',
      inputSchema: { type: "object", properties: { section: { type: "string", enum: [...NAVIGABLE_SECTIONS] } }, required: ["section"], additionalProperties: false },
    },
    policy: OPERATOR_POLICY,
    handler: async ({ input }: ToolExecutionContext) => {
      const section = (input as { section?: unknown } | null)?.section;
      if (typeof section !== "string" || !NAVIGABLE_SECTIONS.includes(section)) {
        return { text: `Unknown section ${JSON.stringify(section)}. Use one of: ${NAVIGABLE_SECTIONS.join(", ")}.`, isError: true };
      }
      navigate({ section });
      return { text: `Switched to ${section}.` };
    },
  };
}

/** Static desktop registrations. Jini adds each run's captured site descriptors separately. */
function buildDesktopAgentTools(deps: DesktopAgentToolDeps, _optional = {}): ToolRegistration[] {
  return [...sharedDesktopTools({ context: deps.sitesToolContext }), navigateTool({ navigate: deps.navigate })];
}

export { buildDesktopAgentTools, DESKTOP_TOOL_PREFIX, NAVIGABLE_SECTIONS };
export type { DesktopAgentToolDeps, TurnAddressee };
