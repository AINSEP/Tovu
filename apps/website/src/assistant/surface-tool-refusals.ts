import { ToolInputError, type ToolRegistration } from "@jini-ai/core";
import { ForbiddenError } from "@jini-ai/cms/core";
import { forbiddenRule, reclassifyToolError } from "@jini-ai/core/model-facing-tool-errors";
import { EgressRefusedError } from "@jini-ai/platform/http/guarded";

/** The daemon executor redacts every other throw as an internal fault, so a missing permission reached
 * chat with no name. Domains that word their own refusal have already converted theirs by here. */
const REFUSAL_RULES = [forbiddenRule({ domainPrefix: "TOOL", error: ForbiddenError })];

/** An outbound policy decision is actionable. Its caller-safe text omits the private transport detail. */
export function withSurfaceToolRefusals(registration: ToolRegistration): ToolRegistration {
  return {
    ...registration,
    async handler(ctx, options) {
      try {
        return await registration.handler(ctx, options);
      } catch (err) {
        if (err instanceof EgressRefusedError) {
          const reason = err.callerSafeMessage.replace(/\.$/, "");
          throw new ToolInputError({ message: `${reason}. Check the address or ask the site owner which addresses are allowed.` }, { cause: err });
        }
        throw reclassifyToolError({ err, rules: REFUSAL_RULES });
      }
    },
  };
}
