import type { PublishCriteria, PublishRequestResult, PublishScope } from "@jini-ai/cms/publish/content/ui";
import { createPublishRequestStore } from "@jini-ai/admin/publish-content/screen/hooks/publish-request.store";

import { isPublishToLiveAvailable } from "./publish-availability.store";

/**
 * @file This admin's ONE publish-request store instance (`@jini-ai/admin`'s
 * `createPublishRequestStore`; the store's rules and their rationale live in that module's header),
 * bound to this admin's publish-content dialog contract and fed its publish-to-live flag. `App.tsx`
 * mounts `PublishContentDialog` from `usePublishRequest`; the Dashboard, the chat capability relayed
 * through `App.hooks.ts` and the WebMCP projection open it through `requestPublish`. The flag is
 * read through a call, not captured, so the live-site check runs on every ask.
 */

/** Shared empty result for a closed, superseded or still-planning request. The caller supplies the
 *  reason; each result owns fresh arrays. `opened: true` records that the dialog mounted, even if
 *  no plan was ready. The live-site result below overrides it because that dialog never opens. */
export function unplannedResult({ nextStep }: { nextStep: string }, _optional: Record<string, never> = {}): PublishRequestResult {
  return {
    opened: true,
    planned: false,
    site: null,
    willPublish: [],
    willOverwrite: [],
    leftAlone: [],
    unmatchedItems: [],
    unknownTypes: [],
    nextStep,
  };
}

/** What any ask to publish resolves with on the live site — the dialog never opens there. */
function liveSiteResult(): PublishRequestResult {
  return {
    ...unplannedResult({ nextStep: "This is the live site, so there is nowhere to publish to. Publish from your local copy of the site instead." }),
    opened: false,
  };
}

export const { requestPublish, closePublishRequest, usePublishRequest } = createPublishRequestStore<
  PublishCriteria,
  PublishScope,
  PublishRequestResult
>({
  isPublishToLiveAvailable: () => isPublishToLiveAvailable(),
  unplannedResult: () => unplannedResult({ nextStep: "The Publish dialog was closed before it could work out what would be published." }),
  liveSiteResult,
});
