import { validRange } from "semver";

/** @file The `plugins` list of a theme manifest. Public pages read manifests, so this stays apart from the
 *  planner in `theme-bundle.ts` and the packages that loads. */
export interface ThemeRequirement { id: string; range: string }

function isRange(range: unknown): range is string {
  return typeof range === "string" && Boolean(range.trim()) && Boolean(validRange(range));
}

export function themeRequirements(value: unknown): { plugins?: ThemeRequirement[] } {
  if (value === undefined) return {};
  if (!Array.isArray(value)) throw new Error("plugins must be a list of plugin ids and version ranges.");
  const seen = new Set<string>();
  const plugins = value.map((item: unknown) => {
    if (!item || typeof item !== "object" || !("id" in item) || !("range" in item)) throw new Error("Each plugin needs an id and range.");
    const { id, range } = item;
    if (typeof id !== "string" || !id.trim() || seen.has(id)) throw new Error("Give each plugin a unique id.");
    if (!isRange(range)) throw new Error("Give each plugin a valid version range.");
    seen.add(id);
    return { id, range };
  });
  return { plugins };
}
