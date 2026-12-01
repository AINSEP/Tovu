import { toolMetadata as shared } from '@jini-ai/core/tool-metadata/sites';
import type { ToolMetadataById } from '@jini-ai/core';

export const toolMetadata = {
  ...shared,
  sites_create_site: {
    ...shared.sites_create_site,
    title: "Create a site",
    summary: "This creates a new local site and its database.",
    search: {
      ...shared.sites_create_site.search,
      keywords: shared.sites_create_site.search.keywords + ' new site bundled agent plugins token sign in setup',
    },
    approval: { class: 'edit', confirmation: 'plan', input: 'human-form' },
    mcpUi: { secretField: { secret: true } },
  },
  sites_switch_site: {
    ...shared.sites_switch_site,
    title: "Activate a site",
    summary: "This changes which local site opens next.",
    approval: { class: 'edit', confirmation: 'plan' },
  },
} as const satisfies ToolMetadataById;
