import { MEMBER_SENDER_NOT_CONFIGURED_MESSAGE } from "#src/features/members/sign-in-copy";
import { reportServerFailure } from "#src/server/inbound/shared/failure-recording";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { SenderIdentityNotConfiguredError } from "#src/platform/mail/index";
import { memberSignInRefusal as memberSignInRefusalFor } from "@jini-ai/user-management/members/public-member-auth-response";

/**
 * @file Tovu's policy for the PUBLIC sign-in request routes: the sign-in refusal copy, the redacted 500 and the
 * private report of a detached delivery failure. The route itself is the Jini spec
 * `@jini-ai/cms/public-http/routes/members/sign-in`, mounted by `registerPublicMemberSignInRequestRoute`
 * (`runtime/composition/modules/public-members.ts`).
 */

/** Detached failures remain observable through private, redacted diagnostics after acceptance. */
export function reportMemberDeliveryFailure({ error, reporter }: { error: unknown; reporter: Pick<ErrorReporter, "record"> }, _optional = {}): void {
  reportServerFailure({ error, operation: "public:member-delivery" }, { reporter });
}

/** The sign-in request routes' unexpected-failure copy (`reportServerFailure` operation + visitor sentence). */
export const MEMBER_SIGN_IN_FAILURE = {
  operation: "public:member-sign-in",
  visitorError: "The site couldn’t complete sign-in. Try the original action again and report this error ID if it keeps happening.",
} as const;

/** The sign-in request routes' known answers: credential 401, site-wide setup 503, validation 400.
 * @returns The refusal (status + flat body), or `undefined` for an unexpected error (the 500).
 */
export function memberSignInRefusal({ error }: { error: unknown }, _options = {}): { status: number; body: { error: string; code?: string } } | undefined {
  return memberSignInRefusalFor({
    error,
    isSenderNotConfigured: ({ error: candidate }) => candidate instanceof SenderIdentityNotConfiguredError,
    senderNotConfiguredMessage: MEMBER_SENDER_NOT_CONFIGURED_MESSAGE,
  });
}
