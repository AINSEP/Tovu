import { createJsonConsoleLogger } from "@jini-ai/core/primitives";
/** Tovu binding for @jini-ai/cms/routing. One instance preserves the existing process-wide
 * registration lifecycle; the current publication gate remains the sole visibility owner. */
import { createRouting } from '@jini-ai/cms/routing';
import { currentIso, isLiveAt } from "@jini-ai/core/scheduled-publish";

const consoleLogger = createJsonConsoleLogger({ event: "site.routing" });

const routing = createRouting({ ports: {
  isLive: ({ post }) => isLiveAt({ record: post, nowIso: currentIso() }),
  reportPhaseError: ({ message, error }) => {
    // preserve routing's existing operator-facing fault channel.
    consoleLogger.error({ message }, { error });
  },
} });

// RESTORED (w2-211 cut): isActive, registerNamedRoute, resolve and unregisterResolvePhaseOwner are
// consumed by routing.wiring.test.ts, which pins the host binding's full routing surface.
export const { entryPublicPath, getNamedRoute, getSlugChangeCapture, isActive, postPublicPath, registerNamedRoute, registerResolvePhase, registerSlugChangeCapture, resolve, runPostContentPhase, runPreContentPhase, unregisterResolvePhaseOwner, urlFor, resetRoutingRegistrationsForTests } = routing;
