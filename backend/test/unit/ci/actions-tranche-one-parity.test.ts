import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  gateCommands,
  pullRequestPaths,
  pushPaths,
  readWorkflowJobs,
} from '../../helpers/actions-workflows.js';
import { readJobs } from '../../helpers/ci-jobs.js';

/**
 * Tranche 1 of the gate window runs on Actions exactly as it runs on GitLab.
 *
 * `specs/129-github-canonical-migration/contracts/gate-window.md` §4.2 names
 * three jobs — `pack-gate`, `boot-gate`, `build:docs` — and T042b ports them.
 * `pack-gate` is the one with a hard trigger: it must run before the first
 * npmjs publish (T052), because it is what stands between a tarball that packs
 * the wrong files and a version nobody can take back.
 *
 * `actions-floor-parity.test.ts` holds the day-one floor; this file holds the
 * tranche, with the same comparison and the same refusal to enumerate a
 * command. Two things are compared per job, because each is a way the port can
 * go green over something it no longer does:
 *
 *   * **what it runs** — `gateCommands` over both hosts, in order;
 *   * **when it runs** — on a pull request when one of GitLab's listed paths
 *     changed. On `master` GitLab ran every push; only `pack-gate` still does,
 *     and `which pushes to master run a tranche job` holds the rest. A path dropped from the `pull_request`
 *     filter is a pull request that changes the gate's subject and is not
 *     judged by it, which is invisible from a green run.
 *
 * The one deliberate difference in the path list: GitLab's names
 * `.gitlab-ci.yml`, because that is where the job is defined; on Actions the
 * job is defined in its own workflow file, so that file takes the entry's
 * place. `.gitlab-ci.yml` is not carried across — an edit to it changes nothing
 * a workflow runs.
 *
 * **`build:docs` reads a file the D-247 cut line first withheld.** Its second
 * command, `verify:docs-build`, reads
 * `specs/133-docs-site-publication/url-inventory.txt`, which exits 2
 * (`inventory-absent`) on a tree without it. The inventory is published under
 * D-247's option A, alone of its directory, in the change that added the row
 * below (129 T042b, N1b). Its publication twin, `publish-docs.yml` (T046b), is
 * not a port of a GitLab job's triggers — it publishes on a release-tag push —
 * and is held by `docs-publish-workflow.test.ts`.
 */

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const CI_SOURCE = readFileSync(join(REPO_ROOT, '.gitlab-ci.yml'), 'utf8');
const GITLAB_JOBS = readJobs(CI_SOURCE);

/** The tranche, as GitLab names each job and the workflow file that ports it. */
const TRANCHE = [
  { name: 'pack-gate', workflow: '.github/workflows/pack-gate.yml' },
  { name: 'boot-gate', workflow: '.github/workflows/boot-gate.yml' },
  { name: 'build:docs', workflow: '.github/workflows/build-docs.yml' },
  // Not one of gate-window §4.2's three, and held here for the same reason: a
  // GitLab job with `stage: test` that nothing on Actions ran. Ported once its
  // recorded drifts (A5, A9) had been measured and closed, so the first run on
  // Actions starts from a record a clean tree reproduces.
  { name: 'acceptance:instance', workflow: '.github/workflows/acceptance-instance.yml' },
  // The same, one criterion over: "a package can ship schema" (feature 080, D-110),
  // ported once a run on `master` answered exactly its record (11 of 11).
  {
    name: 'acceptance:package-schema',
    workflow: '.github/workflows/acceptance-package-schema.yml',
  },
  // The third: `endora new storefront` (roadmap 071 F7), ported once its one
  // drift (A8, a snapshot of React internals) had been measured and closed.
  {
    name: 'acceptance:storefront-scaffold',
    workflow: '.github/workflows/acceptance-storefront-scaffold.yml',
  },
] as const;

function workflowSource(path: string): string {
  const absolute = join(REPO_ROOT, path);
  return existsSync(absolute) ? readFileSync(absolute, 'utf8') : '';
}

/** The text of one top-level block of `.gitlab-ci.yml`, hidden templates included. */
function gitlabBlock(key: string): string {
  const lines = CI_SOURCE.split('\n');
  const start = lines.findIndex((line) => line === `${key}:`);
  if (start === -1) return '';
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line !== '' && !/^\s/.test(line) && !line.startsWith('#')) break;
    body.push(line);
  }
  return body.join('\n');
}

/**
 * The job's `rules:`, following one `!reference [<template>, rules]` — the
 * shape `build:docs` uses to share `.docs-rules` with `publish:docs`.
 */
function gitlabRules(name: string): string {
  const block = gitlabBlock(name);
  const reference = /^ {2}rules:\s*!reference\s*\[\s*([.\w:-]+)\s*,\s*rules\s*\]\s*$/m.exec(block);
  // A leading newline so a template whose first key is `rules:` is found too.
  const source = `\n${reference === null ? block : gitlabBlock(reference[1]!)}`;
  const start = source.indexOf('\n  rules:');
  return start === -1 ? '' : source.slice(start);
}

/** The merge-request `changes:` list, comments dropped, in order. */
function gitlabChanges(name: string): readonly string[] {
  const rules = gitlabRules(name);
  const start = rules.indexOf('changes:');
  if (start === -1) return [];
  return rules
    .slice(start)
    .split('\n')
    .slice(1)
    .filter((line) => !line.trim().startsWith('#') && line.trim() !== '')
    .map((line) => /^\s{8}- (.+)$/.exec(line)?.[1]?.trim())
    .filter((entry): entry is string => entry !== undefined)
    // YAML quoting, as `pullRequestPaths` drops it on the other host: a glob
    // that opens with `*` has to be quoted (`'**/package.json'`) on both.
    .map((entry) => /^'(.*)'$/.exec(entry)?.[1] ?? entry);
}

/** The `on:` block of a workflow, up to the next column-0 key. */
function triggers(source: string): string {
  return /^on:\s*\n((?:[ \t]+.*\n|\s*\n)*)/m.exec(source)?.[1] ?? '';
}

describe('tranche 1 exists on both hosts', () => {
  for (const { name, workflow } of TRANCHE) {
    it(`\`${name}\` is one job in \`${workflow}\`, named as GitLab names it`, () => {
      expect(
        GITLAB_JOBS.map((job) => job.name),
        `\`${name}\` is gone from \`.gitlab-ci.yml\`. Removing it is T045 work and comes with ` +
          '`ci-jobs.ts` gaining a second source (window §4.6), not with deleting a row here.',
      ).toContain(name);
      const source = workflowSource(workflow);
      expect(source, `${workflow} does not exist`).not.toBe('');
      expect(readWorkflowJobs(source).map((job) => job.name)).toEqual([name]);
    });
  }
});

describe('every tranche job runs exactly what its GitLab twin runs', () => {
  for (const { name, workflow } of TRANCHE) {
    it(`holds for \`${name}\``, () => {
      const gitlabJob = GITLAB_JOBS.find((job) => job.name === name);
      const gitlab = gitlabJob === undefined
        ? []
        : gateCommands(`${gitlabJob.beforeScript}\n${gitlabJob.script}`);
      const actions = gateCommands(
        readWorkflowJobs(workflowSource(workflow)).flatMap((job) => job.runLines).join('\n'),
      );
      expect(gitlab.length, `\`${name}\` runs nothing on GitLab, so this compared nothing`).
        toBeGreaterThan(0);
      expect(
        actions,
        `\`${name}\` differs between \`.gitlab-ci.yml\` and \`${workflow}\`. A command on one ` +
          'host only is a gate that runs nowhere once GitLab stops creating pipelines ' +
          '(gate-window §2). Change both, or neither.',
      ).toEqual([...gitlab]);
    });
  }
});

describe('every tranche job runs when its GitLab twin runs', () => {
  for (const { name, workflow } of TRANCHE) {
    it(`\`${name}\` runs on a push to master`, () => {
      expect(gitlabRules(name)).toMatch(/- if: '\$CI_COMMIT_BRANCH == \$CI_DEFAULT_BRANCH'\s*\n/);
      const push = /^ {2}push:\s*\n((?: {4}.*\n|\s*\n)*)/m.exec(triggers(workflowSource(workflow)))?.[1];
      expect(push, `${workflow} has no push trigger`).toBeDefined();
      expect(push).toMatch(/^ {4}branches: \[master\]\s*$/m);
    });

    it(`\`${name}\` runs on a pull request touching exactly GitLab's \`changes:\` list`, () => {
      const gitlab = gitlabChanges(name);
      expect(gitlab.length, `\`${name}\` has no merge-request \`changes:\` list to compare`).
        toBeGreaterThan(0);
      const expected = gitlab.map((entry) => (entry === '.gitlab-ci.yml' ? workflow : entry));
      expect(
        pullRequestPaths(workflowSource(workflow)),
        `\`${workflow}\`'s pull_request paths differ from \`${name}\`'s \`changes:\`. A path on ` +
          'one host only is a pull request that changes what the gate judges and is not judged.',
      ).toEqual(expected);
    });
  }
});

/**
 * GitLab ran every one of these on every push to the default branch. On Actions
 * the organisation shares 20 concurrent jobs, and most of those runs judged a
 * merge that had not touched the job's subject (#2849). So a push runs the job
 * when it touches the paths a pull request is judged by, and a nightly run
 * catches a dependency the list does not name.
 */
describe('which pushes to master run a tranche job', () => {
  const UNFILTERED = 'pack-gate';

  it(`\`${UNFILTERED}\` runs on every one`, () => {
    // The deliberate exception. Its run on `master` is the one T052 relies on:
    // it stands between a tarball that packs the wrong files and a version on
    // npmjs that nobody can take back.
    const { workflow } = TRANCHE.find(({ name }) => name === UNFILTERED)!;
    const on = triggers(workflowSource(workflow));
    expect(on).toMatch(/^ {2}push:\s*\n {4}branches: \[master\]\s*$/m);
    expect(pushPaths(workflowSource(workflow))).toEqual([]);
    expect(on).not.toMatch(/paths-ignore/);
  });

  const filtered = TRANCHE.filter(({ name }) => name !== UNFILTERED);

  for (const { name, workflow } of filtered) {
    const on = triggers(workflowSource(workflow));

    it(`\`${name}\` runs on a push that touches what a pull request is judged by`, () => {
      const paths = pushPaths(workflowSource(workflow));
      expect(paths, 'the two filters differ').toEqual(pullRequestPaths(workflowSource(workflow)));
      expect(paths, 'a change to the workflow does not run it').toContain(workflow);
      expect(on).not.toMatch(/paths-ignore/);
    });

    it(`\`${name}\` also runs every night and by hand`, () => {
      expect(on).toMatch(/^ {2}schedule:\s*\n(?: {4}#.*\n)* {4}- cron: '\d+ \d+ \* \* \*'\s*$/m);
      expect(on).toMatch(/^ {2}workflow_dispatch:\s*$/m);
    });
  }

  it('no two nightly runs start together, the backend suite included', () => {
    const starts = [...filtered.map(({ workflow }) => workflow), '.github/workflows/backend-suite.yml'].map(
      (workflow) => {
        const [, minute, hour] = /cron: '(\d+) (\d+) \* \* \*'/.exec(triggers(workflowSource(workflow)))!;
        // Minutes after noon, so that a night is one stretch.
        return ((Number(hour) + 12) % 24) * 60 + Number(minute);
      },
    );
    const ordered = [...starts].sort((a, b) => a - b);
    for (let i = 1; i < ordered.length; i += 1) {
      expect(ordered[i]! - ordered[i - 1]!, ordered.join(' ')).toBeGreaterThanOrEqual(30);
    }
  });
});

describe('the tranche workflows hold the canonical host\'s supply-chain rules', () => {
  for (const { name, workflow } of TRANCHE) {
    const source = workflowSource(workflow);
    const jobs = readWorkflowJobs(source);

    it(`\`${name}\` pins every action to a full commit SHA`, () => {
      const uses = jobs.flatMap((job) => job.uses);
      expect(uses.length, `${workflow} names no action, so this read nothing`).toBeGreaterThan(0);
      expect(
        uses.filter((action) => !/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/.test(action)),
        'a tag is whatever its owner points it at on the day of the run',
      ).toEqual([]);
    });

    it(`\`${name}\` reads only, and reads no secret`, () => {
      const configuration = source
        .split('\n')
        .filter((line) => !line.trim().startsWith('#'))
        .join('\n');
      expect(configuration).toMatch(/^permissions:\s*\n {2}contents: read\s*$/m);
      expect(configuration, 'no tranche gate writes anything').not.toMatch(/:\s*write\b/);
      expect(configuration, 'no tranche gate needs a credential').
        not.toMatch(/\$\{\{\s*secrets\./);
      for (const job of jobs) expect(job.body).toMatch(/persist-credentials:\s*false/);
    });
  }
});
