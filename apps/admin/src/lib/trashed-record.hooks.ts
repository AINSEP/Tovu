import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "./admin-http/request";

/**
 * @file What an open editor does when its record is moved to Trash from somewhere else (the
 * assistant, another tab). The server answers a trashed record with 404, so any re-read of the open
 * record is enough to notice: an editor with nothing to lose leaves, one with unsaved edits stays.
 */

interface OpenRecord {
  /** The loaded record's id, or `null` while nothing saved is on screen. */
  recordId: string | null;
  isDirty(): boolean;
  /** Goes back to the list. Only called when there are no unsaved edits. */
  leave(): void;
}

export interface TrashedRecordWatch {
  /** True while the open record is gone and its unsaved edits are still on screen. */
  trashedWithEdits: boolean;
  /** Observes one re-read of record `id` and hands the same promise back to the caller. */
  watch<T>(required: { id: string; read: Promise<T> }): Promise<T>;
}

export function useTrashedRecord(record: OpenRecord, _optional = {}): TrashedRecordWatch {
  const latest = useRef(record);
  useEffect(() => { latest.current = record; });
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const [trashedId, setTrashedId] = useState<string | null>(null);

  const watch = useCallback(<T,>({ id, read }: { id: string; read: Promise<T> }): Promise<T> => {
    // A read that lands after the operator moved on must not navigate them away from the new screen.
    const stillOpen = () => mounted.current && latest.current.recordId === id;
    read.then(
      () => { if (stillOpen()) setTrashedId(null); },
      (error: unknown) => {
        if (!stillOpen() || !(error instanceof ApiError) || error.status !== 404) return;
        if (latest.current.isDirty()) setTrashedId(id);
        else latest.current.leave();
      },
    );
    return read;
  }, []);

  return { trashedWithEdits: record.recordId !== null && trashedId === record.recordId, watch };
}
