/**
 * `scripts/docs-only-change.ts` decides whether a pull request may leave out the
 * steps no page can affect. A wrong `true` is a green that tested nothing, so
 * these tests lean on the cases that must answer `false`.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { isDocsOnly, READ_BY_FRONTEND_TESTS } from '../../../scripts/docs-only-change.js';
import { readJobSteps, readWorkflowJobs } from '../../helpers/actions-workflows.js';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const SCRIPT = join(ROOT, 'backend/scripts/docs-only-change.ts');

describe('which files are documentation', () => {
  it.each([
    'AGENTS.md',
    'docs/docs/architecture/kernel.md',
    'docs/docs/intro.mdx',
    'docs/i18n/pl/docusaurus-plugin-content-docs/current/intro.md',
    'docs/i18n/pl/code.json',
    'docs/translation-cache/pl/intro.json',
    'specs/217-sitemap-index/contracts/sitemap.md',
  ])('%s is', (file) => {
    expect(isDocsOnly([file])).toBe(true);
  });

  it.each([
    'backend/src/index.ts',
    'packages/contracts/src/orders.ts',
    'packages/modules/seo/docs/seo.md', // read by the module's own test
    'packages/cli/README.md',
    'docs/package.json',
    'docs/docusaurus.config.js',
    'docs/docs/example.ts',
    'specs/213-url-redirects/fixtures/rules.csv',
    '.github/workflows/quality.yml',
    '.changeset/some-change.md',
    'README.md',
    'pnpm-lock.yaml',
    'a-file-nobody-thought-of',
    'backend/docs/docs/page.md',
    ...READ_BY_FRONTEND_TESTS,
  ])('%s is not', (file) => {
    expect(isDocsOnly([file])).toBe(false);
  });

  it('one other file among pages runs everything', () => {
    expect(isDocsOnly(['specs/a/spec.md', 'docs/docs/b.md', 'admin/src/app.tsx'])).toBe(false);
  });

  it('no file at all runs everything', () => {
    expect(isDocsOnly([])).toBe(false);
  });
});

describe('the answer the workflow reads', () => {
  let repository: string;
  const git = (...args: string[]): string =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      cwd: repository,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  const write = (file: string, text: string): void => {
    mkdirSync(dirname(join(repository, file)), { recursive: true });
    writeFileSync(join(repository, file), text);
  };
  const commit = (message: string): void => {
    git('add', '--all');
    git('commit', '--quiet', '--message', message);
  };
  /** A pull request whose branch does `change`, merged into a base that moved on. */
  const pullRequest = (change: () => void): void => {
    git('checkout', '--quiet', '-b', 'topic');
    change();
    commit('topic');
    git('checkout', '--quiet', 'base');
    write('backend/moved-on.ts', 'export {};\n');
    commit('the base moves on');
    git('merge', '--quiet', '--no-ff', '--message', 'merge', 'topic');
  };
  const answer = (event = 'pull_request', cwd = repository): string => {
    const output = join(repository, '.git', 'github-output');
    rmSync(output, { force: true });
    const { status } = spawnSync('node', [SCRIPT], {
      cwd,
      env: { ...process.env, GITHUB_EVENT_NAME: event, GITHUB_OUTPUT: output },
    });
    expect(status).toBe(0);
    return existsSync(output) ? readFileSync(output, 'utf8') : '';
  };

  beforeEach(() => {
    repository = mkdtempSync(join(tmpdir(), 'docs-only-change-'));
    git('init', '--quiet', '--initial-branch=base');
    write('specs/a/spec.md', 'one\n');
    write('admin/src/app.ts', 'export const a = 1;\nexport const b = 2;\nexport const c = 3;\n');
    commit('base');
  });
  afterEach(() => rmSync(repository, { recursive: true, force: true }));

  it('is true for pages alone, though the base has moved on in code', () => {
    pullRequest(() => write('specs/a/spec.md', 'two\n'));
    expect(answer()).toBe('docs_only=true\n');
  });

  it('is false when code changes as well', () => {
    pullRequest(() => {
      write('specs/a/spec.md', 'two\n');
      write('admin/src/app.ts', 'export {};\n');
    });
    expect(answer()).toBe('docs_only=false\n');
  });

  it('is false when a source file is moved among the pages', () => {
    pullRequest(() => git('mv', 'admin/src/app.ts', 'specs/a/app.md'));
    expect(answer()).toBe('docs_only=false\n');
  });

  it('is false for a push, whatever it changes', () => {
    pullRequest(() => write('specs/a/spec.md', 'two\n'));
    expect(answer('push')).toBe('docs_only=false\n');
  });

  it('is false when the checkout is not a merge commit', () => {
    write('specs/a/spec.md', 'two\n');
    commit('no merge');
    expect(answer()).toBe('docs_only=false\n');
  });

  it('is false outside a repository', () => {
    const elsewhere = mkdtempSync(join(tmpdir(), 'docs-only-change-none-'));
    try {
      expect(answer('pull_request', elsewhere)).toBe('docs_only=false\n');
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });
});

describe('what the answer may leave out', () => {
  const CONDITION = "steps.scope.outputs.docs_only != 'true'";
  const jobs = ['quality', 'storefront-build'].flatMap((workflow) =>
    readWorkflowJobs(readFileSync(join(ROOT, `.github/workflows/${workflow}.yml`), 'utf8')),
  );
  const conditional = jobs.flatMap((job) =>
    job.body
      .split(/\n(?= {6}- )/)
      .filter((step) => /^\s+(?:- )?if:/m.test(step) && step.startsWith('      - '))
      .map((step) => ({ job: job.name ?? job.id, step })),
  );

  it('is this list of steps and no other', () => {
    const commands = conditional.map(
      ({ job, step }) => `${job}: ${/(?:run: |uses: (?=actions\/))([^@\n]+?)(?:@.*)?$/m.exec(step)?.[1]}`,
    );
    expect(commands).toEqual([
      'quality:checks: pnpm -r run typecheck',
      'quality:checks: pnpm -r run lint',
      'test:frontend:packages: pnpm install --frozen-lockfile',
      'test:frontend:packages: actions/download-artifact',
      'test:frontend:packages: tar -xzmf "$RUNNER_TEMP/package-dist.tgz"',
      "test:frontend:packages: pnpm --filter '!backend' --filter '!admin' run test",
      'test:frontend:admin (shard ${{ matrix.shard }}/2): pnpm install --frozen-lockfile',
      'test:frontend:admin (shard ${{ matrix.shard }}/2): actions/download-artifact',
      'test:frontend:admin (shard ${{ matrix.shard }}/2): tar -xzmf "$RUNNER_TEMP/package-dist.tgz"',
      'test:frontend:admin (shard ${{ matrix.shard }}/2): pnpm --filter admin run test --shard=${{ matrix.shard }}/2',
      'build:storefront: pnpm install --frozen-lockfile',
      'build:storefront: pnpm run build:packages',
      'build:storefront: pnpm --filter storefront run build',
    ]);
  });

  it('runs a step unless the answer is exactly true', () => {
    for (const { job, step } of conditional) expect(step, job).toContain(`if: ${CONDITION}\n`);
  });

  it('is asked in every job that uses it, and a crash of the script answers false', () => {
    for (const name of new Set(conditional.map(({ job }) => job))) {
      const job = jobs.find((candidate) => (candidate.name ?? candidate.id) === name)!;
      const lines = readJobSteps(job).flatMap((step) => step.runLines);
      expect(lines, name).toContain(
        'node backend/scripts/docs-only-change.ts || echo "docs_only=false" >> "$GITHUB_OUTPUT"',
      );
      expect(job.body.indexOf('id: scope'), name).toBeLessThan(job.body.indexOf(CONDITION));
      expect(job.body, name).toContain('fetch-depth: 2');
    }
  });
});

describe('the tests that a documentation change leaves out', () => {
  // A path into these directories, as a string of its own or the start of one. A
  // test's title that cites a specification has it in the middle of the string.
  const PATH = /(['"])(?:\.\.?\/)*(?:specs(?:\1|\/)|docs\/docs(?:\1|\/)|AGENTS\.md\1)|\$\{[^}]+\}\/(?:specs|docs\/docs)\//;

  it('name a page in these places only', () => {
    const files = execFileSync('git', ['ls-files', '-z', 'admin', 'packages', 'storefront'], {
      cwd: ROOT,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    })
      .split('\0')
      .filter((file) => /\.test\.(?:ts|tsx|mjs)$/.test(file) || /(?:^|\/)test\/.+\.(?:ts|tsx|mjs)$/.test(file))
      .filter((file) => existsSync(join(ROOT, file)));
    expect(files.length).toBeGreaterThan(1000);
    const readers = files.filter((file) =>
      readFileSync(join(ROOT, file), 'utf8')
        .split('\n')
        .some((line) => !/^\s*(?:\*|\/\/|\/\*)/.test(line) && PATH.test(line)),
    );
    // A new entry: if it reads a page, list that page in `READ_BY_FRONTEND_TESTS`.
    expect(readers).toEqual([
      // Names files of the instance it generates in a temporary directory.
      'packages/cli/test/new-instance.test.ts',
      // Reads the page that is listed.
      'packages/cli/test/new-instance/manifest-reconciliation.test.ts',
      // Reads `.csv` and `.json` fixtures, which never count as documentation.
      'packages/modules/url_redirects/src/backend/services/rule-import.test.ts',
      // The next three compare a text, and open nothing.
      'packages/platform/src/kernel/module-context.test.ts',
      'storefront/test/catalog/product-tabs.test.ts',
      'storefront/test/i18n/locale-href-lint.test.ts',
    ]);
  });

  it('and those pages exist', () => {
    for (const page of READ_BY_FRONTEND_TESTS) expect(existsSync(join(ROOT, page)), page).toBe(true);
  });
});
