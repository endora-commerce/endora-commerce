import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Below 1024 px the kit forces the page's grids into one or two equal columns
 * (issue #3232). It does so with `!important`, so a screen cannot correct it.
 *
 * A bare `1fr` track is `minmax(auto, 1fr)`: it never gets narrower than its
 * content. On a phone a wide table stretched the column it shares with a form,
 * and the form's Save button ended outside the screen, where the page clips it.
 * `minmax(0, 1fr)` keeps the track at the width it is given.
 *
 * jsdom lays nothing out, so the property is read where it is decided, in the
 * kit's stylesheet.
 */

const THEME = readFileSync(resolve(process.cwd(), '../packages/admin-kit/theme.css'), 'utf8')
  // A comment may name the declaration it explains.
  .replace(/\/\*[\s\S]*?\*\//g, '');

const FORCED = [...THEME.matchAll(/([^{}]+)\{[^{}]*?grid-template-columns:\s*([^;]+?)\s*!important/g)].map(
  (match) => ({ selector: match[1]?.trim() ?? '', columns: match[2] ?? '' }),
);

describe('the grid columns the kit forces on a narrow screen (#3232)', () => {
  it('finds the rule every grid of the page falls under', () => {
    expect(FORCED.some(({ selector }) => selector.includes('.b2b-main .grid'))).toBe(true);
  });

  it('lets every forced column shrink below its content', () => {
    const rigid = FORCED.filter(({ columns }) =>
      /\dfr\b/.test(columns.replace(/minmax\(0(?:px)?,\s*[\d.]+fr\)/g, '')),
    );
    expect(rigid).toEqual([]);
  });
});
