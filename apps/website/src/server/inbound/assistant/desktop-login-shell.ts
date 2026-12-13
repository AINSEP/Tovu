import { nodeLoginShellPorts, type LoginShellPorts } from "@jini-ai/platform/child-environment";

// Temporary for @jini-ai/platform 0.7.12. Remove once the Windows registry reader
// handles module loading under its restricted environment (Tovu CI 49061706888).
const IMPORT_UTILITY = 'Import-Module "$PSHOME\\Modules\\Microsoft.PowerShell.Utility\\Microsoft.PowerShell.Utility.psd1" -ErrorAction Stop; ';

/** Only the Windows Desktop registry probe needs this import. Jini still builds
 * the command, limits the child environment and timeout, and filters the result. */
export function desktopLoginShellOptions(
  { platform, desktop }: { platform: NodeJS.Platform; desktop: boolean },
  { createPorts = nodeLoginShellPorts } = {},
): { ports?: LoginShellPorts } {
  if (platform !== "win32" || !desktop) return {};
  const native = createPorts();
  return { ports: { ...native, runCommand(input, options) {
    const { file, args } = input;
    const script = args[3];
    if (file !== "powershell.exe" || args.length !== 4 || args[2] !== "-Command" ||
        !script?.endsWith("| ConvertTo-Json -Compress") || script.includes("Import-Module")) {
      return native.runCommand(input, options);
    }
    return native.runCommand({ ...input, args: [...args.slice(0, 3), IMPORT_UTILITY + script] }, options);
  } } };
}
