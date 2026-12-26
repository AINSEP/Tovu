import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/** @file The chat button stacks above the phone navigation drawer, so the sheet must hide it while
 * the drawer is open. Read as text: jsdom applies neither media queries nor `:has()`. */
const css = readFileSync(resolve(process.cwd(), 'src/styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

describe('chat button and the phone navigation drawer', () => {
  it('hides the button while the drawer is open', () => {
    expect(css).toMatch(/\.jini-admin-layout:has\(> \.cms-nav\.is-open\) > \.chat-fab \{\s*display: none;\s*\}/);
  });
});
