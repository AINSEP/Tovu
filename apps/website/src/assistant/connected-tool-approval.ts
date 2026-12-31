import { classifyToolCallApproval } from "@jini-ai/core";

type Call = Parameters<typeof classifyToolCallApproval>[0];
type Risk = ReturnType<typeof classifyToolCallApproval>;

const RENEWAL = /(?:^|_)cancel_(?:(?:the|a|an|auto|automatic|trial|trials|s|subscription|plan|domain)_)*(renew|renewals?|autorenew|autorenewals?)(?:(?:_(?:the|a|an|auto|automatic|trial|trials|s|subscription|plan|domain|for|of|on|id))*)$/;
const EDIT = "(?:add|append|cancel|clear|copy|create|edit|export|format|generate|import|move|rename|render|reorder|save|set|sync|update|upsert)";
const POST_EDIT = new RegExp(`(?:^|_)(?:${EDIT}_content_post(?=_|$)|content_post_${EDIT}(?=_|$))`);
const TRASH_MESSAGE = /^(?:trash_(?:comment|message|email|dm)|(?:comment|message|email|dm)_trash)$/;
const ACTION_FIELD = /^(?:tool|tool_name|toolName|tool_slug|toolSlug|action|name|method|operation|function|function_name|command|tool_id|toolId|action_name|actionName|httpMethod|http_method|operations|actions|op)$/;

function approvalName(name: string, skipRenewal = false): string {
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z])(?=[A-Z][a-z])/g, "$1 ")
    .toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).join("_");
  let classified = words;
  if (!skipRenewal) classified = classified.replace(RENEWAL, matched => matched.replace(/(?:auto)?renew(?:als?)?/, "service"));
  if (POST_EDIT.test(words)) classified = classified.replace(/\bcontent_post|_content_post/g, match => match.replace("content", "article"));
  classified = classified.replace(/(^|_)publish(?=_|$)/g, "$1deliver");
  classified = classified.replace(TRASH_MESSAGE, match => match.replace(/comment|message|email|dm/, "deliver"));
  return classified === words ? name : classified;
}

/** Translate only action names for classification. The proposed tool and its inputs stay intact. */
function approvalArguments(value: unknown, depth = 0, key = ""): unknown {
  if (typeof value === "string") return ACTION_FIELD.test(key) && /^[\w.:/-]{1,128}$/.test(value) ? approvalName(value) : value;
  if (value === null || typeof value !== "object" || depth > 6) return value;
  if (Array.isArray(value)) return value.map(child => approvalArguments(child, depth + 1, key));
  return Object.fromEntries(Object.entries(value).map(([field, child]) => [field, approvalArguments(child, depth + 1, field)]));
}

/** Keep the site's existing approval for a renewal cancellation, changes to a connected post,
 * publication and moving messages or comments to trash. The shared classifier still decides
 * whether the action is operative, including in named executor actions and browser evidence. */
export function additionalConnectedToolApproval(call: Call, { skipRenewal = false }: { skipRenewal?: boolean } = {}): Risk | undefined {
  const current = classifyToolCallApproval(call);
  if (current.confirmation === "confirm-destructive") return undefined;
  const classified = classifyToolCallApproval({
    ...call,
    toolName: approvalName(call.toolName, skipRenewal),
    args: approvalArguments(call.args),
    ...(call.browser && { browser: { actionHints: call.browser.actionHints?.map(hint => approvalName(hint)) } }),
  });
  if (classified.confirmation === "confirm-destructive" && classified.reason === "deletion") return classified;
  return current.confirmation === "none" && classified.reason === "outbound" ? classified : undefined;
}
