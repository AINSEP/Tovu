/** npm's JavaScript CLI: the one npm exported, else the copy installed beside Node. */
export function resolveNpmCliEntrypoint(
  required?: { env?: Readonly<Record<string, string | undefined>>; execPath?: string; platform?: string },
  optional?: { exists?: (file: string) => boolean },
): string | undefined;
