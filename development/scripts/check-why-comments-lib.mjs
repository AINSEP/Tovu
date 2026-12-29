/**
 * The allow-list reader of the why-comment gate. The gate's matching (reading the diff, finding the
 * deleted comment blocks, deciding whether their text survives) is `@jini-ai/devops/host-checks`.
 * Tovu keeps this one reader because the engine's `parseWhyCommentsDebt` is stricter than Tovu's
 * debt file (it demands exactly two keys, 12-hex ids and no repeated id) and it is not exported;
 * switching would reject entries this repo's exception list already holds.
 */

/** Allow-list: `{ version: 1, allow: [{ id, reason }] }`. A missing reason is an error, never a silent pass. */
export function parseDebt(jsonText) {
  const parsed = JSON.parse(jsonText);
  if (!parsed || !Array.isArray(parsed.allow)) throw new Error('why-comments debt file needs an "allow" array');
  for (const entry of parsed.allow) {
    if (!entry || typeof entry.id !== 'string' || typeof entry.reason !== 'string' || entry.reason.trim() === '') {
      throw new Error(`why-comments debt entry ${JSON.stringify(entry)} needs an "id" and a non-empty "reason"`);
    }
  }
  return new Map(parsed.allow.map(entry => [entry.id, entry.reason]));
}
