import { trackByokBootWork } from "../../site-app-boot-work.js";
import type { CreateAppOptions } from "../../create-app-options.js";

type TrackingInput = Parameters<typeof trackByokBootWork>[0];

/** A controllable tool-surface pass; no timers or background provider work. */
export function deferredBootWork(_required: Record<string, never>, _optional = {}) {
  const { promise: work, resolve, reject } = Promise.withResolvers<void>();
  return { work, resolve, reject };
}

/** Only readiness is consumed by this adapter; unrelated BYOK ports are deliberately absent. */
export function trackTestBootWork(
  { work, ...input }: Omit<TrackingInput, "byokAssistantModule"> & { work: Promise<void> },
  options: CreateAppOptions = {},
): void {
  const byokAssistantModule = { toolSurface: { ready: work } } as TrackingInput["byokAssistantModule"];
  trackByokBootWork({ ...input, byokAssistantModule }, options);
}
