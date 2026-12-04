import { Suspense, type ReactElement, type ReactNode } from "react";
import { expect } from "vitest";
import { AdminRecoveryBoundary } from "../lib/admin-recovery-boundary";

type PanelSuspenseProps = {
  children: ReactElement<unknown, (props: unknown) => ReactNode>;
  fallback: ReactElement;
};

export function getPanelRouteSuspense(
  { route }: { route: ReactNode },
  _optional = {},
): ReactElement<PanelSuspenseProps> {
  const recovery = route as ReactElement<{ children: ReactElement<PanelSuspenseProps> }>;
  expect(recovery.type).toBe(AdminRecoveryBoundary);
  const suspense = recovery.props.children;
  expect(suspense.type).toBe(Suspense);
  return suspense;
}

export function getPanelRouteScreen(
  { route }: { route: ReactNode },
  _optional = {},
): ReactNode {
  // The selected-panel component only delegates to the route renderer. Read its JSX without loading the screen.
  const { type: renderSelectedPanel, props } = getPanelRouteSuspense({ route }).props.children;
  return renderSelectedPanel(props);
}
