import { SITE_NAME_MAX_LENGTH } from './contracts/site-name.ts';

const normalized = ({ name }: { name: string }, _optional = {}): string => name.trim().toLowerCase();

/** Cards and tabs need distinct names even when different folders contain the same site title. */
export function uniqueSiteName(
  { name, names }: { name: string; names: readonly string[] }, _optional = {},
): string {
  const base = name.trim();
  const occupied = new Set(names.map((name) => normalized({ name })));
  if (!occupied.has(normalized({ name: base }))) return base;
  // The search ends on its own condition (a finite `occupied` always leaves a free number), so the
  // loop has no exit path that no input can reach.
  let number = 2;
  while (occupied.has(normalized({ name: withSuffix({ base, number }) }))) number += 1;
  return withSuffix({ base, number });
}

/** `base` with ` <number>` appended, trimmed first so the result stays within the CLI's name limit. */
function withSuffix({ base, number }: { base: string; number: number }, _optional = {}): string {
  const suffix = ` ${number}`;
  // The automatic suffix must not turn an otherwise valid Create into a CLI validation failure.
  const limit = SITE_NAME_MAX_LENGTH - suffix.length;
  const last = base.charCodeAt(limit - 1);
  const next = base.charCodeAt(limit);
  const splitsSurrogatePair = last >= 0xD800 && last <= 0xDBFF && next >= 0xDC00 && next <= 0xDFFF;
  return base.slice(0, splitsSurrogatePair ? limit - 1 : limit).trimEnd() + suffix;
}

/** Rename is an explicit choice, so silently substituting a different name would be misleading. */
export function duplicateSiteNameError(
  { name, names }: { name: string; names: readonly string[] }, _optional = {},
): string | null {
  return names.some((existing) => normalized({ name: existing }) === normalized({ name }))
    ? `A website named "${name.trim()}" is already tracked. Choose a different name.` : null;
}
