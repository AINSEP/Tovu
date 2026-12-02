import { bindInMemoryPostRepo } from "@jini-ai/cms/posts/repo.memory";
import { createMediaAccessEvidence } from "@jini-ai/cms/media/site/access-evidence";
import { currentIso } from "@jini-ai/core/scheduled-publish";
import { createNodeRevisionRuntime } from "@jini-ai/node-adapters/revisions";

export const InMemoryPostRepo = bindInMemoryPostRepo({
  ...createNodeRevisionRuntime({ nowIso: currentIso }),
  createEvidence: createMediaAccessEvidence,
}, {});
export type InMemoryPostRepo = InstanceType<typeof InMemoryPostRepo>;
