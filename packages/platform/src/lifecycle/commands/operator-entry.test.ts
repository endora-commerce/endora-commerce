import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it, vi } from 'vitest';

import { currentPlatformLogger, platformLogger } from '../../kernel/logging.js';
import { instanceOperatorRuntime, runInstanceOperatorCommand } from './operator-entry.js';
import { OverlaySchemaError } from '../../overlay/overlay-schema.js';
import { runStatusCommand } from './status.js';

/**
 * The half of an instance's `module:*` entry point that answers with no
 * process and no database (`contracts/operator-half.md` R2.6; R1.4).
 *
 * It is the whole of what the assertion can be here, and deliberately so: the
 * other half opens PostgreSQL and Redis, and the property that matters about it
 * is **that it is not reached**. An invocation that answers out of argv or the
 * resolved registry alone must open neither, and `dispose` on such a run must
 * close nothing — without the second half the five commands print their answer
 * and then hang forever on a live Redis handle.
 *
 * So the ORM configuration handed in below **throws**. A test that passed a
 * working one would report green whether or not the laziness held, which is the
 * shape this file exists to refuse; a thrown configuration turns any eager open
 * into a failure with the reason in it.
 *
 * The deployment root is an empty directory: no `apps/`, no `node_modules`, so
 * the only entry the walk can produce is the resident `_lifecycle` — the one
 * module the packaging sweep did not turn into a package, which arrives with
 * the platform and is in **every** composition's set whatever a tree installed
 * (D-160.11). What a populated root resolves is `installed-packages`' and
 * `overlay-runtime`'s own tests, and asserting it a second time here would be a
 * second answer to their question.
 */
const roots: string[] = [];

function emptyDeploymentRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'operator-entry-'));
  roots.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

const refusingConfig = (): Promise<never> => {
  throw new Error('the ORM configuration was read, and this run should not have opened one');
};

describe('instanceOperatorRuntime', () => {
  it('R2.2 — resolves the manifest set before anything is opened', async () => {
    const { runtime, dispose } = await instanceOperatorRuntime({
      deploymentRoot: emptyDeploymentRoot(),
      ormConfig: refusingConfig,
      env: {},
    });
    // A value rather than a thunk: the five bodies read it directly, and a
    // discovery refusal has already been raised by the time they run. The
    // resident module is the floor and there is nothing else here to find.
    expect(runtime.entries.map((entry) => entry.manifest.id)).toEqual(['_lifecycle']);
    await expect(dispose()).resolves.toBeUndefined();
  });

  it('R2.6 — `resources` is not called during the build, and `dispose` closes nothing', async () => {
    const { runtime, dispose } = await instanceOperatorRuntime({
      deploymentRoot: emptyDeploymentRoot(),
      ormConfig: refusingConfig,
      env: {},
    });
    // Reaching for it is what opens it, and nothing above has reached.
    await expect(runtime.resources()).rejects.toThrow('should not have opened one');
    await expect(dispose()).resolves.toBeUndefined();
  });

  it('R2.4 — output goes through the runtime, never `process.stdout`', async () => {
    const out: string[] = [];
    const err: string[] = [];
    const { runtime } = await instanceOperatorRuntime({
      deploymentRoot: emptyDeploymentRoot(),
      ormConfig: refusingConfig,
      env: {},
      out: (line) => out.push(line),
      err: (line) => err.push(line),
    });
    runtime.out('one\n');
    runtime.err('two\n');
    expect(out).toEqual(['one\n']);
    expect(err).toEqual(['two\n']);
  });

  it('issue #819 — the platform\'s diagnostics go to `err` until `dispose`, never to stdout', async () => {
    const err: string[] = [];
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    try {
      const { dispose } = await instanceOperatorRuntime({
        deploymentRoot: emptyDeploymentRoot(),
        ormConfig: refusingConfig,
        env: {},
        err: (line) => err.push(line),
      });
      platformLogger().info({ chain: 'A -> B' }, 'a notice');
      expect(info).not.toHaveBeenCalled();
      expect(err.map((line) => JSON.parse(line) as unknown)).toEqual([
        { level: 'info', msg: 'a notice', chain: 'A -> B' },
      ]);
      await dispose();
      expect(currentPlatformLogger()).toBeUndefined();
    } finally {
      info.mockRestore();
    }
  });

  it('R2.1 — there is no container on it, and no composition seam either', async () => {
    const { runtime } = await instanceOperatorRuntime({
      deploymentRoot: emptyDeploymentRoot(),
      ormConfig: refusingConfig,
      env: {},
    });
    // A command that cannot reach a composition cannot run one, which is what
    // makes D-157.2/.4's failure structurally unreachable rather than
    // remembered. Asserted over the built object rather than over the type, so
    // a field added later fails here and not only in review. `migrations`
    // (190, FR-045) is a value read by discovery — the order `migrate` applies —
    // and composes nothing.
    expect(Object.keys(runtime).sort()).toEqual([
      'entries',
      'err',
      'migrationOwnership',
      'migrations',
      'out',
      'resources',
    ]);
  });

  it('supplies the migration order `status` lists a module’s migrations from, and opens nothing to do it', async () => {
    const { runtime, dispose } = await instanceOperatorRuntime({
      deploymentRoot: emptyDeploymentRoot(),
      ormConfig: refusingConfig,
      env: {},
    });
    const catalogue = await runtime.migrations!();
    // The platform's own migrations are merged into every instance's order.
    expect(catalogue.registered.length).toBeGreaterThan(0);
    expect(catalogue.registered.every((entry) => entry.origin !== 'overlay')).toBe(true);
    await dispose();
  });

  it('supplies the migration ownership `uninstall --hard` reverts by, and opens nothing to do it', async () => {
    const { runtime, dispose } = await instanceOperatorRuntime({
      deploymentRoot: emptyDeploymentRoot(),
      ormConfig: refusingConfig,
      env: {},
    });
    // Absent, the orchestrator refuses every hard uninstall — and in an
    // instance every module is a package, so the command could never succeed.
    expect(runtime.migrationOwnership).toBeTypeOf('function');
    const ownership = await runtime.migrationOwnership!();
    // The platform's own chain is covered; a module nobody installed is not,
    // and `null` is what the orchestrator refuses on.
    expect(ownership.migrationNamesFor('core')).not.toBeNull();
    expect(ownership.migrationNamesFor('not_installed_here')).toBeNull();
    // `refusingConfig` was never called: the answer is read from `node_modules`.
    await expect(dispose()).resolves.toBeUndefined();
  });

  it('answers for this deployment\'s overlay modules: they are covered, and own no migration', async () => {
    const deploymentRoot = emptyDeploymentRoot();
    const moduleDir = join(deploymentRoot, 'apps', 'shop', 'modules', 'proof_notice');
    mkdirSync(moduleDir, { recursive: true });
    writeFileSync(
      join(moduleDir, 'manifest.js'),
      "export const manifest = { id: 'proof_notice', version: '1.0.0', dependencies: [] };\n",
      'utf8',
    );
    const { runtime } = await instanceOperatorRuntime({
      deploymentRoot,
      ormConfig: refusingConfig,
      env: { DEPLOYMENT: 'shop' },
    });
    expect(runtime.entries.map((entry) => entry.manifest.id)).toContain('proof_notice');
    const ownership = await runtime.migrationOwnership!();
    // An empty list, not `null`: this overlay module ships no migration, so
    // there is nothing to revert and the hard uninstall may proceed to its hook.
    expect(ownership.migrationNamesFor('proof_notice')).toEqual([]);
  });

  it('#1940 — `module:status <id>` says "(no migrations)" for an overlay module that ships none', async () => {
    const deploymentRoot = emptyDeploymentRoot();
    const moduleDir = join(deploymentRoot, 'apps', 'shop', 'modules', 'proof_notice');
    mkdirSync(moduleDir, { recursive: true });
    writeFileSync(
      join(moduleDir, 'manifest.js'),
      "export const manifest = { id: 'proof_notice', version: '1.0.0', dependencies: [] };\n",
      'utf8',
    );
    const out: string[] = [];
    const { runtime } = await instanceOperatorRuntime({
      deploymentRoot,
      ormConfig: refusingConfig,
      env: { DEPLOYMENT: 'shop' },
      out: (line) => out.push(line),
      err: () => undefined,
    });
    // The database is the one stub: no registration rows, nothing applied.
    // What is under test is the catalogue this runtime builds.
    const resources = (): Promise<never> =>
      Promise.resolve({
        orm: { migrator: { getExecuted: () => Promise.resolve([]) } },
        em: () => ({ find: () => Promise.resolve([]) }),
        redis: {},
      } as never);
    expect(await runStatusCommand(['proof_notice'], { ...runtime, resources })).toBe(0);
    expect(out.join('')).toContain('MIGRATIONS  (no migrations)');
  });

  it('enumerates an overlay module\'s own migrations, so `--hard` can revert its chain (FR-036)', async () => {
    const deploymentRoot = emptyDeploymentRoot();
    const moduleDir = join(deploymentRoot, 'apps', 'shop', 'modules', 'proof_notice');
    mkdirSync(join(moduleDir, 'migrations'), { recursive: true });
    writeFileSync(
      join(moduleDir, 'manifest.js'),
      "export const manifest = { id: 'proof_notice', version: '1.0.0', dependencies: [] };\n",
      'utf8',
    );
    writeFileSync(
      join(moduleDir, 'migrations', '20270101T000000_proof_notice_init.js'),
      'export class Migration20270101T000000ProofNoticeInit { async up() {} }\n',
      'utf8',
    );
    const { runtime } = await instanceOperatorRuntime({
      deploymentRoot,
      ormConfig: refusingConfig,
      env: { DEPLOYMENT: 'shop' },
    });
    const ownership = await runtime.migrationOwnership!();
    expect(ownership.migrationNamesFor('proof_notice')).toEqual(['Migration20270101T000000ProofNoticeInit']);
  });

  it('D-217 — nothing supplies `confirm`, so `--hard` cannot be taken past its refusal', async () => {
    const { runtime } = await instanceOperatorRuntime({
      deploymentRoot: emptyDeploymentRoot(),
      ormConfig: refusingConfig,
      env: {},
    });
    expect(runtime.confirm).toBeUndefined();
  });
});

describe('runInstanceOperatorCommand', () => {
  it('prints a refusal raised while resolving the manifest set as one message, and exits 65', async () => {
    const deploymentRoot = emptyDeploymentRoot();
    const moduleDir = join(deploymentRoot, 'apps', 'shop', 'modules', 'proof_notice');
    mkdirSync(moduleDir, { recursive: true });
    // A package in disguise (FR-003): refused before anything is composed.
    writeFileSync(join(moduleDir, 'package.json'), '{}\n');
    const err: string[] = [];
    // `process.exit` returns `never`; the sentinel is what stops the function
    // where a real exit would, so nothing after the refusal can run unnoticed.
    const exit = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit ${String(code)}`);
    });
    let ran = false;
    try {
      await expect(
        runInstanceOperatorCommand({
          deploymentRoot,
          ormConfig: refusingConfig,
          env: { DEPLOYMENT: 'shop' },
          err: (line) => err.push(line),
          argv: [],
          run: async () => {
            ran = true;
            return 0;
          },
        }),
      ).rejects.toThrow('exit 65');
    } finally {
      exit.mockRestore();
    }
    expect(ran).toBe(false);
    expect(err).toHaveLength(1);
    expect(err[0]).toMatch(/^\[manifest\] \[overlay\]/);
    expect(err[0]).toContain(join(moduleDir, 'package.json'));
    // A message, not an exception dump.
    expect(err[0]).not.toMatch(/\n\s+at /);
  });

  /** Run a command whose ORM configuration throws `error`, up to its exit. */
  async function runOver(error: Error): Promise<{ thrown: unknown; err: string[] }> {
    const err: string[] = [];
    const exit = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit ${String(code)}`);
    });
    try {
      const thrown: unknown = await runInstanceOperatorCommand({
        deploymentRoot: emptyDeploymentRoot(),
        ormConfig: () => Promise.reject(error),
        env: {},
        err: (line) => err.push(line),
        argv: [],
        run: async (_argv, runtime) => {
          await runtime.resources();
          return 0;
        },
      }).catch((e: unknown) => e);
      return { thrown, err };
    } finally {
      exit.mockRestore();
    }
  }

  it('prints an overlay refusal raised while opening the ORM as one message, and exits 1', async () => {
    // A malformed overlay migration is read with the ORM configuration, after the
    // manifest set resolved: the API and `migrate` print it as a sentence.
    const refusal = new OverlaySchemaError('migration-file-shape', 'proof_notice', '[overlay] not named like a migration');
    const { thrown, err } = await runOver(refusal);
    expect(thrown).toEqual(new Error('exit 1'));
    expect(err.at(-1)).toBe('[overlay] not named like a migration\n');
  });

  it('leaves any other error of the command as it was thrown', async () => {
    const defect = new Error('a defect');
    const { thrown } = await runOver(defect);
    expect(thrown).toBe(defect);
  });
});
