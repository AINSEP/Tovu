/** Both admin gates accept the same two schemes. Keep token bytes unchanged after trimming the header. */
export function readAuthorizationCredential(
  { header }: { header: string | undefined },
  _optional: Record<string, never> = {},
): string | null {
  if (!header) return null;
  const match = /^(?:Bearer|ApiKey)[ \t]+(\S+)$/i.exec(header.trim());
  return match ? match[1] : null;
}
