import { prepareApiKeyPrincipal } from "../features/security/api-key-principal-chat";
import { CHOOSE_WORKING_FOLDER_CAPABILITY, OPEN_USER_PASSWORD_RESET_CAPABILITY, PREPARE_API_KEY_PRINCIPAL_CAPABILITY, PREPARE_SITE_OWNER_SETUP_CAPABILITY, REQUEST_POLICY_PERMISSION_REMOVAL_CAPABILITY } from "@tovu/contracts/admin-chat-actions";
import { requestAdminScreenAction } from "./admin-screen-action";
import { requestChatFolderPicker } from "../features/fs-files/chat-folder-picker";
/**
 * @file The `"admin."` capability executors the admin page bridge serves (`App.hooks.ts`'s
 * `useAgentPageBridge`): screenshot capture and `admin.publish_content`. Kept out of `App.hooks.ts`
 * as plain functions with no React or `EventSource` involved.
 */
import { AGENT_PERSONAL_MCP_CAPABILITY } from "@tovu/contracts/assistant-subagents-policy";
import { requestPersonalMcpChange } from "../features/ai-assistant/personal-mcp-chat";
import { PUBLISH_CONTENT_CAPABILITY, parsePublishContentToolInput } from "@tovu/publish-content-ui";
import {
  ADMIN_CAPTURE_SCREENSHOT_CAPABILITY_ID,
  captureAdminScreenshotToolResult,
  type RenderElementToCanvas,
} from "@jini-ai/admin/shell/lib/agent-screenshot";
import { publishScreenshotCaptured } from "@jini-ai/admin/shell/lib/agent-screenshot-bus";
import { type PublishCriteria, type PublishRequestResult } from "@jini-ai/cms/publish/content/ui";
import { renderAdminScreenshotCanvas } from "./agent-screenshot";
import { requestPublish, unplannedResult } from "../features/publish-content/hooks/publish-request.store";

/**
 * Plan §2's cap on how long `admin.publish_content` waits for the dialog's FIRST plan before
 * answering early with {@link unplannedResult}. Comfortably under
 * `DEFAULT_FRONTEND_CAPABILITY_TIMEOUT_MS` (30s — `@jini-ai/daemon`'s `frontend-capability-tools.ts`,
 * the relay's own per-call timeout), so a slow plan still gets an ANSWER rather than the whole relay
 * call failing with no answer at all. `requestPublishFn`'s own promise is not cancelled when this
 * timer wins the race — the dialog keeps planning in the background and the operator sees the real
 * result on screen regardless of which branch answered the model.
 */
const PUBLISH_CONTENT_FIRST_PLAN_TIMEOUT_MS = 20_000;

/**
 * Races `requestPublishFn(criteria)` against {@link PUBLISH_CONTENT_FIRST_PLAN_TIMEOUT_MS}. Never
 * rejects on the timeout side; the real promise, if it wins, propagates its own rejection (there
 * isn't one today — {@link requestPublish} never rejects — but this stays correct if that changes).
 *
 * @complexity O(1); one timer, cleared once either side settles first.
 */
function withFirstPlanTimeout({ publishing }: { publishing: Promise<PublishRequestResult> }, _options: Record<string, never> = {}): Promise<PublishRequestResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<PublishRequestResult>((resolve) => {
    timer = setTimeout(() => resolve(unplannedResult({}, { nextStep: "Still working out what would change; the dialog will show it." })), PUBLISH_CONTENT_FIRST_PLAN_TIMEOUT_MS);
  });
  return Promise.race([publishing, timedOut]).finally(() => clearTimeout(timer));
}

/**
 * Builds the `executors` map `createFrontendSessionBridge` claims under the `"admin."` prefix — the
 * host-extension seam `frontend-session-bridge.ts`'s own module doc describes ("Product capabilities,
 * keyed by id prefix... This is how a consumer exposes verbs the engine has never heard of"), used
 * here for the first time by a Tovu-native verb rather than a Jini one. See `@jini-ai/admin/shell/lib/agent-screenshot`'s
 * module doc for why `admin.capture_screenshot` lives outside `page.*`/`chat.*`.
 *
 * A plain function, not inlined into {@link useAgentPageBridge}'s effect, so it is directly
 * unit-testable with no `EventSource`/React involved — see `app-hooks-admin-capability-executors.unit.test.tsx`.
 *
 * @param input.contentEl - The element to capture. `null` is handled by
 * {@link captureAdminScreenshotToolResult} itself (reported as a text failure, not thrown).
 * @param options.renderElementToCanvas - Test seam; defaults to the real `html2canvas`-backed adapter.
 * @param options.requestPublishFn - Test seam for `admin.publish_content` (plan §4 S3); defaults to the real
 * module-level {@link requestPublish} store call. Named distinctly from that import — a default
 * parameter initializer sharing its own parameter's name would read the not-yet-initialized
 * parameter, not the outer import.
 * @throws Rejects (never throws synchronously) for a capability id under this prefix this module does
 * not recognize — mirrors `frontend-session-bridge.ts`'s own "nothing on this page serves ..." wording
 * for an unclaimed id, since `serveLocally` there always awaits this. Also rejects, by field name,
 * when `admin.publish_content`'s own input fails {@link parsePublishContentToolInput} — see plan §3:
 * nothing upstream of this validates a relayed chat call's shape.
 * @complexity O(1) to build; the returned handler's cost is `captureAdminScreenshotToolResult`'s or
 * `requestPublishFn`'s own.
 */
export function buildAdminCapabilityExecutors(
  { contentEl }: { contentEl: HTMLElement | null },
  { renderElementToCanvas = renderAdminScreenshotCanvas, requestPublishFn = requestPublish }: {
    renderElementToCanvas?: RenderElementToCanvas;
    requestPublishFn?: (criteria: PublishCriteria) => Promise<PublishRequestResult>;
  } = {},
): Record<string, (capabilityId: string, input: Record<string, unknown>) => Promise<unknown>> {
  return {
    "admin.": async (capabilityId: string, input: Record<string, unknown>) => {
      if (capabilityId === PREPARE_SITE_OWNER_SETUP_CAPABILITY.id) {
        return requestAdminScreenAction({ id: capabilityId, input, screen: "Sites → New site" });
      }
      if (capabilityId === OPEN_USER_PASSWORD_RESET_CAPABILITY.id) {
        return requestAdminScreenAction({ id: capabilityId, input, screen: "Users" });
      }
      if (capabilityId === REQUEST_POLICY_PERMISSION_REMOVAL_CAPABILITY.id) {
        return requestAdminScreenAction({ id: capabilityId, input, screen: "Roles & Permissions" });
      }
      if (capabilityId === PREPARE_API_KEY_PRINCIPAL_CAPABILITY.id) return prepareApiKeyPrincipal({ input });
      if (capabilityId === CHOOSE_WORKING_FOLDER_CAPABILITY.id) return requestChatFolderPicker({ input });
      if (capabilityId === AGENT_PERSONAL_MCP_CAPABILITY.id) return requestPersonalMcpChange({ input });
      if (capabilityId === PUBLISH_CONTENT_CAPABILITY.id) {
        return withFirstPlanTimeout({ publishing: requestPublishFn(parsePublishContentToolInput({ input })) });
      }
      if (capabilityId !== ADMIN_CAPTURE_SCREENSHOT_CAPABILITY_ID) {
        throw new Error(`no admin capability serves "${capabilityId}"`);
      }
      const result = await captureAdminScreenshotToolResult({ element: contentEl, renderElementToCanvas });
      // Announce on success only: a failure (no content area attached, capture error, over budget)
      // never actually showed the operator's screen to anyone, so nothing needs announcing — see
      // `agent-screenshot-bus.ts`'s own module doc for why every REAL capture must be, though.
      if (result.content.some((block) => block.type === "image")) publishScreenshotCaptured();
      return result;
    },
  };
}
