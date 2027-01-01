/**
 * Runs the commands listed on stdin, one per line, a few at a time:
 *
 *     node backend/scripts/run-in-parallel.ts 4 <<'COMMANDS'
 *     pnpm --filter backend run check:one
 *     pnpm --filter backend run check:two
 *     COMMANDS
 *
 * `quality.yml` runs the static checks through it. They read the tree and do
 * not depend on each other, so running them one after another only added their
 * times up.
 *
 * - **Every command runs**, also after one has failed, and the summary names
 *   each that failed. The exit code is `0` only when every command exited `0`.
 * - A command's output is held back and printed in one piece when it ends, so
 *   two checks never mix their lines. A failed command's output stays outside
 *   the collapsed groups.
 * - An empty list, or a limit that is not a positive whole number, exits `2`:
 *   a list lost on the way must not read as a pass.
 *
 * Only erasable TypeScript and no dependency, so `node` runs it directly.
 */
/* eslint-disable no-console -- CLI: stdout is the interface. */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';

interface Outcome {
  readonly command: string;
  /** `null` when the command succeeded, otherwise how it ended. */
  readonly failure: string | null;
}

function run(command: string): Promise<Outcome> {
  return new Promise((resolve) => {
    const started = Date.now();
    const output: Buffer[] = [];
    const child = spawn('bash', ['-e', '-c', command], { stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (chunk: Buffer) => output.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => output.push(chunk));
    const finish = (failure: string | null): void => {
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      const text = Buffer.concat(output).toString('utf8').trimEnd();
      console.log(
        failure === null
          ? `::group::ok ${seconds}s  ${command}\n${text}\n::endgroup::`
          : `FAILED (${failure}) ${seconds}s  ${command}\n${text}\n`,
      );
      resolve({ command, failure });
    };
    child.on('error', (error) => finish(error.message));
    child.on('close', (code, signal) => {
      finish(code === 0 ? null : signal === null ? `exit ${code}` : `killed by ${signal}`);
    });
  });
}

const limit = Number(process.argv[2]);
const commands = readFileSync(0, 'utf8')
  .split('\n')
  .map((line) => line.trim())
  .filter((line) => line !== '' && !line.startsWith('#'));

if (!Number.isInteger(limit) || limit < 1 || commands.length === 0) {
  console.error('usage: run-in-parallel.ts <how many at once>, with one command per line on stdin');
  process.exit(2);
}

const outcomes: Outcome[] = [];
const waiting = [...commands];
await Promise.all(
  Array.from({ length: limit }, async () => {
    for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) {
      outcomes.push(await run(next));
    }
  }),
);

const failed = outcomes.filter((outcome) => outcome.failure !== null);
console.log(`run-in-parallel: ran=${outcomes.length} of ${commands.length} failed=${failed.length}`);
for (const { command, failure } of failed) console.log(`::error::${command}: ${failure}`);
process.exitCode = failed.length === 0 && outcomes.length === commands.length ? 0 : 1;
