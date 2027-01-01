import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { readJobSteps, readWorkflowJobs } from '../../helpers/actions-workflows.js';

/**
 * `scripts/run-in-parallel.ts`, which runs the static checks of `quality.yml`.
 * Run as the workflow runs it: with `node`, the commands on stdin.
 */
const SCRIPT = fileURLToPath(new URL('../../../scripts/run-in-parallel.ts', import.meta.url));

function runAll(commands: readonly string[], limit = '4'): { status: number | null; out: string } {
  const result = spawnSync(process.execPath, [SCRIPT, limit], {
    input: commands.join('\n'),
    encoding: 'utf8',
  });
  return { status: result.status, out: result.stdout };
}

describe('running a list of commands a few at a time', () => {
  it('passes when every command passes, and runs each one once', () => {
    const { status, out } = runAll(['echo a-one', '', '# echo commented', '  echo a-two  ', 'echo a-three'], '2');
    expect(status).toBe(0);
    expect(out.match(/^a-\w+$/gm)?.sort()).toEqual(['a-one', 'a-three', 'a-two']);
    expect(out).toContain('ran=3 of 3 failed=0');
  });

  it('fails when any command fails, names every failure and still runs the rest', () => {
    const { status, out } = runAll(['exit 3', 'echo after', 'kill -9 $$', 'no-such-command-here'], '1');
    expect(status).toBe(1);
    expect(out).toMatch(/^after$/m);
    expect(out).toContain('ran=4 of 4 failed=3');
    expect(out).toContain('::error::exit 3: exit 3');
    expect(out).toContain('::error::kill -9 $$: killed by SIGKILL');
    expect(out).toContain('::error::no-such-command-here: exit 127');
  });

  it('fails when only the last command to finish fails', () => {
    expect(runAll(['true', 'true', 'sleep 0.3; false']).status).toBe(1);
  });

  it('prints one command’s output in one piece, with its errors, and leaves a failure uncollapsed', () => {
    const talk = (name: string, end: string): string =>
      `for i in 1 2 3; do echo ${name}$i; echo ${name}$i-err >&2; sleep 0.05; done; ${end}`;
    const { out } = runAll([talk('x', 'true'), talk('y', 'false')]);
    const block = (name: string): string[] =>
      out.split('\n').filter((line) => /^[xy]\d/.test(line)).filter((line) => line.startsWith(name));
    expect(block('x')).toHaveLength(6);
    expect(block('y')).toHaveLength(6);
    const order = out.split('\n').filter((line) => /^[xy]\d/.test(line)).map((line) => line[0]).join('');
    expect(['xxxxxxyyyyyy', 'yyyyyyxxxxxx']).toContain(order);
    expect(out).toMatch(/^::group::ok .*echo x/m);
    expect(out).toMatch(/^FAILED \(exit 1\) .*echo y/m);
  });

  it('never runs more than the limit at once', () => {
    const stamp = 'echo "start $(date +%s%N)"; sleep 0.3; echo "end $(date +%s%N)"';
    const { out } = runAll(Array.from({ length: 6 }, () => stamp), '3');
    const events = [...out.matchAll(/^(start|end) (\d+)$/gm)]
      .map((match) => ({ step: match[1] === 'start' ? 1 : -1, at: BigInt(match[2]!) }))
      .sort((a, b) => (a.at < b.at ? -1 : 1));
    expect(events).toHaveLength(12);
    let running = 0;
    expect(Math.max(...events.map(({ step }) => (running += step)))).toBeLessThanOrEqual(3);
  });

  it('does run as many as the limit at once', () => {
    // Each command ends only once all three have started, so a runner that
    // starts fewer never finishes them. How fast the machine is does not matter:
    // the wait gives up after a minute, and only then does the command fail.
    const directory = mkdtempSync(join(tmpdir(), 'run-in-parallel-'));
    try {
      const meet = (name: string): string =>
        `touch '${directory}/${name}'; for i in $(seq 600); do ` +
        `[ "$(ls '${directory}' | wc -l)" -eq 3 ] && exit 0; sleep 0.1; done; exit 1`;
      expect(runAll(['a', 'b', 'c'].map(meet), '3').status).toBe(0);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }, 120_000);

  it('refuses an empty list and a limit it cannot read', () => {
    expect(runAll([]).status).toBe(2);
    expect(runAll(['# only a comment']).status).toBe(2);
    for (const limit of ['0', '-1', '1.5', 'four', '']) expect(runAll(['true'], limit).status, limit).toBe(2);
  });
});

describe('the static checks of `quality.yml`', () => {
  const workflow = new URL('../../../../.github/workflows/quality.yml', import.meta.url);
  const jobs = readWorkflowJobs(readFileSync(workflow, 'utf8'));
  const listed = jobs
    .flatMap((job) => readJobSteps(job).map((step) => step.runLines))
    .filter((lines) => lines.some((line) => line.includes('run-in-parallel.ts')));

  it('all reach the runner, in one list', () => {
    // `actions-floor-parity.test.ts` counts a listed command as run. That holds
    // only while the list is the runner's stdin, from its first line to its last.
    expect(listed).toHaveLength(1);
    const lines = listed[0]!;
    expect(lines[0]).toBe("node backend/scripts/run-in-parallel.ts 4 <<'CHECKS'");
    expect(lines.at(-1)).toBe('CHECKS');
    const commands = lines.slice(1, -1);
    expect(commands.length).toBeGreaterThanOrEqual(40);
    for (const command of commands) expect(command).toMatch(/^pnpm /);
    expect(new Set(commands).size, 'a check is listed twice').toBe(commands.length);
  });

  it('are not allowed to fail', () => {
    for (const job of jobs) expect(job.body, job.name ?? job.id).not.toContain('continue-on-error');
  });
});
