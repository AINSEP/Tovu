import type { ReactNode } from "react";
import { within } from "@testing-library/react";

export interface ListFixture {
  name: string;
  view: () => ReactNode;
  rowSelector: string;
  ready: () => Promise<unknown>;
  rowCount?: number;
  scope?: "dialog";
  exposeRow?: (row: HTMLElement) => void;
}

export type EngineListFixture = ListFixture & { source: string };

interface NamedControl {
  element: HTMLElement;
  name: string;
}

/** Read the same computed names that Testing Library uses to resolve a control by role. */
export function controlsByRole({ root, role }: { root: HTMLElement; role: string }, _optional = {}): NamedControl[] {
  const names = new Map<Element, string>();
  const controls = within(root).queryAllByRole(role, { name: (name, element) => {
    if (element) names.set(element, name);
    return true;
  } });
  return controls.map(element => ({ element, name: names.get(element) ?? "" }));
}

const ROW_ROLES = ["button", "link", "switch", "radio", "checkbox", "treeitem"] as const;

function rowControls({ root }: { root: HTMLElement }) {
  return ROW_ROLES.flatMap(role => controlsByRole({ root, role }).map(control => ({ ...control, role })));
}

/** Compare controls across rows, including disclosures that open one row at a time. */
export function inspectRowControls({ root, rows }: { root: HTMLElement; rows: HTMLElement[] }, { exposeRow }: Pick<ListFixture, "exposeRow"> = {}) {
  const controls = exposeRow ? undefined : rowControls({ root });
  const owners = new Map<string, number>();
  const duplicates = new Set<string>();
  const rowNames = rows.map((row, index) => {
    exposeRow?.(row);
    const visible = (controls ?? rowControls({ root })).filter(({ element }) => row.contains(element));
    return visible.map(({ role, name }) => {
      const key = `${role} ${JSON.stringify(name)}`;
      const owner = owners.get(key);
      if (owner !== undefined && owner !== index) duplicates.add(key);
      owners.set(key, index);
      return name;
    });
  });
  return { duplicates: [...duplicates], rowNames };
}
