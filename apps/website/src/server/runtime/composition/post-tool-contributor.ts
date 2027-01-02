import type { AssistantToolContributions } from "#src/assistant/tool-registrations";
import { postUpdateSearch } from "#src/contracts/core/tool-metadata/index";
import { contributePostTools } from "#src/features/post/tool-registrations";

export function installPostTools({ contributions }: { contributions: AssistantToolContributions }, _optional = {}): void {
  const post = contributePostTools();
  contributions.contributors.register({ contribution: { ...post, build: (deps, surfaces) =>
    post.build(deps, surfaces).map(registration => {
      const { descriptor } = registration;
      if (descriptor.id !== "content_post_update") return registration;
      return { ...registration, descriptor: { ...descriptor, metadata: { ...descriptor.metadata, search: postUpdateSearch } } };
    }),
  } });
}
