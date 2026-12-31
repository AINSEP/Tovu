export const stalePagesToolId = "analytics_list_stale_pages";

export const stalePagesMetadata = {
  [stalePagesToolId]: {
    approval: { class: "read", confirmation: "direct" },
    search: { keywords: "stale pages outdated content recent views", queries: ["Which popular pages need updating?"] },
  },
} as const;
