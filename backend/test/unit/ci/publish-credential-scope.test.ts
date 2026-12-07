import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { checkActionPins, collectWorkflowFiles } from '../../../scripts/check-action-pins.js';
import {
  readJobEnv,
  readJobSteps,
  readWorkflowEnv,
  readWorkflowJobs,
  readWorkflowPermissions,
  type WorkflowJob,
  type WorkflowStep,
} from '../../helpers/actions-workflows.js';

/**
 * The publish credential reaches the publish step and nothing else, the
 * workflows request only the permissions they use, and every action is pinned
 * to a commit.
 *
 * A dependency's install script runs with whatever environment the install
 * step has. So the question asked here is per **step**, over the environment a
 * step actually sees — the workflow's `env:`, its job's and its own — and not
 * per file: a token declared on the job reaches the install step as surely as
 * one declared on the install step itself.
 *
 * And per **job**: a step that installs with scripts can leave behind code a
 * later step of the same job runs (a binary on `PATH`, a file in the
 * checkout), so a job in which any step sees the credential installs with
 * `--ignore-scripts` and builds nothing. What it publishes is built by a job
 * that never sees the credential.
 */

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const WORKFLOW_DIR = join(REPO_ROOT, '.github', 'workflows');

const WORKFLOWS = readdirSync(WORKFLOW_DIR)
  .filter((entry) => entry.endsWith('.yml') || entry.endsWith('.yaml'))
  .sort()
  .map((file) => {
    const source = readFileSync(join(WORKFLOW_DIR, file), 'utf8');
    return { file, source, jobs: readWorkflowJobs(source) };
  });

/**
 * An npm publish credential, by how a workflow can hand one over: a secret
 * whose name says npm, or one of the two variables npm and `setup-node` read
 * a token from.
 */
const CREDENTIAL_VALUE = /\bsecrets\.[A-Z0-9_]*NPM[A-Z0-9_]*\b/;
const CREDENTIAL_NAME = /^(NODE_AUTH_TOKEN|NPM_TOKEN|NPM_CONFIG__AUTH|NPM_CONFIG_\/\/.*_AUTHTOKEN)$/i;

function credentialsIn(env: Readonly<Record<string, string>>): string[] {
  return Object.entries(env)
    .filter(([name, value]) => CREDENTIAL_VALUE.test(value) || CREDENTIAL_NAME.test(name))
    .map(([name]) => name);
}

/** The npm/pnpm/yarn command that fetches dependencies, in any of its spellings. */
const INSTALL = /\b(?:pnpm|npm|yarn)\s+(?:(?:-\S+\s+)*)(?:install|i|ci|add)\b/;
/** The workspace build every published tarball is packed from. */
const BUILD = /\bpnpm\s+(?:run\s+)?build(?::packages)?\b/;

interface StepInJob {
  readonly workflow: string;
  readonly job: WorkflowJob;
  readonly step: WorkflowStep;
  readonly index: number;
  /** The credentials this step can read — its own, its job's and its workflow's. */
  readonly credentials: readonly string[];
}

const STEPS: readonly StepInJob[] = WORKFLOWS.flatMap(({ file, source, jobs }) => {
  const inherited = credentialsIn(readWorkflowEnv(source));
  return jobs.flatMap((job) => {
    const fromJob = credentialsIn(readJobEnv(job));
    return readJobSteps(job).map((step, index) => ({
      workflow: file,
      job,
      step,
      index,
      credentials: [...inherited, ...fromJob, ...credentialsIn(step.env)],
    }));
  });
});

const where = (entry: StepInJob): string =>
  `${entry.workflow} › ${entry.job.name ?? entry.job.id} › step ${entry.index + 1}` +
  (entry.step.name === null ? '' : ` (${entry.step.name})`);

describe('the publish credential reaches the publish step and nothing else', () => {
  it('reads the steps of every workflow, and finds the one that publishes', () => {
    // Every assertion below is "no step does X", which is also what a reader
    // that stopped finding steps would say.
    expect(STEPS.length, 'the step reader found no step').toBeGreaterThan(50);
    expect(
      STEPS.filter((entry) => entry.credentials.length > 0).map(where),
      'no step can read the publish credential, so the publish cannot authenticate — or the ' +
        'reader stopped seeing it',
    ).not.toEqual([]);
  });

  it('is declared on no workflow as a whole', () => {
    const declared = WORKFLOWS.filter(({ source }) => credentialsIn(readWorkflowEnv(source)).length > 0).map(
      ({ file }) => file,
    );
    expect(declared, 'a workflow-level `env:` reaches every step of every job').toEqual([]);
  });

  it('is declared on no job as a whole', () => {
    const declared = WORKFLOWS.flatMap(({ file, jobs }) =>
      jobs.filter((job) => credentialsIn(readJobEnv(job)).length > 0).map((job) => `${file} › ${job.id}`),
    );
    expect(declared, 'a job-level `env:` reaches the install and the build steps too').toEqual([]);
  });

  it('is not readable by any step that installs dependencies or builds the packages', () => {
    const offenders = STEPS.filter(
      (entry) =>
        entry.credentials.length > 0 &&
        entry.step.runLines.some((line) => INSTALL.test(line) || BUILD.test(line)),
    ).map(where);
    expect(
      offenders,
      'an install runs every dependency install script with the environment the step has',
    ).toEqual([]);
  });

  it('is readable only in jobs that install without scripts and build nothing', () => {
    const holding = new Set(STEPS.filter((entry) => entry.credentials.length > 0).map((entry) => entry.job));
    const offenders = STEPS.filter((entry) => holding.has(entry.job)).flatMap((entry) =>
      entry.step.runLines
        .filter(
          (line) => (INSTALL.test(line) && !line.includes('--ignore-scripts')) || BUILD.test(line),
        )
        .map((line) => `${where(entry)}: ${line}`),
    );
    expect(
      offenders,
      'a step that runs install scripts or the build can leave code behind that a later step ' +
        'of the same job runs with the credential; build in a job that never sees it',
    ).toEqual([]);
  });
});

describe('the workflows request only the permissions they use', () => {
  it('declares top-level permissions in every workflow', () => {
    const missing = WORKFLOWS.filter(({ source }) => readWorkflowPermissions(source) === null).map(
      ({ file }) => file,
    );
    expect(
      missing,
      'a workflow with no top-level `permissions:` gives a job without its own block the ' +
        'repository default, which is a setting outside this tree',
    ).toEqual([]);
  });

  it.each(['publish.yml', 'release.yml'])('grants nothing at the top of %s', (file) => {
    const workflow = WORKFLOWS.find((candidate) => candidate.file === file);
    expect(workflow, `${file} is missing`).toBeDefined();
    expect(readWorkflowPermissions(workflow!.source)).toBe('{}');
    for (const job of workflow!.jobs) {
      expect(job.body, `${file} › ${job.id} declares no permissions of its own`).toMatch(
        /^ {4}permissions:\s*$/m,
      );
    }
  });
});

describe('every action is pinned to a commit', () => {
  it('holds for every workflow and composite action in the repository', () => {
    const files = collectWorkflowFiles(REPO_ROOT);
    const result = checkActionPins(
      files.map((path) => ({ path, source: readFileSync(join(REPO_ROOT, path), 'utf8') })),
    );
    expect(result.files).toBe(files.length);
    expect(result.sites, 'the check read no `uses:`').toBeGreaterThan(0);
    expect(
      result.findings.map((finding) => `${finding.file}:${finding.line} [${finding.kind}] ${finding.reference}`),
    ).toEqual([]);
  });
});
