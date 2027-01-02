import type { ToolMetadataById } from "@jini-ai/core";

export const eventMetadata = {
  integrations_list_events: {
    search: { keywords: "events plugin hooks webhook topics payload sender", queries: ["Which events can plugins and webhooks receive?"] },
    approval: { class: "read", confirmation: "direct" },
  },
} as const satisfies ToolMetadataById;
