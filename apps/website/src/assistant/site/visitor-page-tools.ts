/** CMS policy over Jini's frontend registrations; no second page executor. */
import { PAGE_CAPABILITIES, acceptsPublishedPageInput, findPublishedPageElement, pageActionPublishedForTarget, publishedPageActionNeedsConfirmation, summarizePageTargets, type PagePublication } from '@jini-ai/agentic';
import type { CapabilityDef } from '@jini-ai/core/contracts/capabilities';
import type { ToolRegistration } from '@jini-ai/core';
import { readAnonymousPublishedPosts, type AnonymousPublishedPostDeps } from './public-content.js';
import { checkSiteRelativeTarget } from '@jini-ai/cms/routing/site/reserved-paths';
import { postPublicPath } from '#src/platform/routing/index';
import type { VisitorCapabilityContract } from './visitor-executor.js';
import { readVisitorPagePublication } from '#src/features/theme/visitor-publication';

export interface VisitorPageTools {
  readonly publication: PagePublication & { readonly path?: string };
  readonly listPages?: () => Promise<readonly { id: string; label: string; path: string }[]>;
  readonly assertPath?: (args: { path: string }) => Promise<void>;
  readonly registrations: readonly ToolRegistration[];
}

/** Published post/page IDs only, using the same anonymous read owner as public content tools.
 * A trashed post may still have status=published: deletedAt, membership and live publish state
 * must come from the post/members owners, never a local status-only test. Published content can
 * contain prompt injection, so this server-side target resolution (not prompt wording) keeps a
 * hijacked model inside this site's public routes. No model-supplied URL, path, query or redirect
 * reaches the browser. O(n) one published-content read. */
export async function resolveVisitorPageTarget({ deps, input }: { deps: AnonymousPublishedPostDeps; input: Record<string, unknown> },
  { pages, assertPath }: Pick<VisitorPageTools, 'assertPath'> & { pages?: readonly VisitorPageTarget[] } = {},
): Promise<VisitorPageTarget> {
  const matches = visitorNavigationMatch({ input });
  const targets = pages ?? await publicTargets({ deps });
  const target = targets.find(matches);
  if (!target) throw new Error('Unpublished page');
  assertVisitorPath({ path: target.path });
  await assertPath?.({ path: target.path });
  return target;
}
type VisitorPageTarget = { readonly id: string; readonly label: string; readonly path: string };
async function publicTargets({ deps }: { deps: AnonymousPublishedPostDeps }): Promise<readonly VisitorPageTarget[]> {
  return (await readAnonymousPublishedPosts({ deps })).map(post => ({ id: post.id, label: post.title, path: postPublicPath({ slug: post.slug }) }));
}
/** A slug (what search_published_entries returns) matches only a published target's own path,
 * so it can never name a route the server did not list; ids stay for direct callers. */
function visitorNavigationMatch({ input }: { input: Record<string, unknown> }): (target: VisitorPageTarget) => boolean {
  if (input.query && Object.keys(input.query).length) throw new Error('Visitor query refused');
  if (typeof input.slug === 'string') {
    const path = postPublicPath({ slug: input.slug });
    return target => target.path === path;
  }
  const entity = input.entity as { type: string; id: string } | undefined;
  if (entity && !['post', 'page', 'entry'].includes(entity.type)) throw new Error('Unpublished entity type');
  const id = entity?.id ?? input.page;
  return target => target.id === id;
}

/** Visitors address pages by slug (owner 2026-11-13: restore slug navigation). Jini's admin
 * page.navigate text names data-agent-page ids from page.find_elements instead of public slugs. */
const VISITOR_NAVIGATE = {
  description: "Open one of this site's published public pages or posts in the visitor's browser tab. Address it by slug, " +
    "as returned by search_published_entries (for example 'contact'); '/' is the home page. Search first when unsure of the slug.",
  inputExample: { slug: 'contact' },
  inputSchema: { type: 'object', properties: { slug: { type: 'string', description: "The page or post's URL slug, from search_published_entries." } },
    required: ['slug'], additionalProperties: false },
} as const;
const VISITOR_PAGE_IDS = [
  'page.find_elements', 'page.highlight', 'page.scroll_to', 'page.click',
  'page.fill', 'page.select_option', 'page.set_checked', 'page.navigate',
];

/** The page capabilities as visitors see them: model schemas and input checks both read this. */
export const VISITOR_PAGE_CAPABILITIES: readonly CapabilityDef[] = VISITOR_PAGE_IDS.flatMap<CapabilityDef>(id => {
  const capability = PAGE_CAPABILITIES.find(entry => entry.id === id);
  if (!capability) return [];
  return capability.id === 'page.navigate' ? { ...capability, ...VISITOR_NAVIGATE } : capability;
});
function assertVisitorPath({ path }: { path: string }): void {
  if (checkSiteRelativeTarget({ raw: path }).kind !== 'ok' || /[?#]/.test(path)) throw new Error('Reserved page');
}

/** Recheck publication immediately before delegation; live DOM checks stay in Jini.
 * The registration handler receives only this detached server-bound plan, never a browser grant.
 * O(p) in <=256 reviewed handles plus the content owner's navigation read. */
export function createVisitorPageCapabilities({ deps, page }: { deps: AnonymousPublishedPostDeps; page: VisitorPageTools }, _options = {}): readonly VisitorCapabilityContract[] {
  return VISITOR_PAGE_CAPABILITIES.flatMap<VisitorCapabilityContract>(capability => {
    const registration = page.registrations.find(tool => tool.descriptor.id === capability.id);
    if (!registration) return [];
    return { name: capability.id, visitorOfferable: true as const, inputSchema: capability.inputSchema, inputExample: capability.inputExample, readOnly: capability.risk === 'read',
      // Jini owns the manifest gates: action-class eligibility, input contract and forced confirmation.
      acceptsInput: ({ input }) => acceptsPublishedPageInput({ capability, input, publication: page.publication }),
      requiresConfirmation: ({ input }: { input: unknown }) => publishedPageActionNeedsConfirmation({ capabilityId: capability.id, input, publication: page.publication }),
      async execute({ input, context }) {
        if (!context || !readVisitorPagePublication({ revision: page.publication.revision, workspaceId: deps.workspaceId })) throw new Error('Page publication expired');
        const args = structuredClone(input) as Record<string, unknown>;
        if (!pageActionPublishedForTarget({ capabilityId: capability.id, element: findPublishedPageElement({ input: args, publication: page.publication }) })) throw new Error('Unpublished page action');
        const pages = page.listPages ? await page.listPages() : await publicTargets({ deps });
        if (page.publication.path && !pages.some(target => target.path === page.publication.path)) throw new Error('Page no longer public');
        const navigation = capability.id === 'page.navigate' ? await resolveVisitorPageTarget({ deps, input: args }, { pages, assertPath: page.assertPath }) : undefined;
        if (navigation) { args.page = navigation.id; delete args.slug; delete args.entity; delete args.query; }
        const wire = { ...args, __visitorPage: { revision: page.publication.revision, approved: true, pages: summarizePageTargets({ pages }, { navigation }), ...(navigation ? { path: navigation.path } : {}) } };
        return { result: await registration.handler({ ...context, input: wire }, {}) };
      },
    };
  });
}
