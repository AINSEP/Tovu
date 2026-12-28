/**
 * @file Accessible names for the controls a list repeats on every row (Restore, Revoke, Open, ...).
 * The visible verb alone reads identically on each row, so a screen reader or any agent that
 * resolves controls by role and accessible name cannot tell one row's action from another's.
 * Each caller builds a name that carries its row's own identity; this module only guarantees the
 * names stay distinct when two rows would otherwise share one.
 */

/** A row's id and the name its own identity gives it. */
export interface RowIdentity {
  id: string;
  name: string;
}

/**
 * One name per row id. A row keeps its name when no other row shares it. Rows that tie (two exports
 * made in the same minute show the same time) get ` (1)`, ` (2)` in list order, so no two controls
 * on the screen end up with one accessible name.
 * @complexity O(n) in the rows.
 */
export function distinctRowNames({ rows }: { rows: readonly RowIdentity[] }, _options = {}): Map<string, string> {
  const idsByName = new Map<string, string[]>();
  for (const { id, name } of rows) {
    const ids = idsByName.get(name) ?? [];
    ids.push(id);
    idsByName.set(name, ids);
  }
  const names = new Map<string, string>();
  for (const [name, ids] of idsByName) {
    ids.forEach((id, index) => names.set(id, ids.length === 1 ? name : `${name} (${index + 1})`));
  }
  return names;
}

/**
 * The accessible name of one row control: the control's own visible label first (so the name still
 * contains what is on screen), then the row it acts on.
 * @complexity O(1).
 */
export function rowControlName({ label, rowName }: { label: string; rowName: string }, _options = {}): string {
  return `${label} ${rowName}`;
}
