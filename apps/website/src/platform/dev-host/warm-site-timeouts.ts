/** A cold dev child boots from TypeScript. Give readiness more time than the ordinary local-site wait. */
export const DEV_WARM_SITE_READY_MS = 90_000;

/** Leave the host time to stop a failed child and answer before its loopback callers give up. */
export const DEV_WARM_SITE_CONTROL_MS = DEV_WARM_SITE_READY_MS + 20_000;
