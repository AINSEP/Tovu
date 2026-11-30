import type { readPublishedMarker } from "./deployment-publish-witness.js";

export type FullSiteProofPhase = "fresh" | "repeat" | "restart";
export interface FullSiteProofObservation {
  page: Awaited<ReturnType<typeof readPublishedMarker>>;
  databaseOk: boolean;
  seedUploadOk: boolean;
  addedUploadOk: boolean;
  dataReadFailed?: boolean;
}
interface ContainerIdentity { containerId: string; volume: string; imageId: string }
export interface FullSiteProofRuntime {
  prepare(required: { freshMarker: string; repeatMarker: string }): Promise<void>;
  start(required: { phase: FullSiteProofPhase }): Promise<ContainerIdentity>;
  observe(required: { marker: string; previousMarker?: string }): Promise<FullSiteProofObservation>;
  edit(required: { marker: string }): Promise<void>;
  removeContainer(): Promise<void>;
  cleanup(): Promise<void>;
}

/** Exercise normal container boot, replacing only owned containers. The adapter controls effects;
 * public reads may poll, but the orchestrator never retries an edit or a deployment. */
export async function runFullSiteContainerProof(
  { runtime, freshMarker, repeatMarker, record }: {
    runtime: FullSiteProofRuntime; freshMarker: string; repeatMarker: string;
    record: (data: Record<string, unknown>) => Promise<void>;
  }, _optional = {},
): Promise<void> {
  const identities: ContainerIdentity[] = [];
  let failure: unknown;
  try {
    if (!freshMarker || !repeatMarker || freshMarker === repeatMarker) throw new Error("Container proof requires distinct nonempty markers");
    await runtime.prepare({ freshMarker, repeatMarker });
    for (const phase of ["fresh", "repeat", "restart"] as const) {
      if (phase === "repeat") await runtime.edit({ marker: repeatMarker });
      if (phase !== "fresh") await runtime.removeContainer();
      const identity = await runtime.start({ phase });
      assertReplacement({ identity, identities });
      identities.push(identity);
      const observation = await runtime.observe(phase === "fresh"
        ? { marker: freshMarker } : { marker: repeatMarker, previousMarker: freshMarker });
      // Save a failed observation too, and keep earlier phases if a later phase cannot boot.
      await record({ phase, ...identity, ...observation });
      assertObservation({ phase, observation });
    }
  } catch (error) { failure = error; }
  try { await runtime.cleanup(); }
  catch (error) {
    if (failure !== undefined) throw new AggregateError([failure, error], "Container proof failed and cleanup left owned resources");
    throw error;
  }
  if (failure !== undefined) throw failure;
}

function assertReplacement({ identity, identities }: { identity: ContainerIdentity; identities: ContainerIdentity[] }, _optional = {}): void {
  if (identities.some(previous => previous.containerId === identity.containerId)) {
    throw new Error("A replacement must use a new container ID");
  }
  if (identities.some(previous => previous.volume !== identity.volume)) {
    throw new Error("Every replacement must use the same sites volume");
  }
  if (identities.some(previous => previous.imageId !== identity.imageId)) {
    throw new Error("Every replacement must use the pinned runtime image");
  }
}

function assertObservation({ phase, observation }: { phase: FullSiteProofPhase; observation: FullSiteProofObservation }, _optional = {}): void {
  if (!observation.page.ready) throw new Error(`${phase}: homepage did not serve the expected HTML marker`);
  if (!observation.databaseOk || !observation.seedUploadOk || (phase !== "fresh" && !observation.addedUploadOk)) {
    throw new Error(`${phase}: persisted database or upload bytes did not match the fixture`);
  }
}
