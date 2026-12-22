import assert from "node:assert/strict";

const AUTHOR_LEAD_IN = "Skill author’s description: ";

/**
 * Returns the skill author's frontmatter text from a Jini 0.7.4x installed-skill tool description.
 * Jini wraps it in a sectioned description and quotes it, whitespace-collapsed, at the end of the
 * "Use when:" line; this checks that frame and gives back exactly what was quoted.
 */
export function skillAuthorText(description: string | undefined, skillName: string): string {
  assert.ok(description, "the skill tool must have a description");
  const [title, useWhen] = description.split("\n");
  assert.equal(title, `Read the installed ${skillName} skill instructions or one supporting text file.`);
  assert.ok(useWhen?.startsWith("Use when: "), "the second line must be the Use when section");
  const start = useWhen.indexOf(AUTHOR_LEAD_IN);
  assert.notEqual(start, -1, "the Use when section must quote the skill author's description");
  return useWhen.slice(start + AUTHOR_LEAD_IN.length);
}
