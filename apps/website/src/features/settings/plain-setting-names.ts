/**
 * @file Plain names for the built-in settings, for text a person reads (an approval card, a
 * message). The ledger stores only a namespace and a key, and has no label of its own.
 */
interface SettingGroupNames { group: string; settings: Readonly<Record<string, string>> }

const GROUPS: ReadonlyMap<string, SettingGroupNames> = new Map(Object.entries<SettingGroupNames>({
  "core.analytics": { group: "Analytics", settings: {
    enabled: "Analytics on or off", excludedIpRanges: "Excluded IP addresses", excludedPaths: "Excluded pages",
    honorDoNotTrack: "Respect Do Not Track", honorGlobalPrivacyControl: "Respect Global Privacy Control",
    rawRetentionDays: "Days to keep visit data", sink: "Where visit data is sent",
  } },
  "core.appearance": { group: "Appearance", settings: { accentColor: "Accent color", adminThemeAccents: "Admin theme accent colors", theme: "Light or dark mode" } },
  "core.assistant-chat-history": { group: "Assistant chat history", settings: { compact: "Shorten long chats" } },
  "core.assistant-full-cli": { group: "Assistant full CLI access", settings: { enabled: "Full CLI access", permissions: "Your CLI permissions" } },
  "core.assistant-live-chats": { group: "Assistant live chats", settings: { always_on: "Keep chats running", stop_on_exit: "Stop chats when Tovu closes" } },
  "core.assistant-permanent-deletes": { group: "Permanent deletes from chat", settings: { policy: "Permanent deletes from chat", riskAcknowledgment: "Accepted warning" } },
  "core.charts": { group: "Charts", settings: { provider: "Chart provider" } },
  "core.comments": { group: "Comments provider", settings: { provider: "Comments provider" } },
  "core.commerce": { group: "Commerce", settings: { configuration: "Store setup" } },
  "core.consent": { group: "Cookie consent", settings: {
    acceptLabel: "Accept button text", enabled: "Cookie banner on or off", message: "Banner message", placement: "Banner position",
    policyVersion: "Policy version", preferencesLabel: "Preferences button text", privacyPolicyUrl: "Privacy policy link",
    regionMode: "Regions that see the banner", rejectLabel: "Reject button text", secondaryLinkLabel: "Second link text",
    secondaryLinkUrl: "Second link address", title: "Banner title",
  } },
  "core.execution": { group: "Execution mode", settings: {
    "byok.baseUrl": "API address", "byok.maxTokens": "Maximum tokens", "byok.model": "API model", "byok.protocol": "API type",
    "byok.providerId": "API provider", "byok.harness": "API execution engine", "localCli.agentId": "Local CLI", "localCli.model": "Local CLI model",
    "localCli.reasoning": "Local CLI reasoning", mode: "Local CLI or API key",
  } },
  "core.forms": { group: "Forms", settings: { autoPull: "Fetch new submissions automatically", deliveryBindings: "Where submissions are sent", receiver: "Submission receiver" } },
  "core.instructions": { group: "Custom instructions", settings: { custom: "Custom instructions" } },
  "core.interface": { group: "Admin interface", settings: {
    adminTheme: "Admin theme", chatAgentPlugins: "Agent plugins in chat", chatShowThinking: "Show thinking in chat",
    chatShowUsageLine: "Show usage in chat", chatToolCalls: "Show tool calls in chat", hideChatFabWhileOpen: "Hide the chat button while chat is open",
    preferSubagents: "Prefer subagents", replyLength: "Reply length", sitesList: "Sites list layout",
    useClaudeInChrome: "Use Claude in Chrome", wrapTabs: "Wrap tabs onto more lines",
  } },
  "core.language": { group: "Language", settings: { locale: "Admin language" } },
  "core.mail": { group: "Email", settings: { provider: "Email provider", senderEmail: "Sender address", senderName: "Sender name", testMode: "Test mode" } },
  "core.notifications": { group: "Notifications", settings: {
    desktopEnabled: "Desktop notifications", failureSoundId: "Failure sound", soundEnabled: "Completion sound", successSoundId: "Success sound",
  } },
  "core.privacy": { group: "Privacy", settings: {
    decisionAt: "Date of your privacy choice", installationId: "Installation ID", published_site_webmcp_enabled: "AI agent tools on the public site",
    "telemetry.content": "Share content", "telemetry.metrics": "Share usage metrics",
  } },
  "core.search": { group: "Search", settings: { provider: "Search provider" } },
  "core.site": { group: "Site", settings: { timezone: "Time zone", title: "Site title" } },
  "core.storage": { group: "Storage", settings: { mediaObjectStore: "Where media files are stored" } },
  "core.theme": { group: "Theme", settings: { previewSwitcher: "Theme preview switcher" } },
  "site.assistant": { group: "Visitor assistant", settings: { public_enabled: "Visitor assistant on or off", visitor_tools: "Visitor assistant tools", widget: "Chat widget" } },
  "site.comments": { group: "Comments", settings: {
    close_after_days: "Days until comments close", enabled: "Comments on or off", max_depth: "Reply depth",
    max_per_ip_per_hour: "Comments per visitor per hour", require_moderation: "Approve comments before they show", spam_auto_reject_score: "Spam rejection score",
  } },
  "site.seo": { group: "SEO", settings: {
    default_description: "Default description", default_og_image: "Default social image", default_robots_nofollow: "Tell search engines not to follow links",
    default_robots_noindex: "Hide pages from search engines", robots_rules: "Robots rules", sitemap_enabled: "Sitemap on or off",
    title_template: "Title template", twitter_site: "X (Twitter) account",
  } },
}));

/** "maxDepth.limit_value" -> "Max depth limit value", for a setting with no name above (a plugin's). */
function readableKey({ key }: { key: string }): string {
  const words = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[._-]+/g, " ").trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function plainSettingGroupName({ namespace }: { namespace: string }, _optional = {}): string {
  return GROUPS.get(namespace)?.group ?? readableKey({ key: namespace.replace(/^(core|site)\./, "") });
}

export function plainSettingName({ namespace, key }: { namespace: string; key: string }, _optional = {}): string {
  const names = new Map(Object.entries(GROUPS.get(namespace)?.settings ?? {}));
  return names.get(key) ?? readableKey({ key });
}
