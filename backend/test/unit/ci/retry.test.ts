/**
 * `scripts/retry.sh` runs a command again when it fails. What matters is the end:
 * a command that keeps failing must still fail the step, and soon.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SCRIPT = fileURLToPath(new URL('../../../../scripts/retry.sh', import.meta.url));

describe('scripts/retry.sh', () => {
  let directory: string;
  const run = (...args: string[]): { status: number | null; stderr: string; tries: number } => {
    const { status, stderr } = spawnSync(SCRIPT, args, { cwd: directory, encoding: 'utf8' });
    let tries = 0;
    try {
      tries = readFileSync(join(directory, 'tries'), 'utf8').length;
    } catch {
      // The command never ran.
    }
    return { status, stderr, tries };
  };
  /** Counts its runs, and succeeds from the given one on. */
  const succeedsOn = (n: number): string[] => [
    'bash', '-c', `printf x >> tries; [ "$(wc -c < tries)" -ge ${n} ] || exit 7`,
  ];

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'retry-'));
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  it('runs a command that succeeds once', () => {
    expect(run('3', '0', ...succeedsOn(1))).toMatchObject({ status: 0, tries: 1, stderr: '' });
  });

  it('runs a command again after a failure, and stops when it succeeds', () => {
    expect(run('3', '0', ...succeedsOn(2))).toMatchObject({ status: 0, tries: 2 });
  });

  it('gives up after the last attempt, with the status of the command', () => {
    const result = run('3', '0', ...succeedsOn(4));
    expect(result).toMatchObject({ status: 7, tries: 3 });
    expect(result.stderr).toContain('::error::failed on all 3 attempts (exit 7)');
  });

  it('hands the arguments over as they are', () => {
    expect(run('1', '0', 'test', 'a  b', '=', 'a  b').status).toBe(0);
  });

  it.each([[[]], [['3', '0']], [['0', '0', 'true']], [['many', '0', 'true']], [['3', 'x', 'true']]])(
    'refuses %j',
    (args) => {
      expect(run(...args).status).toBe(2);
    },
  );
});
