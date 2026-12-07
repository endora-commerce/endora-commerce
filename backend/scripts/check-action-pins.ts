/**
 * CI check — every action a workflow or a composite action names outside this
 * repository is pinned to a full commit SHA, with the release it is written
 * beside it.
 *
 * A tag or a branch is whatever the action's repository points it at on the
 * day of the run, so a workflow that names one runs code nobody here reviewed,
 * and runs different code on two days with no change in this tree. A commit
 * cannot move. The version comment (`@<sha> # v7.0.1`) is what keeps the pin
 * readable, and it is the form Dependabot's `github-actions` updates move the
 * SHA and the comment together in.
 *
 * Three findings:
 *
 *   - `unpinned-action` — an action or a reusable workflow whose ref is not a
 *     40-character commit SHA: a tag, a branch, an abbreviated commit, no ref.
 *   - `unversioned-pin` — a commit pin with no version comment beside it.
 *   - `unpinned-image` — a `docker://` image named by a tag rather than by its
 *     `@sha256:` digest.
 *
 * A local action (`./…`) is not a finding: it is reviewed with the workflow
 * that names it.
 *
 * **Not a YAML parser, deliberately.** The repository has no YAML dependency
 * and Constitution IV says the default answer to one is no; the workflow
 * readers under `backend/test/helpers/` made the same choice. What this needs
 * from YAML is narrow — a `uses:` key, its scalar value and a trailing comment
 * — plus one rule a line reader can get wrong: text inside a block scalar
 * (`run: |`) is not a key, so a script that greps for `uses:` must not be read
 * as a step. That rule is implemented and proven in the companion test.
 *
 * Usage: `tsx scripts/check-action-pins.ts [--root <dir>]`
 * Exit 0 = every action is pinned; exit 1 = at least one finding; exit 2 = no
 * workflow file, or no `uses:` in any of them, so a pass would be vacuous.
 */
/* eslint-disable no-console -- CLI check: stdout/stderr is the interface. */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { reportReadSize } from './lib/read-size.js';

const PREFIX = '[action-pins]';
const REPO_ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');

export type ActionPinFindingKind = 'unpinned-action' | 'unversioned-pin' | 'unpinned-image';

/** One `uses:` value, as written. */
export interface ActionReference {
  /** Repository-relative path of the file it is in. */
  readonly file: string;
  /** 1-based line number. */
  readonly line: number;
  /** The reference, quotes and comment removed. */
  readonly value: string;
  /** The trailing comment's text, `#` removed, or `null`. */
  readonly comment: string | null;
}

export interface ActionPinFinding {
  readonly kind: ActionPinFindingKind;
  readonly file: string;
  readonly line: number;
  readonly reference: string;
}

export interface WorkflowSource {
  /** Repository-relative path. */
  readonly path: string;
  readonly source: string;
}

export interface ActionPinsResult {
  /** Files read. */
  readonly files: number;
  /** `uses:` references read, local ones included. */
  readonly sites: number;
  readonly findings: readonly ActionPinFinding[];
}

const COMMIT_SHA = /^[0-9a-f]{40}$/;
const IMAGE_DIGEST = /@sha256:[0-9a-f]{64}$/;
/** `v7`, `v7.0.1`, `7.0.1`, optionally followed by more words. */
const VERSION_COMMENT = /^v?\d+(?:\.\d+)*(?:\s|$)/;
/** A block scalar indicator closing a key's line: `|`, `>-`, `|2+`, … */
const BLOCK_SCALAR = /:\s*[|>][-+0-9]*\s*(?:#.*)?$/;

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

/**
 * The value of a `uses:` line and its trailing comment.
 *
 * A plain scalar ends at ` #`; a quoted one ends at its closing quote, so a
 * `#` inside quotes is part of the value.
 */
function splitValue(raw: string): { value: string; comment: string | null } {
  const text = raw.trim();
  const quote = text[0];
  if (quote === "'" || quote === '"') {
    const close = text.indexOf(quote, 1);
    const value = close === -1 ? text.slice(1) : text.slice(1, close);
    const rest = close === -1 ? '' : text.slice(close + 1).trim();
    return { value, comment: rest.startsWith('#') ? rest.slice(1).trim() : null };
  }
  const hash = text.search(/\s#/);
  if (hash === -1) return { value: text, comment: null };
  return { value: text.slice(0, hash).trim(), comment: text.slice(hash).trim().slice(1).trim() };
}

/**
 * Every `uses:` key in one workflow or composite action.
 *
 * Lines inside a block scalar are skipped: the block opens on a key whose
 * value is `|` or `>` (with any chomping or indentation indicator) and ends at
 * the first non-blank line indented no further than that key.
 */
export function readActionReferences(source: string, file: string): ActionReference[] {
  const references: ActionReference[] = [];
  const lines = source.split('\n');
  let blockKeyIndent: number | null = null;

  lines.forEach((line, index) => {
    const trimmed = line.trim();
    if (blockKeyIndent !== null) {
      if (trimmed === '' || indentOf(line) > blockKeyIndent) return;
      blockKeyIndent = null;
    }
    if (trimmed === '' || trimmed.startsWith('#')) return;

    // The key's own column: past a sequence indicator, if the key opens an item.
    const keyIndent = /^\s*-\s+/.exec(line)?.[0].length ?? indentOf(line);
    if (BLOCK_SCALAR.test(line) && /^\s*(?:-\s+)?[\w-]+:/.test(line)) {
      blockKeyIndent = keyIndent;
      return;
    }

    const match = /^\s*(?:-\s+)?uses:\s*(\S.*)$/.exec(line);
    if (match === null) return;
    const { value, comment } = splitValue(match[1]!);
    references.push({ file, line: index + 1, value, comment });
  });
  return references;
}

/** The finding one reference earns, or `null`. */
export function classifyActionReference(reference: ActionReference): ActionPinFinding | null {
  const { value } = reference;
  const finding = (kind: ActionPinFindingKind): ActionPinFinding => ({
    kind,
    file: reference.file,
    line: reference.line,
    reference: value,
  });

  if (value.startsWith('./')) return null;
  if (value.startsWith('docker://')) return IMAGE_DIGEST.test(value) ? null : finding('unpinned-image');

  const at = value.lastIndexOf('@');
  const ref = at === -1 ? '' : value.slice(at + 1);
  if (!COMMIT_SHA.test(ref)) return finding('unpinned-action');
  if (reference.comment === null || !VERSION_COMMENT.test(reference.comment)) {
    return finding('unversioned-pin');
  }
  return null;
}

/** The analysis: every reference in every file, and what each earns. */
export function checkActionPins(files: readonly WorkflowSource[]): ActionPinsResult {
  const references = files.flatMap((file) => readActionReferences(file.source, file.path));
  return {
    files: files.length,
    sites: references.length,
    findings: references
      .map(classifyActionReference)
      .filter((finding): finding is ActionPinFinding => finding !== null),
  };
}

function isYaml(name: string): boolean {
  return name.endsWith('.yml') || name.endsWith('.yaml');
}

function walkActions(dir: string, out: string[]): void {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    const stat = statSync(full, { throwIfNoEntry: false });
    if (stat === undefined) continue;
    if (stat.isDirectory()) walkActions(full, out);
    else if (stat.isFile() && (name === 'action.yml' || name === 'action.yaml')) out.push(full);
  }
}

/**
 * The population, repository-relative and sorted: every `.github/workflows/*.yml`
 * (GitHub reads that directory flat) and every `action.yml` under
 * `.github/actions/`.
 */
export function collectWorkflowFiles(root: string): string[] {
  const out: string[] = [];
  const workflows = join(root, '.github', 'workflows');
  if (existsSync(workflows)) {
    for (const name of readdirSync(workflows)) {
      const full = join(workflows, name);
      if (isYaml(name) && statSync(full).isFile()) out.push(full);
    }
  }
  walkActions(join(root, '.github', 'actions'), out);
  return out.map((full) => relative(root, full).split('\\').join('/')).sort();
}

const REMEDY: Readonly<Record<ActionPinFindingKind, string>> = {
  'unpinned-action':
    'name the commit the tag points at today, and the tag beside it: ' +
    '`uses: owner/repo@<40-hex sha> # vX.Y.Z` (`git ls-remote https://github.com/owner/repo ' +
    "'refs/tags/vX.Y.Z*'` answers it; take the `^{}` line for an annotated tag)",
  'unversioned-pin': 'write the release the commit is beside it: `@<sha> # vX.Y.Z`',
  'unpinned-image': 'name the image by its digest: `docker://image@sha256:<64-hex>`',
};

function main(): void {
  const rootFlag = process.argv.indexOf('--root');
  const root = rootFlag === -1 ? REPO_ROOT : resolve(process.argv[rootFlag + 1] ?? '');

  const paths = collectWorkflowFiles(root);
  if (paths.length === 0) {
    console.error(
      `${PREFIX} no workflow under ${join(root, '.github', 'workflows')} — refusing to report a vacuous pass`,
    );
    process.exit(2);
  }
  const result = checkActionPins(
    paths.map((path) => ({ path, source: readFileSync(join(root, path), 'utf8') })),
  );
  if (result.sites === 0) {
    console.error(
      `${PREFIX} ${result.files} workflow file(s) and not one \`uses:\` in them — the reader ` +
        'stopped seeing steps, so a pass would be vacuous',
    );
    process.exit(2);
  }

  // `self-reported`: the population is the files GitHub itself reads, and
  // nothing else in the tree enumerates them.
  reportReadSize({ prefix: PREFIX, files: result.files, sites: result.sites });
  console.log(`${PREFIX} files=${result.files} uses=${result.sites} findings=${result.findings.length}`);

  if (result.findings.length > 0) {
    console.error(`\n${PREFIX} actions not pinned to a commit with their version beside it:`);
    for (const finding of result.findings) {
      console.error(
        `  - ${finding.file}:${finding.line} [${finding.kind}] ${finding.reference} — ${REMEDY[finding.kind]}`,
      );
    }
  }
  process.exit(result.findings.length === 0 ? 0 : 1);
}

// CLI only — importing this module (the unit tests do) must not scan.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
