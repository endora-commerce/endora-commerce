/**
 * An instance's own test run can load `backend/test/entities.generated.ts` when an
 * overlay module owns a table (issue #1943).
 *
 * The index imports the overlay's `backend.ts` from source, so vitest has to lower
 * its legacy decorators, and takes the instruction from the nearest `tsconfig.json`
 * above the file: the instance's root one. This runs a real vitest, in a process of
 * its own and with no configuration, over a tree made of what `endora new instance`,
 * `endora new module --entities` and `endora generate` write.
 *
 * It is here rather than in `packages/cli`, whose package depends on neither
 * MikroORM nor the platform. No services: it runs in `test:unit:fast`.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import {
  collectOverlayEntityIndexEntries,
  emitEntityIndex,
  entityIndexOutputPathIn,
} from '../../../../packages/cli/src/lib/entity-index-artefact.js';
import { planInstance } from '../../../../packages/cli/src/new-instance/template.js';
import { runNewModule } from '../../../../packages/cli/src/new-module/index.js';

const BACKEND_MODULES = fileURLToPath(new URL('../../../node_modules/', import.meta.url));
const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, 'utf8');
}

/** The instance as scaffolded, with one overlay module that owns a table, its index and a test. */
async function instanceWithOverlayEntity(): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), 'instance-tests-'));
  scratch.push(root);
  const plan = planInstance({
    name: 'acme',
    deployment: 'acme',
    scope: '@endora-commerce/',
    platformVersion: '0.0.0',
    contractsVersion: '0.0.0',
    enginesNode: '>=22.22.2',
    packageManager: 'pnpm@9.15.0',
    modules: [],
    adminShellVersion: null,
    adminKitVersion: null,
    adminRanges: new Map(),
    adminPeers: new Map(),
    cliVersion: '0.0.0',
    docsRanges: new Map(),
    declaredRanges: new Map([['typescript', '*']]),
    registry: null,
    npmrc: null,
    topology: 'single-host',
    declared: [],
    existingEnv: '',
    generated: new Map(),
  });
  for (const file of plan.files) write(join(root, file.path), file.content);
  for (const name of [
    '@endora-commerce/contracts',
    '@endora-commerce/platform',
    '@mikro-orm/core',
    '@mikro-orm/decorators',
    'vitest',
  ]) {
    mkdirSync(dirname(join(root, 'node_modules', name)), { recursive: true });
    symlinkSync(join(BACKEND_MODULES, name), join(root, 'node_modules', name), 'dir');
  }

  // What a scaffolded module depends on. The command reads that they are installed, and
  // counts no package linked in from outside the instance.
  for (const id of ['auth', 'settings']) {
    write(
      join(root, `node_modules/@endora-commerce/mod-${id}/package.json`),
      JSON.stringify({
        name: `@endora-commerce/mod-${id}`,
        version: '0.0.0',
        endora: { type: 'module', id },
        exports: { '.': './dist/manifest.js', './backend': './dist/backend/index.js' },
      }),
    );
  }

  await runNewModule({
    id: 'shop_notes',
    name: 'Shop notes',
    description: 'Notes of the shop.',
    entities: true,
    cwd: root,
  });
  const index = entityIndexOutputPathIn(root);
  write(index, emitEntityIndex(collectOverlayEntityIndexEntries(root, 'acme', index)));
  write(
    join(root, 'backend/test/overlay-entity.test.ts'),
    `import { expect, it } from 'vitest';
import { installedModuleEntities } from './entities.generated.js';

it('holds the overlay entity', () => {
  expect(installedModuleEntities['shop_notes']?.map((entity) => entity.name)).toEqual(['ShopNotesItem']);
});
`,
  );
  return root;
}

function runVitest(root: string): { readonly status: number | null; readonly output: string } {
  // The outer run's own variables would tell the inner vitest that it is a worker of it.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith('VITEST') && name !== 'NODE_OPTIONS'),
  );
  const child = spawnSync(process.execPath, [join(BACKEND_MODULES, 'vitest/vitest.mjs'), 'run', 'backend/test'], {
    cwd: root,
    env: { ...env, NO_COLOR: '1' },
    encoding: 'utf8',
  });
  return { status: child.status, output: `${child.stdout}${child.stderr}` };
}

describe('a scaffolded instance whose overlay module owns a table', () => {
  it('loads the test entity index under vitest', { timeout: 90_000 }, async () => {
    const run = runVitest(await instanceWithOverlayEntity());
    expect(run.output).toContain('1 passed');
    expect(run.status).toBe(0);
  });

  // The control: what makes the test above pass is the root `tsconfig.json`, not vitest.
  it('does not without `experimentalDecorators` in the root tsconfig.json', { timeout: 90_000 }, async () => {
    const root = await instanceWithOverlayEntity();
    const config = join(root, 'tsconfig.json');
    const text = readFileSync(config, 'utf8');
    const without = text.replace(/^\s*"experimentalDecorators": true,\n/m, '');
    expect(without).not.toBe(text);
    writeFileSync(config, without, 'utf8');

    const run = runVitest(root);
    expect(run.status).not.toBe(0);
    expect(run.output).toContain('entity.ts');
  });
});
