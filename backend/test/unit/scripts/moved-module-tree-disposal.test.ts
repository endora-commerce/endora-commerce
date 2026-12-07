import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { disposeFixtures, FIXTURE_DISPOSAL_BUDGET } from '../../helpers/moved-module-tree-fixture.js';

/**
 * A split module tree is a few hundred megabytes of copied packages, and
 * removing two of them one after the other with `rmSync` can outlast the
 * 30 s default hook timeout on a loaded disk — the file then fails with every
 * test green, and leaves its trees in the temp directory. The suites that
 * build these trees remove them through `disposeFixtures`, in parallel and
 * off the event loop, under a hook budget sized for it.
 */
describe('disposing moved-module-tree fixtures', () => {
  function tree(): string {
    const root = mkdtempSync(join(tmpdir(), 'fixture-disposal-'));
    for (const pkg of ['a', 'b', 'c']) {
      const dir = join(root, 'packages', pkg, 'src');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'index.ts'), 'export {};\n');
    }
    return root;
  }

  it('removes every tree it is given, asynchronously, and skips a fixture that was never built', async () => {
    const first = tree();
    const second = tree();

    const disposal = disposeFixtures({ root: first }, undefined, { root: second });
    expect(disposal).toBeInstanceOf(Promise);
    await disposal;

    expect(existsSync(first)).toBe(false);
    expect(existsSync(second)).toBe(false);
  });

  it('resolves for a tree that is already gone', async () => {
    const root = tree();
    await disposeFixtures({ root });
    await expect(disposeFixtures({ root })).resolves.toBeUndefined();
  });

  it('gives the disposing hook more than the 30 s default', () => {
    expect(FIXTURE_DISPOSAL_BUDGET).toBeGreaterThan(30_000);
  });
});
