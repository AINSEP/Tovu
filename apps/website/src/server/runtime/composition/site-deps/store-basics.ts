import { bindProviderFacePorts } from "@jini-ai/agent-plugins/site/provider-plugin-link";
import { POST_SEARCH_HOST } from "#src/features/post/search-host-config";
import { createSiteAssistantErrorReporter } from "#src/assistant/site/public-errors";
import { followProviderActivations } from "@jini-ai/agent-plugins/site/provider-plugin-link";
import { providerFaceLifecycle, warnProviderFace } from "#src/features/agent-plugins/provider-plugin-link";
import { preparePostSearchIndex } from "@jini-ai/cms/posts/sql";
import { schemaErasedKernel } from "#src/platform/db/content-kernel";
import { createRandomUuidGenerator, createSystemClock } from "@jini-ai/platform/system";
import { toIsoDateTime } from "@jini-ai/core/primitives";
import { redactSecrets } from "@jini-ai/core";
import { sqlitePluginActivationRepoFor } from "#src/features/plugin-runtime/repo.sqlite";
import type { SiteStore } from "../open-site-store.js";
import type { resolveAgentPluginLayout } from "#src/features/agent-plugins/layout";
import { TOVU_AGENT_PLUGIN_IDENTITY_READ } from "#src/features/agent-plugins/identity-read-policy";

interface ComposeStoreBasicsRequired {
  kernel: SiteStore["content"];
  workspaceId: string;
  agentPluginLayout: ReturnType<typeof resolveAgentPluginLayout>;
}

export function composeStoreBasics(required: ComposeStoreBasicsRequired, _optional = {}) {
  const { kernel, workspaceId, agentPluginLayout } = required;
  // Posts written before migration 0022 existed — and the demo content `prepareContentStore` seeds
  // directly into `posts`, bypassing `SqlitePostRepo` entirely — have no FTS projection yet, so
  // `content_post_search` would not find them without an edit. Unconditional, and awaited by every
  // search (`postSearch` below takes it as `ready`), so no consumer can ever observe a
  // half-indexed corpus; on a warm database it is a single indexed anti-join that writes nothing.
  // A failure is logged and search carries on over what is indexed. See
  // `backfillPostSearchIndex`'s own doc for why it fills gaps rather than rebuilding.
  // Rows written by OLDER projection code (e.g. HTML pages indexed before f7ca1e766 projected
  // `body_html`) are re-projected once per site by the same step when the stored projection version
  // is behind the code's — no resave needed (`reindexStalePostSearchIndex`). Not awaited by boot.
  const postSearchBackfillReady = preparePostSearchIndex({ kernel: schemaErasedKernel({ store: kernel }), config: POST_SEARCH_HOST }).catch((err) => {
    console.error(`preparePostSearchIndex failed at boot: ${(err as Error).message}`);
  });
  // Canonical Jini clocks use milliseconds; existing CMS/DB host ports still read ISO timestamps.
  const systemClock = createSystemClock();
  const clock = { ...systemClock, nowIso: () => toIsoDateTime({ epochMs: systemClock.nowMs() }) };
  const idGen = createRandomUuidGenerator();
  const reportToolAuditError = createSiteAssistantErrorReporter({ ids: idGen, redact: redactSecrets,
    log: entry => console.error("[tool-audit]", entry) });
  // One vendor, one switch (owner 2026-10-25): a provider plugin's linked agent plugin face follows
  // every write of its activation row (`provider-plugin-link.ts`).
  const pluginActivationRepo = followProviderActivations({ repo: sqlitePluginActivationRepoFor({ store: kernel }), workspaceId, reportFollowFailure: warnProviderFace,
    ports: bindProviderFacePorts({ workspaceRoot: () => agentPluginLayout.forWorkspace({ workspaceId }).root, ...providerFaceLifecycle }, TOVU_AGENT_PLUGIN_IDENTITY_READ) });
  return { postSearchBackfillReady, clock, idGen, reportToolAuditError, pluginActivationRepo };
}
