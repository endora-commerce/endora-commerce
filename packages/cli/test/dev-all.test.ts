/**
 * `pnpm run dev:all` — one development command over the three layers
 * (`specs/136-open-source-publication/spec.md` GAP-7, FR-060, FR-061; plan
 * W5.3; research R-10).
 *
 * ## What was measured before it existed
 *
 * `endora install` ended by printing three commands for three terminals — the
 * API, the admin preview and the storefront — so the shortest path from a
 * finished install to seeing all three layers was three shells. Medusa's one
 * command ends with a running server.
 *
 * ## What this file holds the supervisor to
 *
 * FR-060: it starts the API, the admin preview and, when present, the
 * storefront, in the foreground; an interrupt stops all three; a failure in any
 * one stops the others and names which. Every one of those is a property of
 * real processes, so the supervisor cases spawn real ones — a stub `spawn`
 * would pass while a backgrounded grandchild (the instance's own `dev` script
 * is `tsc --watch & node --watch …`) survived the stop.
 *
 * FR-061: nothing per-layer changes. The build, start and preview scripts keep
 * their values, and the composite is a supervisor over them rather than a
 * replacement for any of them — D-230's three deployable artefacts are
 * untouched, and feature 122's assertions in `new-instance.test.ts` are not
 * edited by this change.
 */
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import {
  DevHostError,
  DevInputError,
  DEV_ALL_SCRIPT,
  planDev,
  superviseDev,
  type SupervisedProcess,
} from '../src/dev/index.js';
import { planInstance, type PlanInput } from '../src/new-instance/template.js';

const SCOPE = '@endora-commerce/';
const ENDORA = fileURLToPath(new URL('../dist/bin/endora.js', import.meta.url));

const scratch: string[] = [];
afterEach(() => {
  while (scratch.length > 0) rmSync(scratch.pop()!, { recursive: true, force: true });
});

function temp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  scratch.push(dir);
  return dir;
}

function planInput(overrides: Partial<PlanInput> = {}): PlanInput {
  return {
    name: 'acme-shop',
    deployment: 'acme-shop',
    scope: SCOPE,
    platformVersion: '1.2.3',
    enginesNode: '>=22.17.0',
    packageManager: 'pnpm@9.15.0',
    modules: [{ id: 'settings', packageName: `${SCOPE}mod-settings`, version: '0.4.5' }],
    adminShellVersion: null,
    adminKitVersion: null,
    adminRanges: new Map(),
    adminPeers: new Map(),
    cliVersion: '1.2.3',
    docsRanges: new Map(),
    declaredRanges: new Map([
      ['@mikro-orm/core', '^6'],
      ['fastify', '^5'],
      ['zod', '^4'],
      ['typescript', '^5.9.3'],
    ]),
    registry: null,
    npmrc: null,
    topology: 'single-host',
    declared: [],
    existingEnv: '',
    generated: new Map(),
    ...overrides,
  };
}

function withAdminMember(overrides: Partial<PlanInput> = {}): PlanInput {
  return planInput({
    adminShellVersion: '4.5.6',
    adminKitVersion: '4.5.6',
    adminRanges: new Map([
      ['react', '^19.0.0'],
      ['react-dom', '^19.0.0'],
      ['vite', '^7.3.2'],
      ['@vitejs/plugin-react', '^5.2.0'],
      ['tailwindcss', '^4.2.4'],
      ['@tailwindcss/vite', '^4.2.4'],
    ]),
    adminPeers: new Map(),
    ...overrides,
  });
}

function rootManifest(input: PlanInput): {
  scripts: Record<string, string>;
  devDependencies: Record<string, string>;
} {
  return JSON.parse(
    planInstance(input).files.find((file) => file.path === 'package.json')!.content,
  ) as { scripts: Record<string, string>; devDependencies: Record<string, string> };
}

/** An instance on disk: a root manifest with the scripts `planDev` reads. */
function instanceOnDisk(
  root: string,
  scripts: Record<string, string>,
  name = 'acme-shop',
): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, scripts }), 'utf8');
  return dir;
}

function storefrontOnDisk(dir: string, scripts: Record<string, string>): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name: 'acme-shop-storefront', scripts }),
    'utf8',
  );
  return dir;
}

/** Is a process with this pid still alive? */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * The pid a process recorded in `file`, or 0 while there is none. The file exists before its text
 * does: a stop sent in between leaves it empty, and pid 0 names the test's own group, alive forever.
 */
function pidIn(file: string): number {
  return existsSync(file) ? Number(readFileSync(file, 'utf8')) : 0;
}

/** Poll until `check` holds or the deadline passes. */
async function eventually(check: () => boolean, timeoutMs = 10_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return check();
}

/**
 * A node one-liner as a supervised process. `pidFile` receives the pid of the
 * process the supervisor spawned, so a case can ask afterwards whether it is
 * gone.
 */
function nodeProcess(label: string, cwd: string, code: string): SupervisedProcess {
  return { label, cwd, bin: process.execPath, argv: ['-e', code] };
}

const RUN_FOREVER = 'setInterval(() => {}, 1000);';

// ---------------------------------------------------------------------------
// FR-060 / FR-061 — the root script, in the template
// ---------------------------------------------------------------------------

describe('FR-060 — a scaffolded instance offers one root script for all three layers', () => {
  it('declares `dev:all`, and it runs the CLI the instance already declares', () => {
    for (const input of [planInput(), withAdminMember()]) {
      const manifest = rootManifest(input);
      expect(manifest.scripts[DEV_ALL_SCRIPT]).toBe('endora dev');
      // The supervisor is the CLI's, so the binary has to be on the root's own
      // path — the same reason `generate` needs it.
      expect(manifest.devDependencies[`${SCOPE}cli`]).toBeDefined();
    }
  });

  it('FR-061 — changes no per-layer build, start or preview script', () => {
    // The values feature 122 and 125 T1-G/T1-H assert elsewhere, restated here
    // only as "unchanged by the composite": a supervisor that re-decided what a
    // layer runs would be D-230's topology fused through a development script.
    const scripts = rootManifest(withAdminMember()).scripts;
    expect(scripts['build:backend']).toBe('pnpm -C backend run build');
    expect(scripts['build:admin']).toBe('pnpm -C admin run build');
    expect(scripts['start']).toBe('pnpm -C backend run start');
    expect(scripts['preview:admin']).toBe('pnpm -C admin run preview');
    expect(scripts['dev']).toBe('pnpm -C backend run dev');
    expect(Object.values(scripts).filter((value) => value.includes('endora dev'))).toEqual([
      'endora dev',
    ]);
  });

  it('the README names it, in the command block a client reads', () => {
    const readme = planInstance(withAdminMember()).files.find(
      (file) => file.path === 'README.md',
    )!.content;
    expect(readme).toMatch(/^pnpm run dev:all\s+# /m);
  });
});

// ---------------------------------------------------------------------------
// What it starts — decided from the tree, never from a list of members
// ---------------------------------------------------------------------------

describe('planDev — the layers it starts are the ones this tree has', () => {
  it('the API, the admin preview and the sibling storefront when all three are there', () => {
    const root = temp('dev-plan-');
    const instance = instanceOnDisk(root, {
      start: 'pnpm -C backend run start',
      'preview:admin': 'pnpm -C admin run preview',
    });
    const storefront = storefrontOnDisk(join(root, 'acme-shop-storefront'), { dev: 'next dev' });
    const plan = planDev({ cwd: instance });
    expect(plan.processes.map((entry) => [entry.label, entry.cwd, entry.script])).toEqual([
      ['api', instance, 'start'],
      ['admin', instance, 'preview:admin'],
      ['storefront', storefront, 'dev'],
    ]);
    expect(plan.storefrontDir).toBe(storefront);
  });

  it('no storefront beside it is not a refusal: FR-060 says "when present"', () => {
    const root = temp('dev-plan-');
    const instance = instanceOnDisk(root, {
      start: 'pnpm -C backend run start',
      'preview:admin': 'pnpm -C admin run preview',
    });
    const plan = planDev({ cwd: instance });
    expect(plan.processes.map((entry) => entry.label)).toEqual(['api', 'admin']);
    expect(plan.storefrontDir).toBeNull();
    expect(plan.notes.join('\n')).toContain('--storefront-dir');
  });

  it('an instance with no admin member starts no admin preview, and says so', () => {
    const root = temp('dev-plan-');
    const instance = instanceOnDisk(root, { start: 'pnpm -C backend run start' });
    const plan = planDev({ cwd: instance, storefront: false });
    expect(plan.processes.map((entry) => entry.label)).toEqual(['api']);
    expect(plan.notes.join('\n')).toContain('preview:admin');
  });

  it('`--storefront-dir` names a storefront somewhere else, relative to where it was typed', () => {
    const root = temp('dev-plan-');
    const instance = instanceOnDisk(root, { start: 'x' });
    const storefront = storefrontOnDisk(join(root, 'shops', 'front'), { dev: 'next dev' });
    const plan = planDev({ cwd: instance, storefront: '../shops/front' });
    expect(plan.storefrontDir).toBe(storefront);
    expect(plan.processes.at(-1)!.label).toBe('storefront');
  });

  it('a `--storefront-dir` that holds no storefront is a refusal naming the flag', () => {
    const root = temp('dev-plan-');
    const instance = instanceOnDisk(root, { start: 'x' });
    expect(() => planDev({ cwd: instance, storefront: '../nowhere' })).toThrow(DevInputError);
    expect(() => planDev({ cwd: instance, storefront: '../nowhere' })).toThrow(
      /--storefront-dir/,
    );
  });

  it('a storefront with no `dev` script is a refusal, not a silently missing layer', () => {
    const root = temp('dev-plan-');
    const instance = instanceOnDisk(root, { start: 'x' });
    storefrontOnDisk(join(root, 'acme-shop-storefront'), { build: 'next build' });
    expect(() => planDev({ cwd: instance })).toThrow(DevInputError);
  });

  it('`--no-storefront` leaves a present storefront alone', () => {
    const root = temp('dev-plan-');
    const instance = instanceOnDisk(root, { start: 'x' });
    storefrontOnDisk(join(root, 'acme-shop-storefront'), { dev: 'next dev' });
    const plan = planDev({ cwd: instance, storefront: false });
    expect(plan.processes.map((entry) => entry.label)).toEqual(['api']);
  });

  it('outside an instance it is exit-2 territory: there is no manifest to read', () => {
    const root = temp('dev-plan-');
    expect(() => planDev({ cwd: root })).toThrow(DevHostError);
  });

  it('a root manifest with no `start` is a refusal: there is no API to start', () => {
    const root = temp('dev-plan-');
    const instance = instanceOnDisk(root, { build: 'x' });
    expect(() => planDev({ cwd: instance })).toThrow(DevInputError);
  });
});

// ---------------------------------------------------------------------------
// FR-060 — the supervisor, over real processes
// ---------------------------------------------------------------------------

// These spawn real processes and wait on them through `eventually()`, whose own
// budget is 10 s per call — so the test's must be wider than vitest's default
// 10 s, or a slow runner times the test out before the assertion can say what
// did not hold (issue #579).
describe(
  'superviseDev — one foreground, one stop, and the failing layer named',
  { timeout: 30_000 },
  () => {
  it('a failure in one stops the others, names which, and exits with its code', async () => {
    const dir = temp('dev-run-');
    const pids = join(dir, 'pids');
    mkdirSync(pids);
    const record = (label: string): string =>
      `require('fs').writeFileSync(${JSON.stringify(join(pids, label))}, String(process.pid));`;
    const lines: string[] = [];
    const code = await superviseDev(
      [
        nodeProcess('api', dir, `${record('api')} ${RUN_FOREVER}`),
        nodeProcess('admin', dir, `${record('admin')} ${RUN_FOREVER}`),
        nodeProcess(
          'storefront',
          dir,
          // Wait for the other two to have started, so the stop is what ends
          // them rather than never having started them.
          `const fs = require('fs'); const t = setInterval(() => {` +
            ` if (fs.readdirSync(${JSON.stringify(pids)}).length >= 2) {` +
            ` clearInterval(t); console.error('boom'); process.exit(3); } }, 20);`,
        ),
      ],
      { write: (line) => lines.push(line), graceMs: 2_000 },
    );
    expect(code).toBe(3);
    const output = lines.join('\n');
    expect(output).toContain('[storefront] boom');
    expect(output).toMatch(/storefront exited with code 3/);
    expect(output).toMatch(/stopping api, admin/);
    for (const label of ['api', 'admin']) {
      const pid = Number(readFileSync(join(pids, label), 'utf8'));
      expect(await eventually(() => !alive(pid)), `${label} (${String(pid)}) survived the stop`).toBe(
        true,
      );
    }
  });

  it('an interrupt stops every layer and is a clean exit — the operator asked for it', async () => {
    const dir = temp('dev-run-');
    const pidFile = join(dir, 'api.pid');
    const controller = new AbortController();
    const lines: string[] = [];
    const running = superviseDev(
      [
        nodeProcess(
          'api',
          dir,
          `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); ${RUN_FOREVER}`,
        ),
        nodeProcess('admin', dir, RUN_FOREVER),
      ],
      { write: (line) => lines.push(line), signal: controller.signal, graceMs: 2_000 },
    );
    expect(await eventually(() => pidIn(pidFile) > 0)).toBe(true);
    controller.abort();
    expect(await running).toBe(0);
    const pid = Number(readFileSync(pidFile, 'utf8'));
    expect(await eventually(() => !alive(pid))).toBe(true);
    expect(lines.join('\n')).toMatch(/stopping api, admin/);
  });

  it('a backgrounded grandchild is stopped with its parent — the `tsc --watch &` case', async () => {
    if (process.platform === 'win32') return;
    const dir = temp('dev-run-');
    const grandchildPid = join(dir, 'grandchild.pid');
    const controller = new AbortController();
    const running = superviseDev(
      [
        {
          label: 'api',
          cwd: dir,
          bin: 'sh',
          argv: [
            '-c',
            // The shape of the instance's own `dev`: one process sent to the
            // background, one in the foreground. Killing only the shell's pid
            // leaves the first one running with nobody to stop it.
            `${JSON.stringify(process.execPath)} -e ${JSON.stringify(
              `require('fs').writeFileSync(${JSON.stringify(grandchildPid)}, String(process.pid)); ${RUN_FOREVER}`,
            )} & ${JSON.stringify(process.execPath)} -e ${JSON.stringify(RUN_FOREVER)}`,
          ],
        },
      ],
      { write: () => undefined, signal: controller.signal, graceMs: 2_000 },
    );
    expect(await eventually(() => pidIn(grandchildPid) > 0)).toBe(true);
    controller.abort();
    expect(await running).toBe(0);
    const pid = Number(readFileSync(grandchildPid, 'utf8'));
    expect(await eventually(() => !alive(pid)), 'the backgrounded process survived').toBe(true);
  });

  it('a layer that ignores the polite stop is stopped anyway once the grace runs out', async () => {
    const dir = temp('dev-run-');
    const pidFile = join(dir, 'stubborn.pid');
    const controller = new AbortController();
    const running = superviseDev(
      [
        nodeProcess(
          'api',
          dir,
          `process.on('SIGTERM', () => {}); process.on('SIGINT', () => {});` +
            ` require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); ${RUN_FOREVER}`,
        ),
      ],
      { write: () => undefined, signal: controller.signal, graceMs: 300 },
    );
    expect(await eventually(() => pidIn(pidFile) > 0)).toBe(true);
    controller.abort();
    expect(await running).toBe(0);
    expect(await eventually(() => !alive(Number(readFileSync(pidFile, 'utf8'))))).toBe(true);
  });

  // Issue #952: on CI, `endora dev`'s failing case sometimes took start-up
  // plus the full 10 s grace — a layer survived the group SIGTERM. A process
  // that joins the group *after* the signal was sent never receives it, and
  // the layer's pipe stays open until the forced stop. The layer here is that
  // race made deterministic: it answers the polite stop by starting a child,
  // as `pnpm run` does when the signal lands before it has spawned the script.
  it('a child started after the polite stop is stopped politely too, well before the grace runs out', async () => {
    if (process.platform === 'win32') return;
    const dir = temp('dev-run-');
    const ready = join(dir, 'ready');
    const latePid = join(dir, 'late.pid');
    const controller = new AbortController();
    const running = superviseDev(
      [
        nodeProcess(
          'api',
          dir,
          `const { spawn } = require('child_process');` +
            ` process.once('SIGTERM', () => {` +
            ` const child = spawn(process.execPath, ['-e', ${JSON.stringify(RUN_FOREVER)}], { stdio: 'inherit' });` +
            // Its pid is written by the parent, at once, so the case does not
            // depend on how fast the child starts.
            ` require('fs').writeFileSync(${JSON.stringify(latePid)}, String(child.pid));` +
            ` child.on('exit', () => process.exit(0)); });` +
            ` require('fs').writeFileSync(${JSON.stringify(ready)}, ''); ${RUN_FOREVER}`,
        ),
      ],
      { write: () => undefined, signal: controller.signal, graceMs: 10_000 },
    );
    expect(await eventually(() => existsSync(ready))).toBe(true);
    const stoppedAt = Date.now();
    controller.abort();
    expect(await running).toBe(0);
    const elapsed = Date.now() - stoppedAt;
    expect(existsSync(latePid), 'the layer never started its late child').toBe(true);
    expect(elapsed, 'the late child waited for the forced stop').toBeLessThan(3_000);
    // Polled: its parent may have gone first, and an orphan is a zombie until
    // init reaps it, which `kill(pid, 0)` still reports as alive.
    const pid = Number(readFileSync(latePid, 'utf8'));
    expect(await eventually(() => !alive(pid)), 'the late child survived').toBe(true);
  });

  it('a layer that ends on its own is a stop too — a server that returned is not running', async () => {
    const dir = temp('dev-run-');
    const lines: string[] = [];
    const code = await superviseDev(
      [nodeProcess('api', dir, RUN_FOREVER), nodeProcess('admin', dir, 'process.exit(0)')],
      { write: (line) => lines.push(line), graceMs: 2_000 },
    );
    expect(code).toBe(1);
    expect(lines.join('\n')).toMatch(/admin exited with code 0/);
  });

  it('every line a layer prints reaches the one terminal, prefixed with the layer', async () => {
    const dir = temp('dev-run-');
    const lines: string[] = [];
    await superviseDev(
      [nodeProcess('api', dir, "console.log('listening'); console.error('warned'); process.exit(5)")],
      { write: (line) => lines.push(line), graceMs: 2_000 },
    );
    expect(lines).toContain('[api] listening');
    expect(lines).toContain('[api] warned');
  });
  },
);

// ---------------------------------------------------------------------------
// The argv layer — `endora dev`
// ---------------------------------------------------------------------------

describe('`endora dev` — the verb `dev:all` runs', () => {
  it('outside an instance it exits 2 and asks nothing', () => {
    const root = temp('dev-cli-');
    const result = spawnSync(process.execPath, [ENDORA, 'dev'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 30_000,
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('package.json');
  });

  it('starts without loading the TypeScript compiler — the supervisor never parses source', () => {
    // Issue #250: `endora dev` imported every verb's module before dispatching,
    // and `check`'s rules import `typescript` — about two seconds of CPU before
    // the first layer was spawned, on every `dev:all`, for a compiler the
    // supervisor never calls. Under a loaded runner that start-up alone took the
    // case below past its timeout. Asserted on what is loaded, not on how long
    // it took, so the answer does not depend on the machine.
    const root = temp('dev-cli-');
    const loaded = join(root, 'loaded.txt');
    const hook = join(root, 'record-typescript.mjs');
    writeFileSync(
      hook,
      `import { registerHooks } from 'node:module';\n` +
        `import { appendFileSync } from 'node:fs';\n` +
        `registerHooks({ resolve(specifier, context, next) {\n` +
        `  const resolved = next(specifier, context);\n` +
        `  if (/[\\\\/]node_modules[\\\\/]typescript[\\\\/]/.test(resolved.url)) {\n` +
        `    appendFileSync(${JSON.stringify(loaded)}, resolved.url + '\\n');\n` +
        `  }\n` +
        `  return resolved;\n` +
        `} });\n`,
      'utf8',
    );
    const result = spawnSync(
      process.execPath,
      ['--import', pathToFileURL(hook).href, ENDORA, 'dev'],
      { cwd: root, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 30_000 },
    );
    expect(result.status, result.stderr).toBe(2);
    expect(existsSync(loaded) ? readFileSync(loaded, 'utf8') : '').toBe('');
  });

  // **The verb's own worst case, not a unit case's** (issue #250). When the
  // API fails, the supervisor stops the admin layer politely and forces it
  // once `superviseDev`'s grace is up, which `endora dev` leaves at its 10 s
  // default, so this case's legitimate upper bound is the chain's start-up
  // **plus ten seconds** — and the package's 10 s `testTimeout` sat below the
  // grace alone. On CI the case took 1.5 s when the polite stop landed, and
  // 11.4 s and 11.6 s in the two red runs (42428845134, 42432426923), while
  // the two `spawnSync` cases just before it in those same runs took 45-102 ms:
  // the runner was not slow, and 1.5 s plus the grace is what the forced stop
  // costs. Locally the case takes 0.36 s idle and 1.4-4.6 s under 32 CPU
  // burners (110 runs, none forced), so the race that leaves the admin layer
  // up past the polite stop is CI's to show, not this machine's. Issue #952
  // took the likeliest cause away — a process joining the group after the one
  // SIGTERM, now reached by the supervisor's repeated polite stop, which has
  // its own case above — but it was inferred, not reproduced, so the forced
  // stop stays a legitimate path for this case. Whether the stop was polite or
  // forced is not this case's subject — the grace has its own case above — so
  // its budget is the bound it already set for the process: `spawnSync`'s 60 s.
  const SPAWN_BUDGET_MS = 60_000;

  it('a layer that fails takes the others down and the verb exits with its code', () => {
    const root = temp('dev-cli-');
    // Scripts that stand in for the three layers: the API fails at once, the
    // admin preview would run forever. `pnpm run` is what the supervisor
    // invokes, so this is the real chain an instance runs.
    const instance = instanceOnDisk(root, {
      start: `node -e "console.error('no database'); process.exit(4)"`,
      'preview:admin': `node -e "setInterval(() => {}, 1000)"`,
    });
    const result = spawnSync(process.execPath, [ENDORA, 'dev', '--no-storefront'], {
      cwd: instance,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: SPAWN_BUDGET_MS,
    });
    expect(result.status).toBe(4);
    expect(`${result.stdout}${result.stderr}`).toContain('[api]');
    expect(`${result.stdout}${result.stderr}`).toMatch(/api exited with code 4/);
  }, SPAWN_BUDGET_MS);
});

/**
 * The storefront layer of `dev:all` is the storefront's own `dev` script, by
 * name — so that script has to start under the package manager an instance
 * uses. It did not: it handed `node` the path `./node_modules/.bin/next`, which
 * pnpm writes as a **shell** shim, and `node` died on its first line. Every
 * `dev:all` with a storefront beside the instance ended there, with the API
 * and the admin stopped along with it.
 *
 * Read off the reference storefront's own manifest, because that file is what
 * every scaffolded storefront carries.
 */
describe('the reference storefront starts under pnpm, on the port its `.env` names', () => {
  const manifest = JSON.parse(
    readFileSync(fileURLToPath(new URL('../../../storefront/package.json', import.meta.url)), 'utf8'),
  ) as { scripts: Record<string, string> };

  it('`dev` runs Next\'s own entry through node, never a `.bin` shim', () => {
    const command = manifest.scripts['dev']!;
    expect(command).not.toMatch(/node [^&|]*\.bin\//);
    expect(command).toContain('node_modules/next/dist/bin/next');
  });

  it('`start` runs the server the build emitted, through node — not `next start`, and no `.bin` shim', () => {
    // The storefront builds with `output: 'standalone'`, and `next start` over
    // that build says it "does not work" with it. What serves it is the
    // standalone server, which `scripts/start-standalone.mjs` finds and starts.
    const command = manifest.scripts['start']!;
    expect(command).not.toMatch(/node [^&|]*\.bin\//);
    expect(command).not.toMatch(/\bnext start\b/);
    expect(command).toContain('scripts/start-standalone.mjs');
  });

  it.each(['dev', 'start'])('`%s` loads `.env` and `.env.local` before Next binds, so `PORT` there is the port', (script) => {
    // Next reads `process.env.PORT` before it loads `.env*`, so a `PORT=` line
    // in the file is ignored unless something puts it in the environment first.
    // `.env.local` comes second, so its value wins, as in `next build` (#3220).
    expect(manifest.scripts[script]).toContain('node --env-file-if-exists=.env --env-file-if-exists=.env.local ');
  });
});
