import { bindPostRepoFor } from "@jini-ai/cms/posts/sql/repo";
import { POST_SEARCH_HOST } from "./search-host-config.js";
import { createNodeRevisionRuntime } from "@jini-ai/node-adapters/revisions";
import { postRevisionLockKey } from "@jini-ai/core/contracts/site/post-revision-lock";
import { schemaErasedKernel } from "../../platform/db/content-kernel.js";
import { currentIso } from "@jini-ai/core/scheduled-publish";

export const postRepoFor = bindPostRepoFor({
  eraseKernel: schemaErasedKernel,
  searchHost: POST_SEARCH_HOST,
  ...createNodeRevisionRuntime({ nowIso: currentIso }),
  postRevisionLockKey,
}, {});
