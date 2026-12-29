import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Issue #3706 — since #3705 a label that floats to the top of its field also drops the resting
 * label's `-translate-y-1/2`, which Tailwind 4 writes as the `translate` property. The label's
 * transition named `top` and `transform` but not `translate`, so on focus the lift vanished at once
 * while `top` still glided: for 150ms the label sat over the text being typed (sign-in, registration).
 * The transition names `translate` too, so the two move together.
 */
describe('the floating label', () => {
  it('moves its translate with its top, not ahead of it', () => {
    const css = readFileSync(new URL('../../app/globals.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const rule = css.match(/\.b2b-auth__field label \{([^}]*)\}/)?.[1] ?? '';
    const transition = rule.match(/transition-\[([^\]]*)\]/)?.[1]?.split(',') ?? [];
    expect(transition).toEqual(expect.arrayContaining(['top', 'transform', 'translate']));
  });
});
