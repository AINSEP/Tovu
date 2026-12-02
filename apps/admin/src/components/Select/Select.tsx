import "../../styles/select.css";
import { Select as PackageSelect, type SelectProps } from "@jini-ai/ui/admin-widgets";

export type { SelectOption } from "@jini-ai/ui/admin-widgets";

/** Host stylesheet + the package Select. An injected `useDropdown` takes the package's two-object
 *  `({ value, onChange, options }, { disabled })` signature and reaches it unchanged — no
 *  single-object adapter in between. */
export function Select(props: SelectProps) {
  return <PackageSelect {...props} />;
}

// Search/listbox rationale: Jini/packages/ui/src/features/admin-widgets/components/Select/Select.tsx.
