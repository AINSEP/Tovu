import { attr } from "@jini-ai/platform/web";
import { checkSiteRelativeTarget } from "@jini-ai/cms/routing/site/reserved-paths";
/** SPEC-046 v3: server-issued theme publication; browser claims never add eligibility. */
import { createHash, randomUUID } from "node:crypto";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { agentHandle, agentHandleSegment } from "@jini-ai/core/agent-handles";
import type { PagePublication, PublishedPageAction, PublishedPageElement } from "@jini-ai/core/contracts/site/agentic-core";

import { escapeHtml } from "@jini-ai/core/text";

type Element = DefaultTreeAdapterMap['element'];
type Node = DefaultTreeAdapterMap['childNode'];
interface Publication extends PagePublication { readonly path?: string; readonly workspaceId?: string }
const snapshots = new Map<string, { publication: Publication; expires: number }>();
const ACTIONS = new Set<PublishedPageAction>(['read', 'menu', 'tab', 'accordion', 'carousel', 'media', 'fill', 'select', 'submit', 'navigate']);
const excluded = (node: Element) => ['script', 'style', 'template', 'noscript'].includes(node.tagName) ||
  node.attrs.some(a => ['data-agent-private', 'data-agent-personalized', 'data-member-nav'].includes(a.name));
/** Hook every Tovu-rendered form carries (builder, embed and contact widget). */
const TOVU_FORM_HOOK = 'data-tovu-form';
/** Jini refuses to fill these. Checkboxes and radios are published as `fill` too: that is the class
 * its `page.set_checked` needs, and `page.fill` itself never touches them. */
const UNFILLABLE_INPUTS = new Set(['hidden', 'file', 'password', 'image', 'submit', 'reset', 'button']);
const CHOICE_INPUTS = new Set(['checkbox', 'radio']);
type Declared = { node: Element; entry: PublishedPageElement };

/** Only explicitly marked theme scopes are eligible; no document-wide DOM discovery. */
function* annotated({ html }: { html: string }, _options = {}): Generator<Element> {
  const stack: { node: Node; scoped: boolean }[] = parse(html, { sourceCodeLocationInfo: true }).childNodes.map(node => ({ node, scoped: false }));
  while (stack.length) {
    const item = stack.pop();
    if (item === undefined) throw new Error('Visitor publication has no pending node');
    const { node, scoped } = item;
    if (!('tagName' in node) || excluded(node)) continue;
    const inside = scoped || attr({ element: node, name: 'data-visitor-scope' }) !== undefined;
    if (inside && attr({ element: node, name: 'data-toolname' })) yield node;
    stack.push(...node.childNodes.map(child => ({ node: child, scoped: inside })));
  }
}

function declaration({ node, pagePath }: { node: Element; pagePath?: string }, _options = {}): PublishedPageElement | null {
  const name = attr({ element: node, name: 'data-toolname' });
  const label = attr({ element: node, name: 'data-tooldescription' });
  const action = attr({ element: node, name: 'data-tool-action' }) as PublishedPageAction;
  if (!name || !label || !ACTIONS.has(action)) return null;
  if (!actionHost({ node, action })) return null;
  const target = action === 'submit' ? submissionTarget({ node, pagePath }) : undefined;
  if (action === 'submit' && !target) return null;
  const handle = `visitor-${agentHandleSegment({ value: name })}`;
  agentHandle({ handle });
  return { handle, label: label.slice(0, 240), action, ...(target ? { target } : {}), ...hrefOf({ node }) };
}

function hrefOf({ node }: { node: Element }): { href?: string } {
  const href = attr({ element: node, name: 'href' });
  return href ? { href } : {};
}

/** Elements under `node` in document order, leaving out private and non-rendered subtrees. */
function* formElements(node: Element): Generator<Element> {
  for (const child of node.childNodes) {
    if (!('tagName' in child) || excluded(child) || attr({ element: child, name: 'hidden' }) !== undefined) continue;
    yield child;
    yield* formElements(child);
  }
}

function fieldAction(node: Element): 'fill' | 'select' | null {
  if (node.tagName === 'select') return 'select';
  if (node.tagName === 'textarea') return 'fill';
  if (node.tagName !== 'input') return null;
  return UNFILLABLE_INPUTS.has((attr({ element: node, name: 'type' }) ?? 'text').toLowerCase()) ? null : 'fill';
}

function textOf(node: DefaultTreeAdapterMap['node']): string {
  if (node.nodeName === '#text') return (node as DefaultTreeAdapterMap['textNode']).value;
  return 'childNodes' in node ? node.childNodes.map(textOf).join('') : '';
}

/** The value of a radio or checkbox that stands for one choice, plus the words the visitor sees
 * beside it. A group shares one name, so the value is what tells its choices apart. */
function choiceOf(node: Element): { value: string; text: string } | undefined {
  const value = attr({ element: node, name: 'value' });
  if (node.tagName !== 'input' || value === undefined || !CHOICE_INPUTS.has((attr({ element: node, name: 'type' }) ?? '').toLowerCase())) return undefined;
  const wrapper = node.parentNode && 'tagName' in node.parentNode && node.parentNode.tagName === 'label' ? textOf(node.parentNode).trim() : '';
  return { value, text: wrapper || value };
}

function formField({ node, prefix }: { node: Element; prefix: string }): Declared | null {
  const action = fieldAction(node);
  const name = attr({ element: node, name: 'name' });
  if (!action || !name || attr({ element: node, name: 'data-agent-element' }) !== undefined) return null;
  const title = ['toolparamtitle', 'aria-label', 'placeholder'].map(key => attr({ element: node, name: key })).find(Boolean) ?? name;
  const choice = choiceOf(node);
  // A group's choices share its title, so each one names itself; and its handle, or all would collide away.
  const label = choice ? `${title}: ${choice.text}` : title;
  const handle = `${prefix}-${agentHandleSegment({ value: name })}${choice ? `-${agentHandleSegment({ value: choice.value })}` : ''}`;
  return { node, entry: { handle, label: label.slice(0, 240), action } };
}

/** Fields of every Tovu form on the page, so the assistant can fill them without theme markup. No
 * submit action is published for them: the visitor presses Send. The same form placed twice gets
 * numbered handles. O(n) over the parsed document. */
function tovuFormFields({ html }: { html: string }): Declared[] {
  const root = parse(html, { sourceCodeLocationInfo: true }).childNodes.find(node => 'tagName' in node) as Element | undefined;
  if (!root) return [];
  const placed = new Map<string, number>();
  return Array.from(formElements(root)).flatMap(form => fieldsForTovuForm({ form, placed }));
}

function fieldsForTovuForm({ form, placed }: { form: Element; placed: Map<string, number> }): Declared[] {
  const slug = form.tagName === 'form' ? attr({ element: form, name: TOVU_FORM_HOOK }) : undefined;
  if (slug === undefined) return [];
  const nth = (placed.get(slug) ?? 0) + 1;
  placed.set(slug, nth);
  const prefix = `visitor-form_${agentHandleSegment({ value: slug })}${nth > 1 ? `-${nth}` : ''}`;
  return declaredFields({ form, prefix });
}

function declaredFields({ form, prefix }: { form: Element; prefix: string }): Declared[] {
  const fields: Declared[] = [];
  for (const node of formElements(form)) {
    const field = formField({ node, prefix });
    if (field) fields.push(field);
  }
  return fields;
}

/** A theme cannot publish the Send action of a Tovu form. */
function sendsTovuForm({ node, entry }: Declared): boolean {
  const form = entry.action === 'submit' ? owningForm(node) : undefined;
  return form !== undefined && attr({ element: form, name: TOVU_FORM_HOOK }) !== undefined;
}

/** A theme's own declarations, plus Tovu form fields. A theme declaration wins on the same node. */
function declarations({ html, path }: { html: string; path?: string }): Declared[] {
  const themed = Array.from(annotated({ html })).map(node => ({ node, entry: declaration({ node, pagePath: path }) }))
    .filter((item): item is Declared => item.entry !== null && !sendsTovuForm(item as Declared));
  const taken = new Set(themed.map(item => item.node.sourceCodeLocation?.startOffset));
  return [...themed, ...tovuFormFields({ html }).filter(item => !taken.has(item.node.sourceCodeLocation?.startOffset))];
}

/** Existing HTML response transform calls this after theme rendering. Source offsets preserve
 * scripts/formatting. Manifest snapshots are bounded, process-local and expire with bindings.
 * O(n + p log p) server parse/projection over HTML bytes and <=256 reviewed annotations. */
export function publishVisitorPage({ html, path, workspaceId }: { html: string; path?: string; workspaceId?: string }, _options = {}): string {
  if (!html.includes('tovu-site-assistant-root') || html.includes('id="tovu-visitor-publication"')) return html;
  const declared = declarations({ html, path });
  const counts = new Map<string, number>();
  for (const { entry } of declared) counts.set(entry.handle, (counts.get(entry.handle) ?? 0) + 1);
  const unique = declared.filter(({ entry }) => counts.get(entry.handle) === 1).slice(0, 256).map(item => ({ ...item, mainMenu: inMainMenu(item.node) }));
  const derived = unique.filter(({ mainMenu }) => mainMenu).flatMap(({ entry }) => [
    { ...entry, handle: `${entry.handle}-mobile` },
    { handle: `${entry.handle}-submenu`, label: `${entry.label} submenu`, action: 'menu' as const },
  ]);
  const elements = withoutHandleCollisions({ elements: [...unique.map(({ entry }) => entry), ...derived] }).sort((a, b) => a.handle.localeCompare(b.handle));
  // Each document keeps its own binding. A concurrent member/anonymous render of the same
  // path must not revoke a still-live document; revision plus TTL bounds its lifetime.
  const revision = createHash('sha256').update(JSON.stringify({ documentId: randomUUID(), elements, path, workspaceId })).digest('hex');
  const publication = { revision, elements, ...(path ? { path } : {}), ...(workspaceId ? { workspaceId } : {}) };
  rememberPublication({ publication });
  const edits = unique.map(({ node, entry, mainMenu }) => {
    const startTag = node.sourceCodeLocation?.startTag;
    if (!startTag) throw new Error('Visitor publication element has no start tag location');
    return { at: startTag.endOffset - 1, text: projectedAttributes({ entry, mainMenu }) };
  });
  for (const edit of edits.sort((a, b) => b.at - a.at)) html = html.slice(0, edit.at) + edit.text + html.slice(edit.at);
  const data = JSON.stringify(publication).replace(/</g, '\\u003c');
  html = html.replace(/<body\b/i, () => `<body data-visitor-page-root data-agent-publication="${revision}"`);
  const script = `<script type="application/json" id="tovu-visitor-publication">${data}</script>`;
  // Search the original string: lowercasing can change its length ("İ") and shift the offset.
  const bodyEnd = html.search(/<\/body>(?![\s\S]*<\/body>)/i);
  return bodyEnd < 0 ? html + script : html.slice(0, bodyEnd) + script + html.slice(bodyEnd);
}

/** Derived mobile identities obey the same collision rule as authored declarations. */
function withoutHandleCollisions({ elements }: { elements: PublishedPageElement[] }, _optional = {}): PublishedPageElement[] {
  const counts = new Map<string, number>();
  for (const entry of elements) counts.set(entry.handle, (counts.get(entry.handle) ?? 0) + 1);
  return elements.filter(entry => counts.get(entry.handle) === 1);
}

/** Missing/expired snapshots fail closed, including after a server restart. */
export function readVisitorPagePublication({ revision, workspaceId }: { revision: string; workspaceId?: string }, _options = {}): Publication | null {
  const snapshot = snapshots.get(revision);
  if (!snapshot || snapshot.publication.workspaceId !== workspaceId) return null;
  if (snapshot.expires <= Date.now()) { snapshots.delete(revision); return null; }
  return snapshot.publication;
}

/** Only the authored menu source may project independently addressed mobile variants. */
function inMainMenu(node: Element): boolean {
  let current: DefaultTreeAdapterMap['parentNode'] | null = node.parentNode;
  while (current && 'tagName' in current) {
    if ((attr({ element: current, name: 'class' }) ?? '').split(/\s+/).includes('main-nav')) return true;
    current = current.parentNode;
  }
  return false;
}

function actionHost({ node, action }: { node: Element; action: PublishedPageAction }): boolean {
  if (['menu', 'tab', 'carousel', 'media'].includes(action)) return node.tagName === 'button' && attr({ element: node, name: 'type' }) === 'button';
  if (action === 'accordion') return ['summary', 'button'].includes(node.tagName);
  return action !== 'navigate' || node.tagName === 'a';
}
function rememberPublication({ publication }: { publication: Publication }): void {
  for (const [revision, snapshot] of snapshots) {
    if (snapshot.expires <= Date.now()) snapshots.delete(revision);
  }
  snapshots.delete(publication.revision);
  snapshots.set(publication.revision, { publication, expires: Date.now() + 30 * 60_000 });
  while (snapshots.size > 512) {
    const oldest = snapshots.keys().next();
    if (oldest.done) throw new Error('Visitor publication cache has no oldest entry');
    snapshots.delete(oldest.value);
  }
}

function projectedAttributes({ entry, mainMenu }: { entry: PublishedPageElement; mainMenu: boolean }, _optional = {}): string {
  const mobile = mainMenu ? ` data-visitor-mobile-handle="${entry.handle}-mobile" data-visitor-submenu-handle="${entry.handle}-submenu"` : '';
  const roles: Readonly<Record<string, string>> = { read: 'region', navigate: 'link', fill: 'field', select: 'field' };
  const role = roles[entry.action] ?? 'button';
  if (entry.label === undefined) throw new Error('Visitor publication element has no label');
  return `${mobile} data-agent-element="${entry.handle}" data-agent-label="${escapeHtml({ text: entry.label })}" data-agent-role="${role}"`;
}

/** Bind the published submitter to its reviewed same-site form action and method. */
function submissionTarget({ node, pagePath }: { node: Element; pagePath?: string }): PublishedPageElement['target'] | undefined {
  const form = owningForm(node);
  if (!form || attr({ element: node, name: 'form' }) !== undefined) return undefined;
  const target = effectiveSubmitTarget({ node, form, pagePath });
  if (!safeFormAction({ action: target.action }) || !['get', 'post'].includes(target.method)) return undefined;
  return target;
}
function owningForm(node: Element): Element | undefined {
  let form = node.parentNode;
  while (form && 'tagName' in form) {
    if (form.tagName === 'form') return form;
    form = form.parentNode;
  }
  return undefined;
}
function effectiveSubmitTarget({ node, form, pagePath }: { node: Element; form: Element; pagePath?: string }) {
  return { action: attr({ element: node, name: 'formaction' }) ?? attr({ element: form, name: 'action' }) ?? pagePath ?? '',
    method: (attr({ element: node, name: 'formmethod' }) ?? attr({ element: form, name: 'method' }) ?? 'get').toLowerCase() };
}
function safeFormAction({ action }: { action: string }, _optional = {}): boolean {
  return checkSiteRelativeTarget({ raw: action }).kind === 'ok' && !/[?#]/.test(action);
}

