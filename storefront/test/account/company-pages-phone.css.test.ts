import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Issue #3386 — the company pages on a phone: the rules of `globals.css` that the members, join
 * requests, roles, payers, cart approval and quick-order screens share. A rule's absence is what
 * the issue saw, so each is read from the stylesheet, comments removed.
 */
const css = readFileSync(new URL('../../app/globals.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** The declarations of every rule whose selector list is exactly `selector`, one after the other. */
function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const found = [...css.matchAll(new RegExp(`(?:^|[}\\s])${escaped} \\{([^}]*)\\}`, 'g'))].map((m) => m[1]);
  expect(found.length, `no rule for ${selector}`).toBeGreaterThan(0);
  return found.join('\n');
}

describe('company pages on a phone (issue #3386)', () => {
  it('1. the open tab looks open: its own border, background and weight, not only its aria-current', () => {
    const open = rule(".b2b-account__tabs > [aria-current='page']");
    expect(open).toMatch(/border-fg|border-\[color:var\(--ink-900\)\]/);
    expect(open).toMatch(/bg-surface-alt/);
    expect(open).toMatch(/font-semibold/);
  });

  it('2. a floated label is not lifted by half its height over the top edge of its field', () => {
    // `-translate-y-1/2` is Tailwind 4's `translate`, which the floated state's `transform` leaves alone.
    const floated = css.match(/([^{}]+)\{\s*top: 6px; transform: translateY\(0\) scale\(0\.82\);([^}]*)\}/);
    expect(floated, 'the floated-label rule').not.toBeNull();
    expect(floated![1]).toContain('.b2b-auth__field:has(select) label');
    expect(floated![2]).toContain('--tw-translate-y: 0px');
    expect(rule('.b2b-auth__field:has(textarea) label')).toContain('--tw-translate-y: 0px');
    // Two fields in a dialog keep the form's row gap, so a label does not sit on the hint above it.
    expect(rule('.b2b-dialog__body > .b2b-auth__field + .b2b-auth__field')).toMatch(/mt-\[14px\]/);
  });

  it('3. a table wider than the frame shows that it scrolls: shadows at the edge where columns continue', () => {
    const frame = rule('.table-scroll');
    // Two covers that travel with the content (`local`) over two shadows fixed to the frame (`scroll`):
    // a shadow shows only on a side where the table goes on, and none while it fits. No script.
    expect(frame).toMatch(/background-attachment:\s*local,\s*local,\s*scroll,\s*scroll/);
    // Theme tokens only, so dark mode and the theme forks keep it (no raw colour).
    expect(frame).toContain('var(--surface)');
    expect(frame).toContain('var(--color-fg)');
    expect(frame).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
  });

  it('7. a heading in the account panel keeps its distance from what is above and below it', () => {
    const h2 = rule('.b2b-account__panel :where(h2)');
    expect(h2).toMatch(/mt-\[32px\]/);
    expect(h2).toMatch(/mb-\[12px\]/);
    const h3 = rule('.b2b-account__panel :where(h3)');
    expect(h3).toMatch(/mt-\[24px\]/);
    expect(h3).toMatch(/mb-\[8px\]/);
    expect(rule('.b2b-account__panel :where(h2, h3):first-child')).toMatch(/mt-0/);
    // The old reset outranked any spacing given at the lower specificity.
    expect(rule('.b2b-account__panel h2')).not.toMatch(/\bmt-0\b/);
  });
});
