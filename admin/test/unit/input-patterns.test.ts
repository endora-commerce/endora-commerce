import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A browser compiles an input's `pattern` with the `v` flag, and an expression that does not
 * compile there is ignored: the field accepts anything and the console shows an error. A bare
 * hyphen at the end of a class (`[a-z_-]`) is such an expression; it needs `\-`.
 */
const REPO = resolve(process.cwd(), '..');
const ROOTS = [
  join(REPO, 'storefront/app'),
  join(REPO, 'storefront/components'),
  ...readdirSync(join(REPO, 'packages/modules')).map((id) => join(REPO, 'packages/modules', id, 'src/admin')),
];

function patterns(): { file: string; pattern: string }[] {
  return ROOTS.flatMap((root) => {
    let files: string[];
    try {
      files = readdirSync(root, { recursive: true, encoding: 'utf8' });
    } catch {
      return []; // a module without an admin part
    }
    return files
      .filter((file) => file.endsWith('.tsx') && !file.includes('.test.'))
      .flatMap((file) =>
        [...readFileSync(join(root, file), 'utf8').matchAll(/\bpattern="([^"]+)"/g)].map((match) => ({
          file,
          pattern: match[1] ?? '',
        })),
      );
  });
}

describe('input patterns', () => {
  it('finds the patterns it is about', () => {
    expect(patterns().length).toBeGreaterThan(4);
  });

  it.each(patterns())('$file: $pattern compiles the way a browser compiles it', ({ pattern }) => {
    expect(() => new RegExp(`^(?:${pattern})$`, 'v')).not.toThrow();
  });
});
