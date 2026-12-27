import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

type CredentialField = { name: string; required?: boolean };
type DeployTarget = { id: string; credential?: { fields: CredentialField[] } };

/** The host may require a field the shared plugin treats as optional. Keeping the policy in
 * the plugin overlay applies it to both the rendered form and the store's descriptor validation.
 */
function requireCredentialFields({ pluginDir, policyFile }: { pluginDir: string; policyFile: string }): void {
  const declaration = path.join(pluginDir, "jini-deploy-targets.json");
  const manifest = JSON.parse(readFileSync(declaration, "utf8")) as { targets: DeployTarget[] };
  const policy = JSON.parse(readFileSync(policyFile, "utf8")) as Record<string, string[]>;
  for (const [targetId, names] of Object.entries(policy)) {
    const target = manifest.targets.find(candidate => candidate.id === targetId);
    for (const name of names) {
      const field = target?.credential?.fields.find(candidate => candidate.name === name);
      // A stale policy must fail the build before a renamed field silently becomes optional.
      if (!field) throw new Error(`Unknown required credential field ${targetId}.${name}`);
      field.required = true;
    }
  }
  writeFileSync(declaration, `${JSON.stringify(manifest, null, 2)}\n`);
}

/** Project product-owned constraints onto the copied payload without editing the registry package. */
export function projectBundledAgentPluginPolicy({ repoRoot, pluginDir, pluginId }: {
  repoRoot: string; pluginDir: string; pluginId: string;
}): void {
  const overlay = path.join(repoRoot, "content", "agent-plugin-overlays", pluginId);
  const credentialPolicy = path.join(overlay, "required-credential-fields.json");
  if (existsSync(credentialPolicy)) requireCredentialFields({ pluginDir, policyFile: credentialPolicy });

  const skill = path.join(overlay, "SKILL.md");
  if (existsSync(skill)) copyFileSync(skill, path.join(pluginDir, "skills", pluginId, "SKILL.md"));
}
