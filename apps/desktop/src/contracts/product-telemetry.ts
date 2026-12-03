/** Shell-only, closed IPC contract. No site identity or arbitrary event properties. */
export const SHELL_RECOVERY_CHANNEL = 'tovu:shell-recovery';
export type ShellFailurePayload = { kind: 'render' | 'mount'; message: string; stack: string };
export type ShellFailureReply = { errorId: string } | undefined;
export const PRODUCT_TELEMETRY_CHANNEL = 'tovu:product-telemetry';
export type ShellTelemetryPayload = { kind: 'error'; message: string; stack: string }
  | { kind: 'action' | 'screen'; id: string };
export interface ShellTelemetryBridge {
  report(required: { payload: ShellTelemetryPayload }, options?: Record<string, never>): void;
  reportShellFailure?(required: { payload: ShellFailurePayload }, optional?: Record<string, never>): Promise<ShellFailureReply>;
}
declare global { interface Window { tovuTelemetry?: ShellTelemetryBridge } }
