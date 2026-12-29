import { Toast } from "@jini-ai/ui";

/** The rescan-outcome toast. Transient, not a persistent banner: the rescan outcome confirms
 *  something the operator just did, so it clears itself rather than accumulating above the grid.
 *  Passing `onDismiss` is what makes the component render its own X — the same handler the
 *  auto-dismiss timer calls, so closing early and timing out are one code path. A duplicate-id result
 *  still gets `role="alert"` (announced immediately by a screen reader) because it means the site may
 *  be rendering a theme nobody picked. Extracted to a top-level component (complexity-ceiling pass) so
 *  its role/tone ternaries score independently of `Themes`'s own complexity. */
export function RescanToast({
  rescanNotice,
  rescanHasDuplicates,
  onDismiss,
}: {
  rescanNotice: string | null;
  rescanHasDuplicates: boolean | undefined;
  onDismiss: (() => void) | undefined;
}) {
  if (!rescanNotice) return null;
  // Older injected controllers supply only English copy; the live hook supplies structured severity.
  const hasDuplicates = rescanHasDuplicates ?? rescanNotice.includes("Duplicate");
  return (
    <Toast
      message={rescanNotice}
      role={hasDuplicates ? "alert" : "status"}
      tone={hasDuplicates ? "error" : "success"}
      ttlMs={5000}
      onDismiss={onDismiss}
    />
  );
}

/** "Duplicated as …" and "Moved … to Trash" — always a success: a refused duplicate or delete
 *  reports through the error banner. */
export function SuccessToast({ notice, onDismiss }: { notice: string | null; onDismiss: (() => void) | undefined }) {
  if (!notice) return null;
  return <Toast message={notice} role="status" tone="success" ttlMs={5000} onDismiss={onDismiss} />;
}
