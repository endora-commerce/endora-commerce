import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { gateCommands, readWorkflowJobs, type WorkflowJob } from '../../helpers/actions-workflows.js';

/**
 * `.github/workflows/publish-docs.yml` publishes the documentation site from
 * the release tag, after an approval, onto a host where a reader never sees
 * half of a build (129 T046b; the GitLab `publish:docs` job it ports is held by
 * `docs-publication.test.ts`, whose contract is
 * `specs/133-docs-site-publication/contracts/publication-pipeline.md`).
 *
 * ## Why the tag and not `master`
 *
 * The live site is the latest release, so the version the navbar shows and the
 * pages under it describe the same tree. A push to `master` used to start a run
 * the owner then left waiting or cancelled for every merge but the release's;
 * the trigger now says what the approvals already did. The site lags `master`
 * between releases, deliberately.
 *
 * ## Why it is held as tightly as `demo.yml`
 *
 * The deploy job holds an SSH key that can write the documentation root on the
 * shared host, in a public repository that accepts pull requests from forks.
 * Every property below is one way that key reaches code nobody reviewed, or one
 * way a run goes green while serving something other than the gated build:
 *
 *   * a pull-request, pull-request-target or workflow-run trigger runs, or can
 *     be steered by, a fork's code;
 *   * a job that runs from a branch, or from a tag whose commit `master` does
 *     not contain, publishes something no release describes;
 *   * a job that reads a secret without naming the `docs` environment escapes
 *     its branch policy and required reviewer;
 *   * an action pinned by tag runs whatever the tag points at on the day;
 *   * the job that runs the repository's own build scripts is the job a
 *     malicious dependency runs in, so it must hold no secret at all;
 *   * a transfer straight into the served tree is a half-uploaded site for as
 *     long as the transfer takes.
 *
 * Read with the same fixed-shape reader as `demo-workflow.test.ts`, for the same
 * reason (Constitution IV): no YAML library, and a floor that fails over a file
 * the reader understood as empty.
 */

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const WORKFLOW_PATH = join(REPO_ROOT, '.github/workflows/publish-docs.yml');
const WORKFLOW = existsSync(WORKFLOW_PATH) ? readFileSync(WORKFLOW_PATH, 'utf8') : '';
const BUILD_CHECK_PATH = join(REPO_ROOT, '.github/workflows/build-docs.yml');
const BUILD_CHECK = existsSync(BUILD_CHECK_PATH) ? readFileSync(BUILD_CHECK_PATH, 'utf8') : '';
const RELEASE_WORKFLOW_PATH = join(REPO_ROOT, '.github/workflows/release.yml');
const RELEASE_WORKFLOW = existsSync(RELEASE_WORKFLOW_PATH) ? readFileSync(RELEASE_WORKFLOW_PATH, 'utf8') : '';
const HOST_SCRIPT = readFileSync(join(REPO_ROOT, 'deploy/publish-docs.sh'), 'utf8');

/** The file without its comment lines: the header names what it refuses. */
function withoutComments(source: string): string {
  return source
    .split('\n')
    .filter((line) => !line.trim().startsWith('#'))
    .join('\n');
}

const CONFIGURATION = withoutComments(WORKFLOW);
const JOBS = readWorkflowJobs(WORKFLOW);

/** One top-level block's lines (`on:`, `permissions:`, …), comments dropped. */
function topLevelBlock(source: string, key: string): readonly string[] {
  const lines = withoutComments(source).split('\n');
  const start = lines.findIndex((line) => line.startsWith(`${key}:`));
  if (start === -1) return [];
  const block = [lines[start]!];
  for (const line of lines.slice(start + 1)) {
    if (line !== '' && !/^\s/.test(line)) break;
    if (line.trim() !== '') block.push(line);
  }
  return block;
}

/** A job's steps, each as its own text, comment lines dropped. */
function stepsOf(job: WorkflowJob): readonly string[] {
  const steps: string[][] = [];
  let inSteps = false;
  for (const line of job.body.split('\n')) {
    if (/^ {4}steps:\s*$/.test(line)) {
      inSteps = true;
      continue;
    }
    if (!inSteps || line.trim() === '' || line.trim().startsWith('#')) continue;
    if (/^ {6}- /.test(line)) steps.push([line]);
    else if (/^ {8}/.test(line) && steps.length > 0) steps[steps.length - 1]!.push(line);
    else inSteps = false;
  }
  return steps.map((step) => step.join('\n'));
}

function configurationOf(job: WorkflowJob): string {
  return withoutComments(job.body);
}

function namesDocsEnvironment(job: WorkflowJob): boolean {
  const body = configurationOf(job);
  return (
    /^ {4}environment:\s*docs\s*$/m.test(body) ||
    /^ {4}environment:\s*\n {6}name:\s*docs\s*$/m.test(body)
  );
}

const BUILD = JOBS.find((job) => job.runLines.includes('pnpm --filter docs run build'));
const DEPLOY = JOBS.find((job) => job.runLines.some((line) => line.includes('publish-docs.sh')));

describe('the publication workflow exists and reads as a build and a deploy', () => {
  /** The floor (issue #244): every rule below is vacuous over an empty parse. */
  it('parses two jobs: one builds, the other ships', () => {
    expect(WORKFLOW, '.github/workflows/publish-docs.yml does not exist').not.toBe('');
    expect(BUILD_CHECK, '.github/workflows/build-docs.yml does not exist').not.toBe('');
    expect(RELEASE_WORKFLOW, '.github/workflows/release.yml does not exist').not.toBe('');
    expect(JOBS.map((job) => job.id)).toHaveLength(2);
    expect(BUILD, 'no job runs the docs build').toBeDefined();
    expect(DEPLOY, 'no job runs deploy/publish-docs.sh on the host').toBeDefined();
    expect(BUILD).not.toBe(DEPLOY);
  });
});

describe('when it runs', () => {
  /** `on.push.tags`, quotes dropped, in order. */
  function pushTags(source: string): readonly string[] {
    const on = topLevelBlock(source, 'on').join('\n');
    const push = /^ {2}push:\s*\n((?: {4}.*\n?)*)/m.exec(on)?.[1] ?? '';
    const tags = /^ {4}tags:\s*\n((?: {6}.*\n?)*)/m.exec(push)?.[1] ?? '';
    return tags
      .split('\n')
      .map((line) => /^ {6}- '?([^']+?)'?\s*$/.exec(line)?.[1])
      .filter((entry): entry is string => entry !== undefined);
  }

  it('is triggered by a release-tag push and by a dispatch, and by nothing else', () => {
    const block = topLevelBlock(WORKFLOW, 'on');
    const triggers = block.flatMap((line) => /^ {2}([a-z_]+):/.exec(line)?.[1] ?? []);
    expect(triggers).toEqual(['push', 'workflow_dispatch']);
    const push = /^ {2}push:\s*\n((?: {4}.*\n?)*)/m.exec(block.join('\n') + '\n')?.[1] ?? '';
    const filters = push.split('\n').flatMap((line) => /^ {4}([a-z_-]+):/.exec(line)?.[1] ?? []);
    expect(
      filters,
      'a branch or path filter publishes master between releases; the site is the latest release',
    ).toEqual(['tags']);
  });

  it('publishes on exactly the tag that cuts the GitHub release', () => {
    // The live site equals the latest release: the same tag pattern
    // `release.yml` keys the release page on, and no other.
    const release = pushTags(RELEASE_WORKFLOW);
    expect(release, 'release.yml names no tag pattern to compare').toEqual(['v[0-9]+.[0-9]+.[0-9]+']);
    expect(pushTags(WORKFLOW)).toEqual(release);
  });

  it('takes no dispatch input: a manual run publishes the tag it was started from', () => {
    // A `tag` input would put a second ref in the run — checked out by a step,
    // validated by a step — beside `github.ref`, which the job guard and the
    // environment's deployment rule both judge. One ref keeps them judging the
    // same thing.
    expect(CONFIGURATION).not.toMatch(/^\s+inputs:/m);
    expect(CONFIGURATION).toMatch(/^ {2}workflow_dispatch:\s*$/m);
  });

  it('runs every job only on a release tag, whatever ref a dispatch names', () => {
    for (const job of JOBS) {
      expect(configurationOf(job), `${job.id} can run from a branch`).toMatch(
        /^ {4}if:\s*github\.ref_type == 'tag' && startsWith\(github\.ref, 'refs\/tags\/v'\)\s*$/m,
      );
    }
  });

  it('refuses, before it builds, a tag that is not vX.Y.Z or whose commit is not on master', () => {
    const steps = stepsOf(BUILD!);
    const checkout = steps.findIndex((step) => step.includes('actions/checkout@'));
    expect(steps[checkout], 'the build job needs master in its clone to judge ancestry').toMatch(
      /^ {10}fetch-depth:\s*0\s*$/m,
    );
    const guard = steps.findIndex(
      (step) => step.includes('git merge-base --is-ancestor HEAD origin/master') && step.includes('exit 1'),
    );
    expect(guard, 'no step refuses a tag on an unmerged commit').toBeGreaterThan(checkout);
    expect(steps[guard]).toContain('=~ ^v[0-9]+\\.[0-9]+\\.[0-9]+$ ]]');
    expect(steps[guard]).toContain('"$GITHUB_REF_NAME"');
    const install = steps.findIndex((step) => step.includes('pnpm install'));
    expect(guard, 'the refusal must come before any dependency runs').toBeLessThan(install);
  });

  it('says in its header what the owner sets on the `docs` environment', () => {
    // The guard above is in the file the tag carries, so a tag pushed on an
    // unmerged branch carries its own copy of it; the deployment rule and the
    // required reviewer are the part no workflow file can rewrite.
    expect(WORKFLOW).toMatch(/^# .*deployment tag rule `v\*`/m);
    expect(WORKFLOW).not.toMatch(/^# .*deployment branch `master`/m);
  });

  it('never cancels a publication in flight', () => {
    const concurrency = topLevelBlock(WORKFLOW, 'concurrency').join('\n');
    expect(concurrency).toMatch(/^ {2}group:\s*\S+/m);
    expect(concurrency).toMatch(/^ {2}cancel-in-progress:\s*false\s*$/m);
    expect(CONFIGURATION).not.toMatch(/cancel-in-progress:\s*true/);
  });
});

describe('the build job', () => {
  it('runs exactly what the PR-time build check runs', () => {
    const check = gateCommands(readWorkflowJobs(BUILD_CHECK).flatMap((job) => job.runLines).join('\n'));
    expect(check.length, 'build-docs.yml runs nothing').toBeGreaterThan(0);
    expect(check).toContain('pnpm --filter backend run verify:docs-build');
    expect(
      gateCommands(BUILD!.runLines.join('\n')),
      'the published build must pass the same gate the pull request was judged by',
    ).toEqual([...check]);
  });

  it('hands the verified tree to the deploy job instead of letting it rebuild', () => {
    const upload = stepsOf(BUILD!).find((step) => step.includes('actions/upload-artifact@'));
    expect(upload, 'the build job uploads no artefact').toBeDefined();
    expect(upload).toMatch(/^ {10}path:\s*docs\/build\/?\s*$/m);
    expect(upload).toMatch(/^ {10}if-no-files-found:\s*error\s*$/m);
    const download = stepsOf(DEPLOY!).find((step) => step.includes('actions/download-artifact@'));
    expect(download, 'the deploy job downloads no artefact').toBeDefined();
    expect(DEPLOY!.runLines.join('\n')).not.toMatch(/\bpnpm\b/);
    expect(configurationOf(DEPLOY!)).toMatch(new RegExp(`^ {4}needs:\\s*(?:\\[\\s*)?${BUILD!.id}(?:\\s*\\])?\\s*$`, 'm'));
  });

  it('reads no secret and stays out of the environment', () => {
    expect(configurationOf(BUILD!)).not.toContain('secrets.');
    expect(namesDocsEnvironment(BUILD!)).toBe(false);
  });
});

describe('the deploy credential reaches only the approved deploy job', () => {
  it('grants nothing at the top, and each job only reads the repository', () => {
    expect(CONFIGURATION).toMatch(/^permissions:\s*\{\}\s*$/m);
    for (const job of JOBS) {
      expect(configurationOf(job), `${job.id} has no permissions block of its own`).toMatch(
        /^ {4}permissions:\s*\n {6}contents:\s*read\s*$/m,
      );
    }
    expect(CONFIGURATION, 'a documentation publication writes nothing on GitHub').not.toMatch(
      /:\s*write\b/,
    );
  });

  it('puts the deploy job in the `docs` environment, and every secret reader with it', () => {
    expect(namesDocsEnvironment(DEPLOY!), 'the deploy job names no `docs` environment').toBe(true);
    expect(CONFIGURATION, 'the `demo` environment is another deployment\'s approval').not.toMatch(
      /environment:[\s\S]{0,40}\bdemo\b/,
    );
    const readers = JOBS.filter((job) => configurationOf(job).includes('secrets.'));
    expect(readers.map((job) => job.id)).toEqual([DEPLOY!.id]);
    expect(CONFIGURATION.split(/^jobs:\s*$/m)[0]!).not.toContain('secrets.');
  });

  it('reads every coordinate and the key from an environment secret', () => {
    for (const name of ['SSH_PRIVATE_KEY', 'SSH_KNOWN_HOSTS', 'DEPLOY_HOST', 'DEPLOY_USER', 'DOCS_DEPLOY_PATH']) {
      expect(configurationOf(DEPLOY!)).toMatch(
        new RegExp(`^\\s+${name}:\\s*\\$\\{\\{ secrets\\.${name} \\}\\}\\s*$`, 'm'),
      );
    }
  });

  it('pins every action to a full commit SHA, with its version beside it', () => {
    const uses = JOBS.flatMap((job) => job.uses);
    expect(uses.length, 'the reader found no `uses:`').toBeGreaterThan(0);
    expect(uses.filter((action) => !/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/.test(action))).toEqual([]);
    // The version is a trailing comment, the form Dependabot moves together
    // with the SHA; `check:action-pins` holds every workflow to it.
    const lines = WORKFLOW.split('\n').filter((line) => /^\s*(?:- )?uses:\s*[\w.-]+\//.test(line));
    expect(lines.length).toBe(uses.length);
    for (const line of lines) {
      expect(line, `no version comment beside ${line.trim()}`).toMatch(/@[0-9a-f]{40} # v\d+(?:\.\d+)*$/);
    }
  });

  it('interpolates no secret, input or event field into a shell line', () => {
    for (const job of JOBS) {
      for (const line of job.runLines) {
        expect(line, `${job.id}: ${line}`).not.toMatch(/\$\{\{\s*(inputs|secrets|vars|github\.event)\./);
      }
    }
  });

  it('trusts only the host key it was given', () => {
    expect(CONFIGURATION).not.toMatch(/StrictHostKeyChecking[= ]+no/i);
    expect(DEPLOY!.runLines.join('\n')).toMatch(/StrictHostKeyChecking[= ]+yes/);
  });

  it('forgets the key whatever happened, as its last step', () => {
    const steps = stepsOf(DEPLOY!);
    const last = steps[steps.length - 1]!;
    expect(last).toMatch(/^ {8}if:\s*always\(\)\s*$/m);
    expect(last).toMatch(/run:\s*rm -rf ~\/\.ssh\s*$/m);
  });
});

describe('a reader never sees half of a build (FR-024)', () => {
  const script = (): string => DEPLOY!.runLines.join('\n');

  it('refuses to start when a coordinate is missing', () => {
    // `mkdir -p "$DOCS_DEPLOY_PATH/releases"` with an empty path is `/releases`.
    const steps = stepsOf(DEPLOY!);
    const guard = steps.findIndex((step) => step.includes('exit 1') && step.includes('DOCS_DEPLOY_PATH'));
    const firstSsh = steps.findIndex((step) => /\b(ssh|scp|rsync) /.test(step) && !step.includes('cat >'));
    expect(guard, 'no step refuses an empty coordinate').toBeGreaterThan(-1);
    expect(guard).toBeLessThan(firstSsh);
  });

  it('uploads into a fresh release directory beside the live one, never into it', () => {
    const rsync = DEPLOY!.runLines.filter((line) => line.startsWith('rsync '));
    expect(rsync).toHaveLength(1);
    expect(rsync[0]).toContain('--delete');
    // Relative to the destination, `releases/<sha>/`, so two levels up.
    expect(rsync[0]).toContain('--link-dest=../../current');
    expect(rsync[0]).toMatch(/docs\/build\/ "[^"]*\$DOCS_DEPLOY_PATH\/releases\/\$RELEASE\/"$/);
    expect(script()).not.toMatch(/\$DOCS_DEPLOY_PATH\/current\b/);
  });

  it('swaps by one rename on the host, after the upload, and keeps earlier releases', () => {
    const lines = DEPLOY!.runLines;
    const upload = lines.findIndex((line) => line.startsWith('rsync '));
    const flip = lines.findIndex((line) => line.includes('publish-docs.sh') && line.startsWith('ssh '));
    expect(flip, 'the host script is never run').toBeGreaterThan(upload);
    for (const input of ['DOCS_DEPLOY_PATH', 'CI_COMMIT_SHA', 'CI_COMMIT_TIMESTAMP']) {
      expect(lines[flip], `the host script needs ${input}`).toContain(`${input}=`);
    }
    // The host script is shipped from this tree, so the swap is the one the
    // tree holds: a symlink renamed over `current`, one `rename(2)`.
    expect(script()).toContain('scp deploy/publish-docs.sh ');
    expect(HOST_SCRIPT).toContain('mv -Tf current.tmp current');
    expect(HOST_SCRIPT).toMatch(/^RELEASES_KEPT=([2-9]|\d{2,})$/m);
  });
});

describe('the file names no host, path or key — it is public', () => {
  it('contains no hostname, IP address or private key, comments included', () => {
    const names = [...WORKFLOW.matchAll(/\b(?:[a-z0-9-]+\.)+(?:software|com|pl|net|org|dev|app|io|eu)\b/gi)]
      .map((match) => match[0]);
    expect(names).toEqual([]);
    expect(WORKFLOW).not.toMatch(/\b\d{1,3}(?:\.\d{1,3}){3}\b/);
    expect(WORKFLOW).not.toMatch(/-----BEGIN [A-Z ]*PRIVATE KEY-----/);
  });

  it('names no absolute host path', () => {
    expect(CONFIGURATION).not.toMatch(/(?:^|[\s'"=:])\/(?:var|srv|opt|home|etc|usr|root)\//m);
  });
});
