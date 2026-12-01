import { ToolPermissionDeniedError as ForbiddenError } from '@jini-ai/core';
import { forbiddenRule, type ModelFacingErrorRule, type CallerSafeErrorRule } from '@jini-ai/core/model-facing-tool-errors';
import { CredentialedRequestValidationError } from '@jini-ai/integrations/credentialed-http';
import type { CredentialToolOperations } from '@jini-ai/integrations/credentialed-http/tools';
import { CustomCredentialNotFoundError, CustomCredentialSecretStoreUnconfiguredError, CustomCredentialValidationError } from './store.js';

/**
 * Model-facing throws use this allowlist; unlisted errors retain shared redaction.
 * Not-found/validation messages expose only caller labels, field names and saved origins.
 * ToolInputError already passes through unchanged. Transport text and raw egress errors stay private.
 * Secret-store failures are the fixed-message exception below: never disclose their wrapped text.
 * Add an error only after checking every construction site for secret or infrastructure disclosure.
 * Structured form-save results use the separate caller-safe rules below.
 */
export const CUSTOM_CREDENTIALS_MODEL_FACING_ERRORS: readonly ModelFacingErrorRule[] = [
  forbiddenRule({ domainPrefix: "CUSTOM_CREDENTIALS", error: ForbiddenError }),
  { error: CustomCredentialNotFoundError, code: "CUSTOM_CREDENTIALS_NOT_FOUND", guidance: "Call credential_save with kind api to open the secure credential card, then retry once." },
  { error: CustomCredentialValidationError, code: "CUSTOM_CREDENTIALS_VALIDATION_FAILED" },
  { error: CredentialedRequestValidationError, code: "CUSTOM_CREDENTIALS_REQUEST_REJECTED" },
  // A FIXED message, never `err.message`: this class wraps the sealer's, the keyring's, or
  // `JSON.parse`'s own text, which can carry the decrypted token, the env var name, and an absolute
  // key-file path — the identical disclosure {@link FORM_SAVE_CALLER_SAFE_ERRORS} already refuses for
  // this same class on the SAVE path. Its KIND, though, is the one failure in this domain an operator
  // can actually act on, and until 2026-09-18 it was the only one that reached the model redacted:
  // a site booted with no site key answered `500 INTERNAL_ERROR` on every credentialed call, which is
  // indistinguishable from the site having crashed. Listed LAST because it is the broadest of the
  // four — no ordering hazard today (no class here subclasses another), but the safe habit.
  {
    error: CustomCredentialSecretStoreUnconfiguredError,
    code: "CUSTOM_CREDENTIALS_SECRET_STORE_UNAVAILABLE",
    message:
      "this site's secret store could not open the saved credential: its Site key is missing or unusable, " +
      "or the stored credential is unreadable. No request was sent",
    guidance: "An operator can check this site's token on the admin Secrets page.",
  },
];


/**
 * Form-save failures reach both the model result and the human outcome resource.
 * Validation/not-found messages are safe; secret-store failures use fixed text only.
 * Everything else gets FORM_SAVE_FAILURE_MESSAGE. Duplicate labels are handled before this list.
 * Never publish sealer, keyring, JSON parser or raw repository error text.
 * New rules require the same construction-site disclosure check as the model-facing allowlist.
 */
export const FORM_SAVE_CALLER_SAFE_ERRORS: readonly CallerSafeErrorRule[] = [
  { error: CustomCredentialValidationError },
  { error: CustomCredentialNotFoundError },
  {
    error: CustomCredentialSecretStoreUnconfiguredError,
    message:
      "The site's secret store could not seal or open this credential: its Site key is missing or unusable, or the stored credential is unreadable. Nothing was saved.",
  },
];

/** What a form SAVE failure outside {@link FORM_SAVE_CALLER_SAFE_ERRORS} publishes. True for every
 *  throw inside either handler's `try`: the repo write is the last step that can fail. */
const FORM_SAVE_FAILURE_MESSAGE = "Saving failed because of an internal server error. Nothing was saved. The server log has the details.";


export const credentialOperationMessages: CredentialToolOperations['messages'] = {
  formSaveFailure: FORM_SAVE_FAILURE_MESSAGE,
  noCreateChannel: "custom_credential_create: this execution context has no interactive confirmation channel " +
    "(no emitSurface), so a credential cannot be created here. Nothing was changed.",
  noRotateChannel: "custom_credential_set_token: this execution context has no interactive confirmation channel " +
    "(no emitSurface), so a token cannot be collected here. Nothing was changed.",
  noDeleteChannel: "custom_credential_make_request: this execution context has no interactive confirmation channel " +
    "(no emitSurface), so a DELETE cannot be gated here. Nothing was sent.",
  runEnded: "The run ended. Nothing was changed.",
  invalidWorksFor: "worksFor must be an array of non-secret host or vendor IDs.",
  unlabeled: '(unlabeled)',
  missingUsername: "'username' is required — pass a non-empty string to set it, or null to clear it",
  invalidUsername: "'username' must be a non-empty string, or null to clear it",
  probeOriginMismatch: 'The saved origin no longer matches this key card. Nothing was saved.',
  unexpectedUsername: ({ keys }) => `custom_credential_set_username accepts only 'label' and 'username' — refusing unexpected field(s): ${keys.join(", ")}. ` +
    "This tool writes ONLY the plaintext username column; it can never accept, read, or change a token.",
  unexpectedToken: ({ keys }) => `custom_credential_set_token accepts only 'label' — refusing unexpected field(s): ${keys.join(", ")}. ` +
    "The token itself can only be supplied by a human, through the form this tool renders — never by this call.",
  notFoundLabel: ({ label }) => `no custom credential labeled '${label}' in this workspace`,
  notFoundId: ({ id }) => `no custom credential '${id}' in this workspace`,
  duplicateLabel: ({ label }) => `A custom credential labeled '${label}' already exists in this workspace. To rotate its token, use credential_save with kind api and target set to this label — ` +
    "this tool only creates NEW credentials and never overwrites an existing one.",
  missingPluginCard: ({ providerId }) => `No installed plugin declares a key card for '${providerId}'. Use credential_save with kind api instead.`,
  writeFailure: ({ message }) => `custom_credential_write_files: ${message}`,
  probeFailure: ({ status, keyHint, replacing }) => {
    const hint = keyHint ? ' This card needs: ' + keyHint : '';
    const kept = replacing ? ' The previous key was kept.' : '';
    return status === 'refused' ? `This key was refused for this purpose.${hint} Nothing was saved.${kept}`
      : `The service couldn't be reached. Nothing was saved.${kept}`;
  },
};
