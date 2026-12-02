import { bindPostTools } from "@jini-ai/cms/posts/tool-registrations";
import type { PostToolRuntimeDeps } from "@jini-ai/cms/posts/post-tool-deps";
import type { PostTemplateDeps } from "./template-options.js";
import { POST_TOOL_HOST } from "./post-tool-policy.js";

export type PostToolDeps = PostToolRuntimeDeps & PostTemplateDeps;

export const { buildPostRegistrations, contributePostTools } = bindPostTools<PostToolDeps>({ host: POST_TOOL_HOST });
