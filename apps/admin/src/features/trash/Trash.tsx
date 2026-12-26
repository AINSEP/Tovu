import { Trash as TrashView } from "@jini-ai/admin/screens/trash/Trash";
import { translateAdminNavLabel } from "../../lib/admin-nav-i18n";
import { addedTrashKindLabel } from "./rules";
import { useWiredTrash } from "./hooks/use-trash.hooks";

/**
 * @file The admin's Trash route: `@jini-ai/admin`'s `Trash` screen bound to this host — the
 * controller hook to its `useWiredTrash` binding and this admin's bound sidebar-label translator.
 */

/**
 * The Trash screen. `useTrashHook` is the DI seam every screen in this app carries — a test mounts
 * this with a controller built over `createFakeTrashPort` instead of stubbing global `fetch`.
 */
export function Trash({ useTrashDisplayHook = useTrashDisplay, ...props }: { useTrashHook?: typeof useWiredTrash } & { useTrashDisplayHook?: typeof useTrashDisplay } = {}) {
  const useTrashHook = props.useTrashHook ?? useWiredTrash;
  return <TrashView useTrashHook={() => useTrashDisplayHook({ useTrashHook })} translateAdminNavLabel={translateAdminNavLabel} />;
}

// The shared table falls back to displaying unknown kinds verbatim. Only the table receives labels;
// restore and purge still use the controller's original rows and their canonical kinds.
function useTrashDisplay({ useTrashHook }: { useTrashHook: typeof useWiredTrash }, _optional = {}) {
  const controller = useTrashHook();
  const items = controller.items?.map(item => {
    const label = addedTrashKindLabel(item);
    return label ? { ...item, entityType: controller.t({ locale: controller.locale, key: label }) } : item;
  }) ?? null;
  return { ...controller, items };
}
