import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  jobNeeds,
  readJobSteps,
  readWorkflowJobs,
  receivesBuiltPackages,
  type WorkflowJob,
} from '../../helpers/actions-workflows.js';

/**
 * `quality.yml` builds the packages once, and a required check still cannot
 * pass on work that did not happen.
 *
 * GitHub counts a **skipped** required check as passed, and a job whose `needs`
 * failed is skipped. So a job that waits for the build and carries a required
 * name would let a pull request merge exactly when its packages do not build.
 * Each required name is therefore a last job that runs with `always()` and
 * judges the results of the jobs that did the work. Which commands those jobs
 * run is `actions-floor-parity.test.ts`; this file holds the shape.
 */

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const JOBS = readWorkflowJobs(readFileSync(join(REPO_ROOT, '.github/workflows/quality.yml'), 'utf8'));

/** The required checks whose work other jobs do. `quality:static` does its own. */
const REPORTED = ['quality', 'test:backend:unit', 'test:frontend', 'release:changeset'] as const;

const named = (name: string): WorkflowJob => {
  const job = JOBS.find((candidate) => candidate.name === name);
  if (job === undefined) throw new Error(`quality.yml has no job named ${name}`);
  return job;
};
const conditionOf = (job: WorkflowJob): string | null =>
  /^ {4}if:\s*(.+?)\s*$/m.exec(job.body)?.[1] ?? null;
const reporters = REPORTED.map(named);

/** The verdict script as the workflow carries it, run the way a runner does. */
function verdict(job: WorkflowJob, results: string): number | null {
  const steps = readJobSteps(job);
  expect(steps, `\`${job.name}\` does something besides judging results`).toHaveLength(1);
  const script = job.body.slice(job.body.indexOf('run: |') + 'run: |'.length);
  return spawnSync('bash', ['-e', '-c', script], {
    env: { PATH: process.env['PATH'], RESULTS: results },
  }).status;
}

describe('a required check reports for the jobs that did its work', () => {
  for (const job of reporters) {
    describe(`\`${job.name}\``, () => {
      it('runs whatever happened to the jobs it waits for', () => {
        // `release:changeset` compares a pull request with its base, so it does
        // not exist on a push; on a pull request it always reports.
        expect(conditionOf(job)).toBe(
          job.name === 'release:changeset'
            ? "always() && github.event_name == 'pull_request'"
            : 'always()',
        );
      });

      it('reads the results of every job it needs', () => {
        expect(readJobSteps(job)[0]!.env['RESULTS']).toBe("${{ join(needs.*.result, ' ') }}");
        expect(jobNeeds(job)).toContain('packages-build');
        expect(jobNeeds(job).length).toBeGreaterThan(1);
      });

      it('passes when every result is success, and only then', () => {
        expect(verdict(job, 'success success')).toBe(0);
        for (const other of ['failure', 'cancelled', 'skipped', 'a-result-nobody-knows']) {
          expect(verdict(job, `success ${other}`), other).toBe(1);
          expect(verdict(job, `${other} success`), other).toBe(1);
        }
        expect(verdict(job, ''), 'no result at all').toBe(1);
      });
    });
  }

  it('waits for every job that works for it, named after the check', () => {
    // `<check>:<part>` is how a part says whose it is, so a part nobody waits
    // for is found by its name rather than by somebody reading the file.
    const parts = JOBS.filter((job) => !reporters.includes(job) && job.name !== 'packages:build');
    for (const part of parts) {
      if (part.name === 'quality:static') continue;
      const owner = reporters.find((job) => part.name!.startsWith(`${job.name}:`));
      expect(owner, `\`${part.name}\` belongs to no required check`).toBeDefined();
      expect(jobNeeds(owner!), `\`${owner!.name}\` does not wait for \`${part.name}\``).toContain(part.id);
    }
  });

  it('keeps `always()` off the jobs that do the work', () => {
    // GitHub does not stop an `always()` job when a newer push cancels the run.
    for (const job of JOBS.filter((candidate) => !reporters.includes(candidate))) {
      expect(conditionOf(job) ?? '', job.name ?? job.id).not.toMatch(/always\(\)|cancelled\(\)|failure\(\)/);
    }
  });
});

describe('the static checks run a few at a time', () => {
  const listed = JOBS.flatMap((job) => readJobSteps(job).map((step) => ({ job, lines: step.runLines }))).filter(
    ({ lines }) => lines.some((line) => line.includes('run-in-parallel.ts')),
  );

  it('in one step, whose whole list reaches the runner', () => {
    // The parity test counts a listed command as run. That holds only while the
    // list is the runner's stdin, from its first line to its last.
    expect(listed.map(({ job }) => job.name)).toEqual(['quality:checks']);
    const lines = listed[0]!.lines;
    expect(lines[0]).toBe("node backend/scripts/run-in-parallel.ts 4 <<'CHECKS'");
    expect(lines.at(-1)).toBe('CHECKS');
    const commands = lines.slice(1, -1);
    expect(commands.length).toBeGreaterThanOrEqual(40);
    for (const command of commands) expect(command).toMatch(/^pnpm /);
    expect(new Set(commands).size, 'a check is listed twice').toBe(commands.length);
  });

  it('and no step or job is allowed to fail', () => {
    for (const job of JOBS) {
      expect(job.body, job.name!).not.toContain('continue-on-error');
    }
  });
});

describe('one run builds the packages once', () => {
  const builder = named('packages:build');
  const receivers = JOBS.filter((job) => job.uses.some((use) => use.startsWith('actions/download-artifact@')));

  it('in one job, and hands them to every other job that runs workspace code', () => {
    const building = JOBS.filter((job) => job.runLines.includes('pnpm run build:packages'));
    expect(building.map((job) => job.name)).toEqual(['packages:build']);
    const working = JOBS.filter((job) => job !== builder && job.runLines.some((line) => line.startsWith('pnpm ')));
    expect(working.length).toBeGreaterThanOrEqual(4);
    expect(receivers).toEqual(working);
    for (const job of receivers) expect(receivesBuiltPackages(JOBS, job), job.name!).toBe(true);
  });

  it('packs both package levels after the build and before the upload', () => {
    const steps = readJobSteps(builder);
    const at = (test: (line: string) => boolean): number => steps.findIndex((step) => step.runLines.some(test));
    const build = at((line) => line === 'pnpm run build:packages');
    const pack = at((line) => line === 'tar -czf "$RUNNER_TEMP/package-dist.tgz" packages/*/dist packages/modules/*/dist');
    const upload = steps.findIndex((step) => step.uses?.startsWith('actions/upload-artifact@'));
    expect(build).toBeGreaterThan(-1);
    expect(pack).toBeGreaterThan(build);
    expect(upload).toBeGreaterThan(pack);
    expect(builder.body).toContain('if-no-files-found: error');
  });

  it('unpacks them dated now, before any workspace command', () => {
    // Without `-m` the files keep the build job's time, which is older than the
    // sources this job has just checked out, and `emitted-freshness.ts` refuses
    // them as stale.
    for (const job of receivers) {
      const unpack = job.runLines.indexOf('tar -xzmf "$RUNNER_TEMP/package-dist.tgz"');
      const first = job.runLines.findIndex((line) => /^pnpm\s+(--filter|-r|run)\b/.test(line));
      expect(unpack, job.name!).toBeGreaterThan(-1);
      expect(unpack, job.name!).toBeLessThan(first);
    }
  });
});
