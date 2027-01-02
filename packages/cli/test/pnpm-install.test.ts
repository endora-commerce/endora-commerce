import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { INSTALL_AFTER_CHANGE } from '../src/lib/pnpm-install.js';

/**
 * The install after a change of `package.json`, run by pnpm itself in a pipeline's environment.
 * `acceptance:instance-upgrade` failed there: pnpm froze the lockfile the upgrade had just pruned.
 */
describe('the install after a change of package.json, in a pipeline', () => {
  let dir: string;
  const project = () => join(dir, 'project');
  const declare = (names: readonly string[]): void =>
    writeFileSync(
      join(project(), 'package.json'),
      JSON.stringify({ name: 'project', dependencies: Object.fromEntries(names.map((name) => [name, `link:../${name}`])) }),
    );
  // Linked packages only, so nothing is fetched.
  const pnpm = (argv: readonly string[], pipeline: NodeJS.ProcessEnv) =>
    spawnSync('pnpm', [...argv], { cwd: project(), encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: '', ...pipeline } });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'endora-pnpm-install-'));
    for (const name of ['one', 'two', 'project']) mkdirSync(join(dir, name));
    for (const name of ['one', 'two']) writeFileSync(join(dir, name, 'package.json'), JSON.stringify({ name, version: '1.0.0' }));
    declare(['one']);
    expect(pnpm(['install'], { CI: 'false' }).status).toBe(0);
    declare(['one', 'two']);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it.each([{ CI: 'true' }, { CI: undefined, GITHUB_ACTIONS: 'true' }])('goes through with %o, where a bare install is refused', (pipeline) => {
    const bare = pnpm(['install'], pipeline);
    expect(bare.status).toBe(1);
    expect(bare.stdout + bare.stderr).toContain('ERR_PNPM_OUTDATED_LOCKFILE');

    const run = pnpm(INSTALL_AFTER_CHANGE, pipeline);
    expect(run.status, run.stdout + run.stderr).toBe(0);
    expect(readFileSync(join(project(), 'pnpm-lock.yaml'), 'utf8')).toContain('link:../two');
  }, 60_000);
});
