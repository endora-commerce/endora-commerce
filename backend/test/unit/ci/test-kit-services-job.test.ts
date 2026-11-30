import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { readWorkflowJobs } from '../../helpers/actions-workflows.js';

/**
 * Issue #2035 item 2 — `@endora-commerce/test-kit`'s service-bound tests
 * (`packages/test-kit/vitest.services.config.ts`) run in a GitHub Actions job
 * that has a PostgreSQL and a Redis, and in no workflow a pull request
 * triggers. GitLab ran them as `test:kit`; the port to Actions dropped them,
 * so they guarded nothing. D-198 keeps service-bound suites off pull requests,
 * which is why the home is `backend-suite.yml` (nightly and by hand).
 */
const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const WORKFLOWS = join(REPO_ROOT, '.github/workflows');
const read = (file: string): string => readFileSync(join(WORKFLOWS, file), 'utf8');

const COMMAND = 'pnpm --filter @endora-commerce/test-kit run test:services';

describe('the test-kit service-bound tests in GitHub Actions', () => {
  it('run in backend-suite.yml, in a job with PostgreSQL and Redis services', () => {
    const jobs = readWorkflowJobs(read('backend-suite.yml')).filter((job) => job.runLines.includes(COMMAND));
    expect(jobs, 'no backend-suite.yml job runs the test-kit service tests').toHaveLength(1);
    const body = jobs[0]!.body;
    expect(body).toMatch(/^ {6}postgres:$/m);
    expect(body).toMatch(/^ {6}redis:$/m);
    expect(body).toMatch(/TEST_DATABASE_URL: postgresql:/);
    expect(body).toMatch(/REDIS_URL: redis:/);
  });

  it('run once per suite, not once per shard', () => {
    // The step sits in the sharded `test:backend` job, so its `if:` keeps it to
    // one shard: five runs over one database server would race on nothing but
    // would spend four times the minutes for no extra coverage.
    const source = read('backend-suite.yml');
    const at = source.indexOf(`run: ${COMMAND}`);
    expect(at, 'the step is missing').toBeGreaterThan(-1);
    const stepHead = source.slice(source.lastIndexOf('      - ', at), at);
    expect(stepHead).toMatch(/if: \$\{\{ !cancelled\(\) && matrix\.shard == 1 \}\}/);
  });

  it('run in no workflow a pull request triggers (D-198)', () => {
    for (const file of readdirSync(WORKFLOWS).filter((name) => name.endsWith('.yml'))) {
      const source = read(file);
      if (!/^ {2}pull_request(_target)?:/m.test(source) && !/^on:.*pull_request/m.test(source)) continue;
      expect(source, `${file} runs on pull requests and must not run the service tests`).not.toContain(COMMAND);
    }
  });
});
