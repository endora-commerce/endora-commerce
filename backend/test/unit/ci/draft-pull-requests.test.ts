import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { DRAFT_NAME_SUFFIX, pullRequestTypes, readWorkflowJobs } from '../../helpers/actions-workflows.js';

/**
 * A draft pull request runs three jobs; the rest start when it is marked ready.
 *
 * The organisation shares 20 concurrent jobs, and a draft is pushed to before
 * anybody means to merge it. The population is every workflow file with a
 * pull-request trigger, so a new one is held here without being listed.
 *
 * ## Why a skipped job also changes its name
 *
 * GitHub counts a job skipped by `if:` as **passed** for a required status
 * check:
 * https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/collaborating-on-repositories-with-code-quality-features/troubleshooting-required-status-checks
 * The results of a draft stay on its head commit, so a pull request
 * marked ready would be mergeable until its new runs appear. Under a name the
 * ruleset does not know, the required check is missing instead, and a missing
 * check blocks.
 *
 * GitHub does not evaluate the name of a skipped job: the list of checks shows
 * the expression as written (seen on pull request 4048). Evaluated, it would
 * read `test:frontend (draft)`. Either way it is not `test:frontend`.
 */

const WORKFLOW_DIR = fileURLToPath(new URL('../../../../.github/workflows/', import.meta.url));

/** The jobs a draft runs: cheap, or the answer an author needs first. */
const ON_A_DRAFT: readonly string[] = ['dco', 'quality', 'quality:static'];

/** GitHub's three defaults, which `types:` replaces, and the one that leaves draft. */
const TYPES: readonly string[] = ['opened', 'ready_for_review', 'reopened', 'synchronize'];

const NOT_A_DRAFT = '!github.event.pull_request.draft';

const onPullRequests = readdirSync(WORKFLOW_DIR)
  .filter((file) => /\.ya?ml$/.test(file))
  .map((file) => ({ file, source: readFileSync(join(WORKFLOW_DIR, file), 'utf8') }))
  // Any form of the trigger, the inline ones included; comments and the
  // `github.event.pull_request` context are not triggers.
  .filter(({ source }) =>
    source
      .split(/^jobs:\s*$/m)[0]!
      .split('\n')
      .some((line) => !line.trim().startsWith('#') && /(?<![.\w])pull_request(?:_target)?(?!\w)\s*(?:[:,\]]|$)/.test(line)),
  )
  .map(({ file, source }) => ({ file, types: pullRequestTypes(source), jobs: readWorkflowJobs(source) }));

const jobs = onPullRequests.flatMap(({ file, jobs: own }) => own.map((job) => ({ file, job })));

/** The job-level `if:`, on one line. */
function conditionOf(body: string): string {
  return /^ {4}if:\s*(.+)$/m.exec(body)?.[1]?.trim() ?? '';
}

describe('what a draft pull request runs', () => {
  it('read the workflows and the three jobs it keeps', () => {
    expect(onPullRequests.length).toBeGreaterThan(3);
    expect(onPullRequests.every(({ jobs: own }) => own.length > 0)).toBe(true);
    expect(jobs.map(({ job }) => job.name).filter((name) => ON_A_DRAFT.includes(name!)).sort()).toEqual([
      ...ON_A_DRAFT,
    ]);
  });

  for (const { file, job } of jobs) {
    const name = job.name ?? job.id;
    const condition = conditionOf(job.body);

    if (ON_A_DRAFT.includes(name)) {
      it(`runs \`${name}\` under its own name`, () => {
        expect(condition).not.toContain('draft');
        expect(job.body).not.toContain(DRAFT_NAME_SUFFIX);
      });
      continue;
    }

    it(`leaves out \`${name}\` (${file})`, () => {
      // Alone or as one more `&&` term: beside an `||` it would not decide.
      const terms = condition.replace(/^\$\{\{\s*|\s*\}\}$/g, '').split(/\s*&&\s*/);
      expect(
        terms,
        `\`${name}\` runs on a draft. Add \`if: \${{ ${NOT_A_DRAFT} }}\`, or name the job in ` +
          'ON_A_DRAFT with the reason an author needs it before the work is done.',
      ).toContain(NOT_A_DRAFT);
      expect(condition).not.toContain('||');
      expect(
        job.body.split('\n'),
        `skipped under the name \`${name}\`, the job would count as a passed required check`,
      ).toContain(`    name: ${name}${DRAFT_NAME_SUFFIX}`);
    });
  }

  for (const { file, types, jobs: own } of onPullRequests) {
    if (own.every((job) => ON_A_DRAFT.includes(job.name ?? job.id))) continue;
    it(`starts \`${file}\` when a draft is marked ready`, () => {
      expect(
        [...types].sort(),
        'without `ready_for_review` the jobs left out of a draft never run on its last commit; ' +
          'without one of the other three, a push or a reopening starts nothing',
      ).toEqual([...TYPES]);
    });
  }
});
