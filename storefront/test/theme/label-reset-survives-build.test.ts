import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Issue #3364 — the production CSS minifier folds `translate: none` into `transform` and drops it,
 * so a label that `-translate-y-1/2` lifts stays lifted, over what is above it, in a built storefront
 * only. The lift is undone through Tailwind's own variable instead.
 */
describe('labels that sit above their control', () => {
  it('undo the lift in a way the production build keeps', () => {
    const css = readFileSync(new URL('../../app/globals.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).not.toMatch(/translate:\s*none/);
    expect(css.match(/position: static;[^}]*--tw-translate-y: 0px;/g)).toHaveLength(2);
  });
});
