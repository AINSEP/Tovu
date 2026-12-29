import { isNonArrayRecord } from "@jini-ai/core";
import { AGENT_LABEL_ATTRIBUTE, AGENT_PRIVATE_ATTRIBUTE, isValidElementHandle, resolveHandleSelector } from "@jini-ai/core/agent-handles";
import { ADMIN_PAGE_ACTION_CHECK, ADMIN_PAGE_ACTION_QUERY, adminPageAction, directPageAction, isAdminPageMutation, type AdminPageAction } from "@tovu/headless";

type PageAction = { capabilityId: string; input: Record<string, unknown> };

const DECLARED_DELETE = /^(?:delete|purge|erase|destroy|empty)\b/i;
const DECLARED_OUTBOUND = /^(?:send|deliver|publish|post|deploy|buy|purchase|pay|charge|spend|place (?:an? )?order)\b/i;
const DECLARED_EDIT = /^(?:open|show|hide|preview|inspect|expand|collapse|cancel|close|edit|save|reorder|rename|choose|select|refresh|restore)\b/i;

function actionForControl({ control }: { control: Element }, _optional = {}): AdminPageAction | undefined {
  // Explicit commands take precedence over labels. Labels are the host's own declared action text,
  // so a title or arbitrary visible text in an editor cannot make its enclosing control direct.
  const command = control.getAttribute("data-agent-action") ?? control.getAttribute("command");
  if (command !== null) return classifyCommand({ command });
  return classifyDeclaration({ declaration: control.getAttribute(AGENT_LABEL_ATTRIBUTE) ?? "" });
}

function classifyCommand({ command }: { command: string }, _optional = {}): AdminPageAction {
  if (command === "edit" || /^(?:show-modal|show-popover|hide-popover|toggle-popover)$/.test(command)) return "edit";
  return classifyDeclaration({ declaration: command }) ?? "delete";
}

function classifyDeclaration({ declaration }: { declaration: string }, _optional = {}): AdminPageAction | undefined {
  // An ordinary first verb does not excuse a later protected effect in the same declaration.
  const effects = declaration.split(/\b(?:and|then)\b/i).map(clause => classifyVerb({ clause: clause.trim() }));
  if (effects.includes("delete")) return "delete";
  if (effects.includes("publish")) return "publish";
  return effects.every(effect => effect === "edit") ? "edit" : undefined;
}

function classifyVerb({ clause }: { clause: string }, _optional = {}): AdminPageAction | undefined {
  if (DECLARED_DELETE.test(clause) || /^confirm (?:permanent )?(?:deletion|delete|purge)\b/i.test(clause)) return "delete";
  if (DECLARED_OUTBOUND.test(clause)) return "publish";
  if (DECLARED_EDIT.test(clause) || /^(?:enable|disable|turn (?:on|off)) .+\bplugin\b/i.test(clause)) return "edit";
  return undefined;
}

function declarationForHandle({ root, handle }: { root: HTMLElement; handle: unknown }, _optional = {}): AdminPageAction | undefined {
  if (typeof handle !== "string" || !isValidElementHandle({ handle })) return undefined;
  const matches = root.querySelectorAll(resolveHandleSelector({ handle }));
  const control = matches.item(0);
  if (matches.length !== 1 || !control || control.closest(`[${AGENT_PRIVATE_ATTRIBUTE}]`)) return "delete";
  return actionForControl({ control });
}

export function localAdminPageAction({ root, action }: { root: HTMLElement; action: PageAction }, _optional = {}): AdminPageAction {
  return adminPageAction({ ...action, declarationFor: ({ handle }) => declarationForHandle({ root, handle }) });
}

export function directAdminPageAction({ root, action }: { root: HTMLElement; action: PageAction }, _optional = {}): boolean {
  return isAdminPageMutation(action) ? localAdminPageAction({ root, action }) === "edit" : directPageAction(action);
}

export function describeAdminPageAction({ root, action, output }: {
  root: HTMLElement; action: PageAction; output: unknown;
}, _optional = {}): unknown {
  const query = action.input.query;
  if (action.capabilityId !== "page.find_elements" || typeof query !== "string" || !query.startsWith(ADMIN_PAGE_ACTION_QUERY)) return output;
  const proposal = { value: parseProposal({ query }) };
  if (output === null || typeof output !== "object" || !isPageAction(proposal)) return output;
  return { ...output, adminPageAction: localAdminPageAction({ root, action: proposal.value }) };
}

function parseProposal({ query }: { query: string }, _optional = {}): unknown {
  try {
    return JSON.parse(query.slice(ADMIN_PAGE_ACTION_QUERY.length));
  } catch {
    // Public searches can contain this prefix as text; malformed queries stay ordinary reads.
    return undefined;
  }
}

function isPageAction(required: { value: unknown }, _optional = {}): required is { value: PageAction } {
  if (!isNonArrayRecord(required)) return false;
  const { capabilityId, input } = required.value;
  return typeof capabilityId === "string" && isAdminPageMutation({ capabilityId }) && isNonArrayRecord({ value: input });
}

export function verifyAdminPageAction({ root, action, input }: {
  root: HTMLElement; action: PageAction; input: Record<string, unknown>;
}, _optional = {}): Record<string, unknown> {
  const { [ADMIN_PAGE_ACTION_CHECK]: expected, ...publicInput } = input;
  if (expected !== undefined && localAdminPageAction({ root, action: { ...action, input: publicInput } }) !== expected) {
    throw new Error("The control changed before this page action. Retry on the current view.");
  }
  return publicInput;
}
