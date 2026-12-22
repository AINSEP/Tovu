import { bindPostTools } from "@jini-ai/cms/posts/tool-registrations";
import type { PostToolRuntimeDeps } from "@jini-ai/cms/posts/post-tool-deps";
import type { PostTemplateDeps } from "./template-options.js";
import { withPageNotFoundNoun } from "./page-not-found-noun.js";
import { POST_TOOL_HOST } from "./post-tool-policy.js";

export type PostToolDeps = PostToolRuntimeDeps & PostTemplateDeps;

const postTools = bindPostTools<PostToolDeps>({ host: POST_TOOL_HOST });

export const buildPostRegistrations: typeof postTools.buildPostRegistrations = (routeDeps, surfaces) =>
  postTools.buildPostRegistrations(routeDeps, surfaces).map(withPageNotFoundNoun);

export const contributePostTools: typeof postTools.contributePostTools = () => {
  const contributor = postTools.contributePostTools();
  return { ...contributor, build: (deps, surfaces) => contributor.build(deps, surfaces).map(withPageNotFoundNoun) };
};
