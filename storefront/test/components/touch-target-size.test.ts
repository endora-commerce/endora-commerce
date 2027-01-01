import { globSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Issue #2863 — a control sized `min-h-11` looks like a 44px touch target and is not one here:
 * Tailwind's `11` is 2.75rem, the storefront's root font is 14px, so it renders 38.5px. The
 * `touch` size is 44px whatever the root font is, and `-11` may not come back.
 */
const ROOT = resolve(__dirname, '../..');
const FILES = globSync(['app/**/*.{ts,tsx,css}', 'components/**/*.{ts,tsx,css}', 'lib/**/*.{ts,tsx}'], { cwd: ROOT });

/** `h-11`, `min-w-11`, `size-11` and `2.75rem`, behind any variant or `!`, but not `h-110` or `gap-11`. */
const REM_TARGET = /(?<![\w-])(?:(?:min-)?[hw]|size)-(?:11(?![\w.])|\[2\.75rem\])/g;

function remTargets(source: string): string[] {
  return source.match(REM_TARGET) ?? [];
}

describe('storefront touch targets are 44 real pixels (#2863)', () => {
  it('sizes the `touch` token in pixels', () => {
    const css = readFileSync(resolve(ROOT, 'app/globals.css'), 'utf8');
    expect(/--spacing-touch:\s*([^;]+);/.exec(css)?.[1]).toBe('44px');
  });

  it('reads the storefront, and finds the token in use', () => {
    expect(FILES.length).toBeGreaterThan(200);
    expect(FILES.filter((file) => /min-h-touch\b/.test(readFileSync(resolve(ROOT, file), 'utf8'))).length).toBeGreaterThan(5);
  });

  it('has no control sized with the 38.5px `-11`: use `min-h-touch` / `min-w-touch`', () => {
    const found = FILES.flatMap((file) => remTargets(readFileSync(resolve(ROOT, file), 'utf8')).map((name) => `${file}: ${name}`));
    expect(found).toEqual([]);
  });

  it.each(['min-h-11', 'min-w-11', 'h-11', 'w-11', 'size-11', 'sm:min-h-11', '!min-h-11', 'min-h-11!', 'min-h-[2.75rem]'])(
    'would refuse `%s`',
    (name) => {
      expect(remTargets(`className="btn ${name} px-2"`)).toHaveLength(1);
    },
  );

  it.each(['min-h-touch', 'min-h-[44px]', 'h-1', 'h-110', 'gap-11', 'max-h-11', 'min-h-11.5', 'z-h-11'])('leaves `%s` alone', (name) => {
    expect(remTargets(`className="btn ${name} px-2"`)).toEqual([]);
  });
});
