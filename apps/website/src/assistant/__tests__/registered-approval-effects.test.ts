import assert from "node:assert/strict";
import test from "node:test";
import type { ToolRegistration } from "@jini-ai/core";
import { PERMANENT_DELETE_TOOLS } from "../../contracts/headless/index.js";
import { approvalClassAsks } from "../assistant-tool-approval-policy.js";
import { approvalClassFor } from "../tool-approval-policy.js";
import { realToolCatalog } from "./real-tool-catalog.fixture.js";

type Descriptor = ToolRegistration["descriptor"];
type Approval = NonNullable<NonNullable<Descriptor["metadata"]>["approval"]>;

// These tools already have cards for the operation they perform, even though their effect metadata is generic.
const EXISTING_CARDS_WITH_GENERIC_EFFECTS = new Set([
  "database_transfer_run", "deployment_ops_set_secret", "agent_plugins_update",
  "publish_content_execute_pull", "backup_execute_restore", "change_sets_revert",
  // Access changes: revoking a key, adding an account and widening a policy.
  "identity_api_key_revoke", "identity_api_key_create_principal", "identity_policy_add_permission",
]);

// These tools update state on this site; their publication and moderation are reversible.
const REVERSIBLE_SITE_ACTIONS = new Set([
  "collections_entry_publish", "comments_approve_comment", "theme_set_page_published",
]);

/** Registrations declare permanent deletion and spending separately from approval metadata.
 * Publishing and sending also appear as operation declarations in the catalog's purpose text. */
function requiredByEffect({ descriptor }: { descriptor: Descriptor }, _optional = {}): boolean {
  if (REVERSIBLE_SITE_ACTIONS.has(descriptor.id)) return false;
  if (descriptor.sideEffects === "spends-money") return true;
  if (descriptor.sideEffects === "none" || descriptor.readOnly) return false;
  const description = descriptor.description ?? "";
  const operation = (descriptor.purpose ?? description).split("\n", 1)[0] ?? "";
  const movesToTrash = /\b(?:to|into) (?:the )?trash\b/i.test(operation);
  if (descriptor.sideEffects === "deletes-durable-state") return !movesToTrash;
  // Some catalog purposes summarize a setting transition whose own side-effect declaration
  // names the email or deletion that happens as part of the transition.
  if (/\b(?:on confirmation, deletes|is emailed a confirmation link|removes? every saved value)\b/i.test(description)) return true;
  return /^(?:publishes?|sends?|delivers?|deploys?|deletes?|purges?|makes? (?:an? |the )?.{1,60} public|approves? .{1,60} visible)\b/i.test(operation);
}

function checkApproval({ descriptor }: { descriptor: Descriptor }, _optional = {}): string | undefined {
  const { id, metadata } = descriptor;
  const policy = metadata?.approval;
  if (!policy) return `${id}: missing approval classification`;
  // Secret entry forms collect a value without presenting an action for approval.
  if (policy.input === "human-form") return undefined;
  if (REVERSIBLE_SITE_ACTIONS.has(id) && policy.confirmation !== "direct") return `${id}: reversible site action must run directly`;
  const declaredEffect = requiredByEffect({ descriptor });
  if (policy.rule) {
    // Input-sensitive registrations are exercised with their actual proposals in their domain tests.
    // This check still requires a policy or plan when the owning descriptor declares a protected effect.
    return declaredEffect && policy.confirmation === "direct" ? `${id}: protected effect has no approval policy` : undefined;
  }
  return checkFixedApproval({ descriptor, policy, declaredEffect });
}

function checkFixedApproval({ descriptor, policy, declaredEffect }: {
  descriptor: Descriptor; policy: Approval; declaredEffect: boolean;
}, _optional = {}): string | undefined {
  const { id } = descriptor;
  // This checks catalog consistency only. A plan describes who owns the card.
  // The delivery tests exercise the registered handlers and observe the card before any effect.
  const declaresConfirmation = policy.confirmation === "plan" || (policy.confirmation === "policy" &&
    approvalClassAsks({ class: approvalClassFor({ toolId: id, input: {} }, { descriptor }) }));
  if (EXISTING_CARDS_WITH_GENERIC_EFFECTS.has(id)) {
    return declaresConfirmation ? undefined : `${id}: existing approval card is missing`;
  }
  if (declaredEffect && !declaresConfirmation) return `${id}: declared protected effect has no approval card`;
  // Publish and delete are the catalog's classes for these effects. The previous check still tests
  // the distinct side-effect declaration, so changing either fact independently can fail here.
  if (declaresConfirmation && !declaredEffect && !hasProtectedPlan({ descriptor })) {
    return `${id}: approval card has no declared protected effect`;
  }
  return undefined;
}

function hasProtectedPlan({ descriptor }: { descriptor: Descriptor }, _optional = {}): boolean {
  if (descriptor.readOnly || descriptor.sideEffects === "none") return false;
  const actionClass = descriptor.metadata?.approval?.class;
  return actionClass === "publish" || actionClass === "delete";
}

test("registered native approval declarations match their effect metadata", async () => {
  const { registry } = await realToolCatalog({}, { permanentDeletePolicy: {
    enabled: true,
    allowedToolIds: PERMANENT_DELETE_TOOLS.map(({ id }) => id),
  } });
  const descriptors = registry.list({});
  assert.ok(descriptors.length > 200, "inspect the composed tool catalog");
  const mismatches = descriptors.flatMap(descriptor => checkApproval({ descriptor }) ?? []);
  assert.deepEqual(mismatches, []);
});
