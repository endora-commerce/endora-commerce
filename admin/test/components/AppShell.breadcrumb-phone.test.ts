import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Issue #4008 — on a phone a long current-screen name cut the link back to one letter
 * (`Z… › Stany zamówień wysłanych przed…`). The link back keeps its natural width, up to a share of the
 * bar, and the current name gives way first: the page heading repeats it in full. Issue #3882 still
 * holds: the name keeps a second line before it is cut.
 *
 * jsdom evaluates no media query and lays nothing out, so the rule is read where it is decided, the
 * kit stylesheet's phone block.
 */

const repoRoot = resolve(__dirname, '../../..');
const themeCss = readFileSync(resolve(repoRoot, 'packages/admin-kit/theme.css'), 'utf8');

/** The body of the first `@media (max-width: 1023px)` block that styles the crumbs, braces balanced. */
function phoneCrumbBlock(css: string): string {
  const opener = /@media\s*\(max-width:\s*1023px\)\s*\{/g;
  for (let match = opener.exec(css); match; match = opener.exec(css)) {
    let depth = 1;
    let i = opener.lastIndex;
    for (; i < css.length && depth > 0; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
    }
    const body = css.slice(opener.lastIndex, i - 1);
    if (body.includes('.b2b-topbar__crumbs .crumb')) return body;
  }
  throw new Error('no phone block styles the crumbs');
}

/** Every declaration the block gives `selector` exactly, later rules overriding earlier ones. */
function declarations(block: string, selector: string): Record<string, string> {
  const out: Record<string, string> = {};
  const rule = /([^{}]+)\{([^{}]*)\}/g;
  const plain = block.replace(/\/\*[\s\S]*?\*\//g, '');
  for (let match = rule.exec(plain); match; match = rule.exec(plain)) {
    // A comma inside `:is(…)` does not separate selectors.
    const selectors = match[1]!.split(/,(?![^(]*\))/).map((s) => s.trim().replace(/\s+/g, ' '));
    if (!selectors.includes(selector)) continue;
    for (const decl of match[2]!.split(';')) {
      const [prop, ...value] = decl.split(':');
      if (prop && value.length > 0) out[prop.trim()] = value.join(':').trim();
    }
  }
  return out;
}

describe('the breadcrumb on a phone (issue #4008)', () => {
  const block = phoneCrumbBlock(themeCss);

  it('keeps the link back at its own width, up to a share of the bar, and cuts it only past that', () => {
    const parent = { ...declarations(block, '.b2b-topbar__crumbs .crumb'), ...declarations(block, '.b2b-topbar__crumbs .crumb:not(:last-child)') };
    expect(parent['flex-shrink']).toBe('0');
    // 45 % of the trail, and never more than the half that leaves the current name its own minimum.
    expect(parent['max-width']).toBe('min(45%, calc(50% - 10px))');
    expect(parent['white-space']).toBe('nowrap');
  });

  // Follow-up on #4008 — neither crumb is ever cut down to a letter or two: eight characters of text
  // each, or an even half of the trail where a touch bar leaves less room (measured at 390 px in
  // Chromium: 118 px for the trail, where two 8ch crumbs ran 17 px under the search button).
  it('keeps eight characters of each crumb, or half the trail where there is not room for both', () => {
    const parent = { ...declarations(block, '.b2b-topbar__crumbs .crumb'), ...declarations(block, '.b2b-topbar__crumbs .crumb:not(:last-child)') };
    const current = { ...declarations(block, '.b2b-topbar__crumbs .crumb'), ...declarations(block, '.b2b-topbar__crumbs .crumb:last-child') };
    // The last crumb also holds its chevron (12px) and the gap after it (4px); the trail's gap is 4px.
    expect(parent['min-width']).toBe('min(8ch, calc(50% - 10px))');
    expect(current['min-width']).toBe('min(calc(8ch + 16px), calc(50% + 6px))');
    expect(declarations(block, '.b2b-topbar__crumbs .crumb-sep')['flex-shrink']).toBe('0');
    expect(declarations(block, '.b2b-topbar__crumbs, .b2b-topbar__crumbs .crumb'.split(', ')[1]!)['gap']).toBe('4px');
  });

  it('lets the current screen name give way first, on two lines before it is cut', () => {
    const current = declarations(block, '.b2b-topbar__crumbs .crumb:last-child');
    expect(current['flex']).toBe('1 1 0');
    expect(current['white-space']).toBe('normal');
    const name = declarations(block, '.b2b-topbar__crumbs .crumb:last-child :is(.crumb-link, .crumb-cur)');
    expect(name['-webkit-line-clamp']).toBe('2');
  });
});
