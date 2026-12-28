import { deriveAvailableFormSlug, FormSlugConflictError, type FormsWriteOps } from "@jini-ai/cms/forms";
import { orFallback } from "@jini-ai/core/errors/idioms";
import { formSlugPolicy } from "./index.js";

type CreateForm = FormsWriteOps["create"];

/**
 * A taken slug on the assistant's create path names the next free one. Told only that "the slug already exists",
 * the assistant took slug uniqueness to mean the form already exists and reused the older form. The conflict is
 * about the name alone: a separate form under another slug is what was asked for. The admin form keeps its own
 * plain message, so only the tool path wraps `create`.
 * @complexity One extra search for a free slug, on the conflict path only.
 */
export function createWithFreeSlugHint({ create }: { create: CreateForm }, _optional = {}): CreateForm {
  return async (required) => {
    try {
      return await create(required);
    } catch (error) {
      if (!(error instanceof FormSlugConflictError)) throw error;
      throw await conflictNamingFreeSlug({ conflict: error, required });
    }
  };
}

/** The same conflict with a free slug added to its message, or the original when none could be found (that failure is logged). */
async function conflictNamingFreeSlug({ conflict, required }: { conflict: FormSlugConflictError; required: Parameters<CreateForm>[0] }, _optional = {}): Promise<FormSlugConflictError> {
  const { workspaceId } = required.input;
  const free = await orFallback<string | undefined>({
    work: () => deriveAvailableFormSlug({ name: conflict.slug, ...formSlugPolicy, isTaken: (slug) => required.deps.repo.isSlugTaken({ workspaceId, slug }) }),
    fallback: undefined,
    step: "Find a free slug to suggest for a taken form slug",
  });
  if (free === undefined) return conflict;
  const hinted = new FormSlugConflictError({
    message: `${conflict.message}. To create a separate form, use another slug such as '${free}'; the existing form is a different form and is not reused for this one.`,
    slug: conflict.slug,
  });
  hinted.cause = conflict;
  return hinted;
}
