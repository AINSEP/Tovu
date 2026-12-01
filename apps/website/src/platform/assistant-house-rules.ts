import path from "node:path";

type HouseRulesPorts = {
  resolveBundledRoot: () => string;
  readText: (file: string) => string;
  warn: (message: string) => void;
};

/** owner decision 2026-11-30: Tovu policy is shipped content, independent of plugin activation.
 * Boot callers retain the result; no site data, lifecycle state or per-run file reads participate. */
export function loadAssistantHouseRules({ resolveBundledRoot, readText, warn }: HouseRulesPorts, _optional = {}): string {
  try {
    const text = readText(path.join(resolveBundledRoot(), "how-tovu-works", "house-rules.md")).trim();
    if (text) return text;
  } catch {
    // owner decision 2026-11-30: a missing bundle must never prevent an assistant run.
  }
  warn("Tovu assistant house rules are missing or unreadable. Runs will continue without them.");
  return "";
}

/** Keep the same product block first in each runtime's system guidance. Pure, O(prompt length). */
export function prependAssistantHouseRules({ prompt, houseRules }: { prompt: string; houseRules: string }, _optional = {}): string {
  return houseRules ? `${houseRules}\n\n${prompt}` : prompt;
}
