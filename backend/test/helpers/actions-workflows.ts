/**
 * `.github/workflows/*.yml`, read as jobs and as the commands they run.
 *
 * The GitLab twin of this file is `ci-jobs.ts` beside it, and the relationship
 * between them is deliberate rather than accidental duplication. `ci-jobs.ts`'
 * own header refuses *"two parsers over one file"*, and window §4.6 extends that
 * to the migration: when GitLab jobs start being removed, `readJobs()` gains a
 * second **source** so its callers keep asking one question — *does any job, on
 * either host, run this* — over one union.
 *
 * This reader is not that second source and must not become it. It exists for
 * the opposite question, which only makes sense while both hosts carry the same
 * jobs: **are the two lists equal**. Two formats, two readers, one comparison
 * (`test/unit/ci/actions-floor-parity.test.ts`). When T044 arrives and the union
 * is built, the union's reader is `readJobs()`, and this one keeps doing parity
 * for whatever has not been removed yet.
 *
 * Deliberately not a YAML parser, for the same reason as `ci-jobs.ts`: this
 * repository has no YAML dependency and Constitution IV says the default answer
 * to a new one is no. The workflow files are written to a fixed two-space shape
 * and the floors in the caller are what make that choice safe — a parse that
 * stops working fails rather than reporting an empty population.
 */

/** One job of a workflow, as raw text and as the commands its steps run. */
export interface WorkflowJob {
  /** The YAML key under `jobs:` — no colon is allowed in it. */
  readonly id: string;
  /**
   * The job's `name:`, which is what a required status check is listed by and
   * therefore what carries the GitLab job's name across.
   */
  readonly name: string | null;
  /** Every line of the job's own block. */
  readonly body: string;
  /** Every command line of every `run:` step, in order, comments dropped. */
  readonly runLines: readonly string[];
  /** Every `uses:` value the job names, in order. */
  readonly uses: readonly string[];
}

const INDENT = /^(\s*)/;

function indentOf(line: string): number {
  return INDENT.exec(line)![1]!.length;
}

function isSkippable(line: string): boolean {
  return line.trim() === '' || line.trim().startsWith('#');
}

/**
 * The command lines of one job block.
 *
 * A step's command is either `run: <command>` on one line or `run: |` opening a
 * block scalar. The block ends at the first non-blank, non-comment line indented
 * no further than the `run:` key itself — which is why the key's own column is
 * measured rather than assumed.
 */
function runLinesOf(body: readonly string[]): string[] {
  const commands: string[] = [];
  for (let index = 0; index < body.length; index += 1) {
    const line = body[index]!;
    const match = /^(\s*)(?:- )?run:(.*)$/.exec(line);
    if (match === null) continue;
    const column = line.indexOf('run:');
    const inline = match[2]!.trim();
    if (inline !== '' && inline !== '|' && inline !== '|-' && inline !== '>') {
      commands.push(inline);
      continue;
    }
    for (let next = index + 1; next < body.length; next += 1) {
      const candidate = body[next]!;
      if (isSkippable(candidate)) continue;
      if (indentOf(candidate) <= column) break;
      commands.push(candidate.trim());
    }
  }
  return commands;
}

/**
 * The jobs of one workflow file.
 *
 * `jobs:` at column 0 opens the section; a two-space key inside it opens a job;
 * any column-0 content ends the section.
 */
export function readWorkflowJobs(source: string): readonly WorkflowJob[] {
  const lines = source.split('\n');
  const jobs: WorkflowJob[] = [];

  let inJobs = false;
  let id: string | null = null;
  let body: string[] = [];

  const flush = (): void => {
    if (id !== null) {
      const name = /^\s{4}name:\s*(.+)$/m.exec(body.join('\n'));
      jobs.push({
        id,
        name: name === null ? null : name[1]!.trim(),
        body: body.join('\n'),
        // The version comment a pin carries (`@<sha> # v7.0.1`) is not part of
        // the reference.
        uses: [...body.join('\n').matchAll(/^\s*(?:- )?uses:\s*(\S+)(?:\s+#.*)?\s*$/gm)].map(
          (match) => match[1]!,
        ),
        runLines: runLinesOf(body),
      });
    }
    id = null;
    body = [];
  };

  for (const line of lines) {
    if (!inJobs) {
      if (/^jobs:\s*$/.test(line)) inJobs = true;
      continue;
    }
    if (!isSkippable(line) && indentOf(line) === 0) {
      flush();
      inJobs = false;
      continue;
    }
    const opener = /^ {2}([A-Za-z][\w-]*):\s*$/.exec(line);
    if (opener !== null) {
      flush();
      id = opener[1]!;
      continue;
    }
    if (id === null) continue;
    body.push(line);
  }
  flush();
  return jobs;
}

/** The ids of the jobs one job waits for: `needs: a` or `needs: [a, b]`. */
export function jobNeeds(job: WorkflowJob): readonly string[] {
  const value = /^ {4}needs:\s*(.+?)\s*(?:#.*)?$/m.exec(job.body)?.[1];
  if (value === undefined) {
    // The block form is not one these files use. Reading it as "waits for
    // nothing" would shrink every population derived from this.
    if (/^ {4}needs:/m.test(job.body)) throw new Error(`\`${job.id}\`: unreadable \`needs:\``);
    return [];
  }
  return value
    .replace(/^\[|\]$/g, '')
    .split(',')
    .map((id) => id.trim())
    .filter((id) => id !== '');
}

/**
 * The jobs a check reports for: the job of that name and everything it waits
 * for, directly or not, in file order. A required check whose work is done by
 * other jobs is judged over all of them.
 */
export function jobsBehindCheck(jobs: readonly WorkflowJob[], name: string): readonly WorkflowJob[] {
  const reached = new Set<string>();
  const visit = (job: WorkflowJob): void => {
    if (reached.has(job.id)) return;
    reached.add(job.id);
    for (const id of jobNeeds(job)) {
      const needed = jobs.find((candidate) => candidate.id === id);
      if (needed === undefined) throw new Error(`\`${job.id}\` needs \`${id}\`, which is not a job here`);
      visit(needed);
    }
  };
  const check = jobs.find((job) => job.name === name);
  if (check !== undefined) visit(check);
  return jobs.filter((job) => reached.has(job.id));
}

/**
 * Whether a job takes the built packages from a job that built them: it
 * downloads the `package-dist` artifact, and a job it needs runs the build and
 * uploads that artifact. A download with no such job behind it is not a supply.
 */
export function receivesBuiltPackages(jobs: readonly WorkflowJob[], job: WorkflowJob): boolean {
  const names = (candidate: WorkflowJob, action: string): boolean =>
    candidate.uses.some((use) => use.startsWith(`actions/${action}@`)) &&
    /^\s+name: package-dist\s*$/m.test(candidate.body);
  return (
    names(job, 'download-artifact') &&
    jobNeeds(job).some((id) => {
      const builder = jobs.find((candidate) => candidate.id === id);
      return (
        builder !== undefined &&
        builder.runLines.includes('pnpm run build:packages') &&
        names(builder, 'upload-artifact')
      );
    })
  );
}

/**
 * The lines of a script that invoke this repository's own gate machinery.
 *
 * This is the whole of the parity comparison's definition, and it is one
 * predicate applied to **both** hosts rather than a per-host allow-list. A
 * gate is invoked either through the package manager or by running a script in
 * `scripts/` directly; everything else in either job — `apt-get`, GitLab's
 * `safe.directory`, `corepack`, the store-path probe, the shell that resolves a
 * base ref — is the host supplying an environment, and differs by construction.
 *
 * Keeping the drop side implicit is what makes the comparison honest: there is
 * no list anybody can extend to make a divergence disappear.
 */
export function gateCommands(script: string): readonly string[] {
  return script
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'))
    .map((line) => (line.startsWith('- ') ? line.slice(2).trim() : line))
    .filter((line) => /^(pnpm\s|bash scripts\/)/.test(line));
}

/**
 * A workflow's `on.pull_request.paths` filter, quotes dropped, in order.
 *
 * It was a local function of `test/unit/ci/actions-tranche-one-parity.test.ts`
 * until a second test asked the same question of the same file; one reader, so
 * the two cannot come to disagree about what the filter says.
 */
export function pullRequestPaths(source: string): readonly string[] {
  return triggerPaths(source, 'pull_request');
}

/** The same for `on.push.paths`; empty when the workflow runs on every push. */
export function pushPaths(source: string): readonly string[] {
  return triggerPaths(source, 'push');
}

function triggerPaths(source: string, event: 'pull_request' | 'push'): readonly string[] {
  const on = /^on:\s*\n((?:[ \t]+.*\n|\s*\n)*)/m.exec(source)?.[1] ?? '';
  const block = new RegExp(`^ {2}${event}:\\s*\\n((?: {4}.*\\n|\\s*\\n)*)`, 'm').exec(on)?.[1] ?? '';
  const paths = /^ {4}paths:\s*\n((?: {6}.*\n|\s*\n)*)/m.exec(block)?.[1] ?? '';
  return paths
    .split('\n')
    .map((line) => /^ {6}- '?([^']+?)'?\s*$/.exec(line)?.[1])
    .filter((entry): entry is string => entry !== undefined);
}

/** One step of a job: what it runs, what it uses and the environment it declares. */
export interface WorkflowStep {
  /** The step's `name:`, or `null`. */
  readonly name: string | null;
  /** The step's `uses:` reference, version comment dropped, or `null`. */
  readonly uses: string | null;
  /** Every command line of the step's `run:`, comments dropped. */
  readonly runLines: readonly string[];
  /** The step's own `env:` mapping, values as written. */
  readonly env: Readonly<Record<string, string>>;
}

/**
 * The entries of the `env:` mapping whose key sits at `column` in `lines`.
 *
 * Only the block form is read (`env:` on a line of its own, one `KEY: value`
 * per line below it), which is the only form these workflows use; a flow
 * mapping would read as empty, and the callers floor on finding the entries
 * they expect, so a form this reader cannot see fails rather than passes.
 */
function envBlockAt(lines: readonly string[], column: number): Record<string, string> {
  const env: Record<string, string> = {};
  const opener = lines.findIndex(
    (line) => indentOf(line) === column && /^\s*(?:- )?env:\s*$/.test(line),
  );
  if (opener === -1) return env;
  for (let index = opener + 1; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (isSkippable(line)) continue;
    if (indentOf(line) <= column) break;
    const entry = /^\s*([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (entry !== null) env[entry[1]!] = entry[2]!.trim();
  }
  return env;
}

/** A workflow's top-level `env:`, which every step of every job inherits. */
export function readWorkflowEnv(source: string): Readonly<Record<string, string>> {
  return envBlockAt(source.split('\n'), 0);
}

/** A job's own `env:`, which every step of the job inherits. */
export function readJobEnv(job: WorkflowJob): Readonly<Record<string, string>> {
  return envBlockAt(job.body.split('\n'), 4);
}

/**
 * The steps of one job, in order.
 *
 * `steps:` sits at column 4 of the job block and each step opens with `- ` at
 * column 6; a step's keys therefore sit at column 8 whether or not they share
 * the opening line, which is why the opener's `- ` is read as two spaces.
 */
export function readJobSteps(job: WorkflowJob): readonly WorkflowStep[] {
  const lines = job.body.split('\n');
  const start = lines.findIndex((line) => /^ {4}steps:\s*$/.test(line));
  if (start === -1) return [];

  const blocks: string[][] = [];
  for (const line of lines.slice(start + 1)) {
    if (!isSkippable(line) && indentOf(line) <= 4) break;
    if (/^ {6}- /.test(line)) {
      blocks.push([line.replace(/^ {6}- /, '        ')]);
      continue;
    }
    blocks.at(-1)?.push(line);
  }

  return blocks.map((block) => {
    const text = block.join('\n');
    const name = /^ {8}name:\s*(.+)$/m.exec(text);
    const uses = /^ {8}uses:\s*(\S+)(?:\s+#.*)?\s*$/m.exec(text);
    return {
      name: name === null ? null : name[1]!.trim(),
      uses: uses === null ? null : uses[1]!,
      runLines: runLinesOf(block),
      env: envBlockAt(block, 8),
    };
  });
}

/**
 * A workflow's top-level `permissions:` as written — the inline value
 * (`{}`, `read-all`) or the block's lines joined with `,` — or `null` when the
 * workflow declares none.
 */
export function readWorkflowPermissions(source: string): string | null {
  const lines = source.split('\n');
  const opener = lines.findIndex((line) => /^permissions:/.test(line));
  if (opener === -1) return null;
  const inline = lines[opener]!.replace(/^permissions:/, '').replace(/\s+#.*$/, '').trim();
  if (inline !== '') return inline;
  const entries: string[] = [];
  for (const line of lines.slice(opener + 1)) {
    if (isSkippable(line)) continue;
    if (indentOf(line) === 0) break;
    entries.push(line.trim());
  }
  return entries.join(',');
}
