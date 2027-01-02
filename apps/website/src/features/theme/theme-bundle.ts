import { createHash } from "node:crypto";
import { ToolInputError } from "@jini-ai/core";
import { createServerLogger } from "#src/platform/observability/server-logger";
import { satisfies, validRange } from "semver";

const logger = createServerLogger({ event: "theme.bundle" });

export interface ThemeRequirement { id: string; range: string }
type Candidate = { version: string; enabled: boolean; conflict?: string };
type Package = { id: string; version: string; digest: string; conflict?: string; warning?: string };
export type BundlePorts = {
  installed: (id: string) => Promise<Candidate | undefined>;
  preview: (id: string) => Promise<Package | undefined>;
  install: (id: string, digest: string) => Promise<void>;
  enable: (id: string) => Promise<void>;
  restore: (id: string, version: string, added: boolean) => Promise<void>;
};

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

type Step = ThemeRequirement & {
  action: "present" | "enable" | "install" | "missing" | "conflict";
  version?: string;
  digest?: string;
  reason?: string;
  warning?: string;
};

async function inspect(requirement: ThemeRequirement, ports: BundlePorts): Promise<Step> {
  const { id, range } = requirement;
  const current = await ports.installed(id);
  if (current) {
    const { version, enabled, conflict } = current;
    if (conflict || !satisfies(version, range)) {
      return { ...requirement, action: "conflict", version, reason: conflict ?? "The installed version is outside the requested range. It will not be replaced." };
    }
    return { ...requirement, version, action: enabled ? "present" : "enable" };
  }
  return inspectPackage(requirement, await ports.preview(id));
}

function inspectPackage(requirement: ThemeRequirement, pkg: Package | undefined): Step {
  const { id, range } = requirement;
  if (!pkg) return { ...requirement, action: "missing", reason: "Supply a plugin folder or ZIP." };
  if (pkg.conflict || pkg.id !== id || !satisfies(pkg.version, range)) {
    return { ...requirement, action: "conflict", version: pkg.version, reason: pkg.conflict ?? "The package id or version does not match." };
  }
  return { ...requirement, action: "install", version: pkg.version, digest: pkg.digest, warning: pkg.warning };
}

export async function planBundle(theme: { id: string; version: string; plugins?: ThemeRequirement[] }, ports: BundlePorts) {
  const steps: Step[] = [];
  for (const requirement of theme.plugins ?? []) steps.push(await inspect(requirement, ports));
  const ready = steps.every(step => step.action !== "missing" && step.action !== "conflict");
  const plan = { themeId: theme.id, version: theme.version, steps, ready };
  return { ...plan, planId: createHash("sha256").update(JSON.stringify(plan)).digest("hex") };
}

async function undo(changed: Step[], ports: BundlePorts) {
  const remaining: string[] = [];
  for (const step of changed.reverse()) {
    try {
      await ports.restore(step.id, step.version ?? "", step.action === "install");
    } catch (error) {
      logger.warn({ message: "Could not restore a plugin after a theme switch failed" }, { meta: { pluginId: step.id }, error });
      remaining.push(step.id);
    }
  }
  if (remaining.length) throw new ToolInputError({ message: "Installation failed. Rollback was not completed for " + remaining.join(", ") + ". Check these plugins before retrying." });
}

/** The caller re-plans against the live roster, then supplies the digest of the reviewed plan.
 * The theme is the last write. Its own activation service verifies and restores the live selection. */
export async function runBundle<T>(plan: Awaited<ReturnType<typeof planBundle>>, planId: string, ports: BundlePorts, activate: () => Promise<T>) {
  if (planId !== plan.planId || !plan.ready) throw new ToolInputError({ message: "The bundle changed or has unresolved plugins. Review theme_plan_bundle again." });
  const changed: Step[] = [];
  try {
    for (const step of plan.steps) {
      if (step.action === "present") continue;
      if (step.action === "install") await ports.install(step.id, step.digest ?? "");
      changed.push(step);
      await ports.enable(step.id);
    }
    return await activate();
  } catch (error) {
    await undo(changed, ports);
    throw error;
  }
}
