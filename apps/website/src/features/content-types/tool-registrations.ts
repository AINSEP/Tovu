import { toolMetadata } from '@jini-ai/core/tool-metadata/content-types';
import { withToolMetadata } from '@jini-ai/core';
/**
 * @file Content-types' agent-tool registrations, built by `@jini-ai/cms/content-types`.
 * This host seam binds metadata and model-facing errors to the assistant's domain catalog.
 * Contributors are installed explicitly at the composition root; importing a feature must not
 * register tools or create an assistant-to-feature runtime cycle.
 */
import type { ToolContributor } from "@jini-ai/core";
import {
  contentTypesDerivedRisk,
  type ContentTypesToolDeps,
} from "@jini-ai/cms/content-types";

import { buildContentTypesRegistrations } from "./write-service.js";
import { ForbiddenError } from "@jini-ai/cms/core";
import { forbiddenRule, withModelFacingRegistrationErrors, type ModelFacingErrorRule } from "@jini-ai/core/model-facing-tool-errors";

/** Permission refusals need this domain-specific rule; shared ToolInputError failures already pass
 * through unchanged before the rule loop. Cleanup tools are unwired: re-audit their downstream
 * error text for disclosure before adding a cleanup error rule when those tools become active.
 */
const CONTENT_TYPES_MODEL_FACING_RULES: readonly ModelFacingErrorRule[] = [forbiddenRule({ domainPrefix: "CONTENT_TYPES", error: ForbiddenError })];

/**
 * Contributes Content-types' AI tools to the assistant's catalog — called once by
 * `apps/website/src/server/runtime/composition/tool-catalog-manifest.ts`'s `installFirstPartyToolContributors()`, not by importing this
 * module. `assistant/tool-registrations.ts` no longer imports `buildContentTypesRegistrations`/
 * `contentTypesDerivedRisk` by name; this is the seam that replaced it.
 *
 * `build` wraps every registration with {@link withModelFacingRegistrationErrors} so the one
 * still-plain-`Error` rejection this domain can throw (the kit's `ForbiddenError`) reaches the model
 * instead of a redacted `INTERNAL_ERROR` — see {@link CONTENT_TYPES_MODEL_FACING_RULES} for why every
 * other content-types error needs no rule here.
 */
export function contributeContentTypesTools(): ToolContributor<ContentTypesToolDeps, unknown> {
  return {
    domain: "content-types",
    build: (deps) => withModelFacingRegistrationErrors({ registrations: withToolMetadata({ registrations: buildContentTypesRegistrations(deps), metadata: toolMetadata }), rules: CONTENT_TYPES_MODEL_FACING_RULES }),
    risk: contentTypesDerivedRisk,
  };
}
