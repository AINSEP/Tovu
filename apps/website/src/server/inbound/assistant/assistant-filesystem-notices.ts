import type { AssistantCliPermissions } from '@tovu/contracts/assistant-subagents-policy';

/** Explain the site launch's personal-configuration boundaries without exposing settings or paths.
 * Pure, O(1); provider enforcement fallbacks are disclosed by the executor after its CLI probe.
 */
export function buildAssistantFilesystemNotices({ agentId, capabilities }: {
  agentId: string; capabilities: AssistantCliPermissions['capabilities'];
}, { platform = process.platform }: { platform?: NodeJS.Platform } = {}): string {
  if (agentId !== 'claude') return '';
  const lines: string[] = [];
  if (!capabilities.userSettings) lines.push('Site chat does not inherit your personal Claude hooks or permissions.');
  if (capabilities.userMcp) lines.push('Personal MCP servers are not folder-limited.');
  if (platform === 'win32' && capabilities.shell) lines.push('shell is not folder-limited on this platform');
  return lines.length ? `\n${lines.join('\n')}\n` : '';
}
