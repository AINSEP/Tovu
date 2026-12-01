import { outboxEventValues } from "@jini-ai/db/events";
import { captureOutboxTraceParent } from "#src/contracts/core/events/outbox-trace-parent";

/** Bind Tovu's transport metadata to writers that insert outbox rows in their own transaction. */
export function createSiteOutboxEventValues(
  { activeTraceparent }: { activeTraceparent: () => string | undefined }, _optional = {},
): typeof outboxEventValues {
  const prepare = captureOutboxTraceParent({ activeTraceparent: () => {
    // Provider selection is late and tracing is optional: a missing reader must not undo a save.
    try { return activeTraceparent(); } catch { return undefined; }
  } });
  return event => {
    // Trace preparation only changes envelope metadata. Keep object payloads opaque to its
    // record-shaped contract, then serialize the original payload without copying or narrowing it.
    const prepared = prepare({ event: { ...event, payload: {} } });
    return outboxEventValues({ ...prepared, payload: event.payload });
  };
}
