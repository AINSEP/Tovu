export const MAX_PROBED_ATTACHMENTS = 20;
/** Host read-back route and capability-reference grammar; Jini owns bounded probing. */
export const CHAT_ATTACHMENT_ROUTE_RULES = {
 endpoint: ({ ref }: { ref: string }) => `/api/attachments/${encodeURIComponent(ref)}`,
 isSupportedRef: ({ ref }: { ref: string }) => /^attachment:[A-Za-z0-9-]+$/u.test(ref),
 maxProbedAttachments: MAX_PROBED_ATTACHMENTS,
};
