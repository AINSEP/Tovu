import { toolMetadata as jiniMetadata } from '@jini-ai/core/tool-metadata/site-update';

export const toolMetadata = {
  ...jiniMetadata,
  site_update_apply: {
    ...jiniMetadata.site_update_apply,
    // The Tovu handler owns the approval card and rechecks the version under the update lock.
    approval: { class: 'publish', confirmation: 'plan' },
  },
} as const;
