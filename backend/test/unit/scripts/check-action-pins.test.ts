import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import {
  checkActionPins,
  collectWorkflowFiles,
  readActionReferences,
  type ActionPinFindingKind,
} from '../../../scripts/check-action-pins.js';

/**
 * Companion test for `check-action-pins`: every action a workflow or a
 * composite action names outside this repository is pinned to a full commit
 * SHA, and the pin says which release it is.
 *
 * A tag or a branch is whatever the action's repository points it at on the
 * day of the run, so a workflow naming one runs code nobody in this repository
 * reviewed. A commit cannot move. The version comment is what keeps a pin
 * readable and what lets Dependabot move the SHA and the comment together.
 */

const BACKEND_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SHA = '3d3c42e5aac5ba805825da76410c181273ba90b1';

function kindsOf(source: string, path = '.github/workflows/ci.yml'): ActionPinFindingKind[] {
  return checkActionPins([{ path, source }]).findings.map((finding) => finding.kind);
}

function workflow(steps: string): string {
  return [
    'name: ci',
    'on: push',
    'permissions: {}',
    'jobs:',
    '  build:',
    '    runs-on: ubuntu-24.04',
    '    permissions:',
    '      contents: read',
    '    steps:',
    steps,
    '',
  ].join('\n');
}

describe('check-action-pins — what it refuses', () => {
  it('refuses an action named by a tag', () => {
    expect(kindsOf(workflow('      - uses: actions/checkout@v7'))).toEqual(['unpinned-action']);
  });

  it('refuses an action named by a branch', () => {
    expect(kindsOf(workflow('      - uses: actions/checkout@main'))).toEqual(['unpinned-action']);
  });

  it('refuses an abbreviated commit', () => {
    expect(kindsOf(workflow('      - uses: actions/checkout@3d3c42e # v7.0.1'))).toEqual([
      'unpinned-action',
    ]);
  });

  it('refuses an action named with no ref at all', () => {
    expect(kindsOf(workflow('      - uses: actions/checkout'))).toEqual(['unpinned-action']);
  });

  it('refuses a quoted tag, which is the same reference', () => {
    expect(kindsOf(workflow("      - uses: 'actions/checkout@v7'"))).toEqual(['unpinned-action']);
    expect(kindsOf(workflow('      - uses: "actions/checkout@v7"'))).toEqual(['unpinned-action']);
  });

  it('refuses an action in a subdirectory of its repository named by a tag', () => {
    expect(kindsOf(workflow('      - uses: github/codeql-action/init@v3'))).toEqual([
      'unpinned-action',
    ]);
  });

  it('refuses a reusable workflow named by a tag at job level', () => {
    const source = [
      'on: push',
      'permissions: {}',
      'jobs:',
      '  call:',
      '    uses: octo-org/shared/.github/workflows/build.yml@v1',
      '',
    ].join('\n');
    expect(kindsOf(source)).toEqual(['unpinned-action']);
  });

  it('refuses a commit pin that does not say which release it is', () => {
    expect(kindsOf(workflow(`      - uses: actions/checkout@${SHA}`))).toEqual(['unversioned-pin']);
    expect(kindsOf(workflow(`      - uses: actions/checkout@${SHA} # pinned`))).toEqual([
      'unversioned-pin',
    ]);
  });

  it('refuses a container image named by a tag', () => {
    expect(kindsOf(workflow('      - uses: docker://alpine:3.20'))).toEqual(['unpinned-image']);
  });

  it('reads the steps of a composite action', () => {
    const source = [
      'name: setup',
      'runs:',
      '  using: composite',
      '  steps:',
      '    - uses: actions/setup-node@v7',
      '    - run: echo ok',
      '      shell: bash',
      '',
    ].join('\n');
    expect(kindsOf(source, '.github/actions/setup/action.yml')).toEqual(['unpinned-action']);
  });

  it('names the file and the line of each finding', () => {
    const findings = checkActionPins([
      { path: '.github/workflows/ci.yml', source: workflow('      - uses: actions/checkout@v7') },
    ]).findings;
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      file: '.github/workflows/ci.yml',
      line: 10,
      reference: 'actions/checkout@v7',
    });
  });
});

describe('check-action-pins — what it accepts', () => {
  it('accepts an action pinned to a commit with its version beside it', () => {
    expect(kindsOf(workflow(`      - uses: actions/checkout@${SHA} # v7.0.1`))).toEqual([]);
  });

  it('accepts a local action, which is reviewed with the workflow that names it', () => {
    expect(kindsOf(workflow('      - uses: ./.github/actions/setup'))).toEqual([]);
  });

  it('accepts a local reusable workflow', () => {
    const source = ['on: push', 'jobs:', '  call:', '    uses: ./.github/workflows/build.yml', ''].join(
      '\n',
    );
    expect(kindsOf(source)).toEqual([]);
  });

  it('accepts a container image named by its digest', () => {
    const digest = 'a'.repeat(64);
    expect(kindsOf(workflow(`      - uses: docker://alpine@sha256:${digest}`))).toEqual([]);
  });

  it('does not read `uses:` written inside a run script', () => {
    const steps = [
      '      - run: |',
      '          echo "uses: actions/checkout@v7"',
      '          grep -n "uses:" .github/workflows/*.yml',
      `      - uses: actions/checkout@${SHA} # v7.0.1`,
    ].join('\n');
    const references = readActionReferences(workflow(steps), '.github/workflows/ci.yml');
    expect(references.map((reference) => reference.value)).toEqual([`actions/checkout@${SHA}`]);
    expect(kindsOf(workflow(steps))).toEqual([]);
  });

  it('does not read `uses:` written in a comment', () => {
    const steps = [`      # uses: actions/checkout@v7`, `      - uses: actions/checkout@${SHA} # v7.0.1`].join(
      '\n',
    );
    expect(kindsOf(workflow(steps))).toEqual([]);
  });

  it('counts every reference it read, local ones included', () => {
    const steps = [
      `      - uses: actions/checkout@${SHA} # v7.0.1`,
      '      - uses: ./.github/actions/setup',
    ].join('\n');
    expect(checkActionPins([{ path: '.github/workflows/ci.yml', source: workflow(steps) }])).toMatchObject({
      files: 1,
      sites: 2,
      findings: [],
    });
  });
});

describe('check-action-pins — its population', () => {
  let root: string | undefined;

  afterEach(() => {
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  function tree(files: Record<string, string>): string {
    root = mkdtempSync(join(tmpdir(), 'action-pins-'));
    for (const [path, content] of Object.entries(files)) {
      const full = join(root, path);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
    return root;
  }

  function run(dir: string): { status: number | null; output: string } {
    const result = spawnSync('pnpm', ['exec', 'tsx', 'scripts/check-action-pins.ts', '--root', dir], {
      cwd: BACKEND_ROOT,
      encoding: 'utf8',
    });
    return { status: result.status, output: `${result.stdout}${result.stderr}` };
  }

  it('reads every workflow and every composite action, and nothing else', () => {
    const dir = tree({
      '.github/workflows/a.yml': workflow('      - uses: ./x'),
      '.github/workflows/b.yaml': workflow('      - uses: ./x'),
      '.github/workflows/notes.md': 'uses: actions/checkout@v7',
      '.github/actions/setup/action.yml': 'runs:\n  using: composite\n  steps: []\n',
      '.github/actions/nested/deeper/action.yaml': 'runs:\n  using: composite\n  steps: []\n',
      '.github/dependabot.yml': 'version: 2\n',
    });
    expect(collectWorkflowFiles(dir)).toEqual([
      '.github/actions/nested/deeper/action.yaml',
      '.github/actions/setup/action.yml',
      '.github/workflows/a.yml',
      '.github/workflows/b.yaml',
    ]);
  });

  it('exits 2 over a tree with no workflow, rather than reporting a vacuous pass', () => {
    const result = run(tree({ 'README.md': '# nothing here\n' }));
    expect(result.status).toBe(2);
  });

  it('exits 2 over workflows that name no action at all', () => {
    const result = run(tree({ '.github/workflows/a.yml': 'on: push\njobs: {}\n' }));
    expect(result.status).toBe(2);
  });

  it('exits 1 on an unpinned action and names it', () => {
    const result = run(tree({ '.github/workflows/a.yml': workflow('      - uses: actions/checkout@v7') }));
    expect(result.status).toBe(1);
    expect(result.output).toContain('.github/workflows/a.yml:10');
    expect(result.output).toContain('actions/checkout@v7');
  });

  it('exits 0 over pinned actions and says what it read', () => {
    const result = run(
      tree({ '.github/workflows/a.yml': workflow(`      - uses: actions/checkout@${SHA} # v7.0.1`) }),
    );
    expect(result.status).toBe(0);
    expect(result.output).toContain('[action-pins] read: files=1 sites=1 sources=self-reported');
  });
});
