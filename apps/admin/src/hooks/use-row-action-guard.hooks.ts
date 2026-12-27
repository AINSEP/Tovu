import { useRef } from "react";

/** Hold each row through its mutation and reload. The displayed busy row can change mid-request. */
export function useRowActionGuard() {
  const active = useRef(new Set<string>());
  return async ({ row, run }: { row: string; run: () => Promise<void> }) => {
    if (active.current.has(row)) return;
    active.current.add(row);
    try {
      await run();
    } finally {
      active.current.delete(row);
    }
  };
}
