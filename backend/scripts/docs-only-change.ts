/**
 * Says whether a pull request changes nothing but documentation, so that
 * `quality.yml` and `storefront-build.yml` can leave out steps no page can
 * affect: the type-check, lint, the frontend tests and the storefront build.
 * The jobs still run and still report under their required names.
 *
 *     node backend/scripts/docs-only-change.ts   # writes docs_only=true|false
 *
 * ## Why this cannot quietly skip a check that matters
 *
 * The answer is `true` only when every changed file matches
 * {@link DOCUMENTATION}. That is a list of what is known to be inert, not of
 * what needs testing, so a file nobody thought of runs everything. So does a
 * push, an empty list, a checkout that is not a pull request's merge commit, and
 * any error on the way.
 *
 * A page can still break the build: the static checks and the backend unit
 * tests read `docs/` and `specs/`. Those steps have no condition.
 *
 * ## Where the list of files comes from
 *
 * `actions/checkout` checks out the merge of the pull request into its base, so
 * with `fetch-depth: 2` the difference to the first parent is what the pull
 * request changes. Renames are read as a deletion and an addition: a source file
 * moved into `docs/` is a change to a source file.
 *
 * Only erasable TypeScript and no dependency: `node` runs it before the install.
 */
/* eslint-disable no-console -- CLI: stdout is the interface. */
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/**
 * Pages of the documentation site, their translations, feature specifications
 * and the agents' instructions. A module's own pages are not in it: they are part
 * of the module's package, and a frontend-side test reads one.
 */
export const DOCUMENTATION: readonly RegExp[] = [
  /^AGENTS\.md$/,
  /^docs\/docs\/.+\.mdx?$/,
  /^docs\/i18n\/.+\.(?:mdx?|json)$/,
  /^docs\/translation-cache\/.+\.json$/,
  /^specs\/.+\.md$/,
];

/**
 * Documentation that a test in `test:frontend` reads, so a change to it runs
 * everything. `docs-only-change.test.ts` refuses a new reader that is not here.
 */
export const READ_BY_FRONTEND_TESTS: readonly string[] = [
  'specs/110-instance-repository/contracts/instance-tree.md',
];

export function isDocsOnly(files: readonly string[]): boolean {
  return (
    files.length > 0 &&
    files.every(
      (file) => !READ_BY_FRONTEND_TESTS.includes(file) && DOCUMENTATION.some((pattern) => pattern.test(file)),
    )
  );
}

function git(...args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

/** The files the checked-out pull request changes; throws when it cannot tell. */
export function changedFiles(): string[] {
  const parents = git('rev-list', '--parents', '--max-count=1', 'HEAD').trim().split(' ').length - 1;
  if (parents !== 2) throw new Error(`HEAD has ${parents} parent(s), so it is not a pull request's merge commit`);
  return git('diff', '--name-only', '--no-renames', '-z', 'HEAD^1', 'HEAD').split('\0').filter((file) => file !== '');
}

function decide(): boolean {
  if (process.env['GITHUB_EVENT_NAME'] !== 'pull_request') {
    console.log('docs-only-change: not a pull request, everything runs');
    return false;
  }
  try {
    const files = changedFiles();
    const docsOnly = isDocsOnly(files);
    console.log(`docs-only-change: changed=${files.length} docs-only=${docsOnly}`);
    return docsOnly;
  } catch (error) {
    console.log(`::warning::docs-only-change: everything runs, the changed files are unknown: ${String(error)}`);
    return false;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const line = `docs_only=${decide()}\n`;
  const output = process.env['GITHUB_OUTPUT'];
  if (output) appendFileSync(output, line);
  console.log(line.trim());
}
