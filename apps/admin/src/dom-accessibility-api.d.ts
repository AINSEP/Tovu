// The package's `exports` names no types, so its own declarations do not resolve. Only tests use it,
// through Testing Library, which already depends on it.
declare module "dom-accessibility-api" {
  export function computeAccessibleName(element: Element): string;
}
