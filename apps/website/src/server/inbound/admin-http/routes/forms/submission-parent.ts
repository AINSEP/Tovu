import { defineJsonRoute, ok } from "@jini-ai/core/contracts/server";
import { rejectRoute } from "@jini-ai/core/errors/route-refusal";
import type { OperatorPrincipalRecord } from "#src/server/inbound/admin-http/dev-auth";
import type { FormsRouteDeps } from "./deps.js";

type ParentDeps = Pick<FormsRouteDeps, "workspaceId" | "formSubmissionRepo" | "formDefinitionRepo">;

/** Resolve the editor without fetching every form's submission list or returning any answers. */
export const submissionParentRoute = defineJsonRoute<{ id: string }, { formId: string }, ParentDeps, OperatorPrincipalRecord>({
  method: "get",
  path: "/api/admin/v1/workspaces/:workspaceId/form-submissions/:submissionId/parent",
  parse: ({ params }) => ok({ value: { id: params.submissionId ?? "" } }),
  handle: async ({ authorize, deps, input }) => {
    if (!authorize) throw new Error("Submission lookup has no authorizer");
    await authorize({ permission: "admin.forms.submissions.read", entityType: "form_submission" }, { entityId: input.id });
    const { workspaceId } = deps;
    const submission = await deps.formSubmissionRepo.findById({ workspaceId, id: input.id });
    const form = submission && await deps.formDefinitionRepo.findById({ workspaceId, id: submission.formDefinitionId });
    if (!form) {
      return rejectRoute({ status: 404, code: "NOT_FOUND", error: "This submission was not found." });
    }
    return ok({ value: { formId: form.id } });
  },
});
