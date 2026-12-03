/** An admin guest sends only the reference its own boundary already recorded. */
export const GUEST_RECOVERY_CHANNELS = {
  scope: 'tovu:guest-recovery:scope',
  failure: 'tovu:guest-recovery:failure',
} as const;
export const ADMIN_RENDER_FAILED = 'ADMIN_RENDER_FAILED';

export type GuestRenderFailure = { code: typeof ADMIN_RENDER_FAILED; errorId: string };

export function readGuestRenderFailure({ value }: { value: unknown }, _optional = {}): GuestRenderFailure | undefined {
  if (!value || typeof value !== 'object') return;
  const record = value as Partial<GuestRenderFailure>;
  if (record.code !== ADMIN_RENDER_FAILED || typeof record.errorId !== 'string' || !/^ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}$/.test(record.errorId)) return;
  return { code: ADMIN_RENDER_FAILED, errorId: record.errorId };
}
