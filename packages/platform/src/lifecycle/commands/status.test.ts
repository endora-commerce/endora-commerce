import { defineModuleManifest } from '@endora-commerce/contracts';
import { describe, expect, it } from 'vitest';

import { migrationOwnershipOf } from '../../db/configured-migrations.js';
import { moduleMigrationsOf, runStatusCommand } from './status.js';
import { migrationCatalogueFor, type MigrationCatalogue, type OperatorRuntime } from './operator-runtime.js';

/**
 * `module:status` lists a module's migrations, each with its origin and whether
 * this database has applied it (`specs/190-overlay-full-modules/` FR-045, T091;
 * `contracts/overlay-lifecycle.md` §1).
 *
 * An overlay module's migrations are read at runtime from the deployment root,
 * not from any committed registry, so an operator who asked "did my overlay's
 * table get created?" had no command that answered. The listing is the
 * migration order's own (`registered`, with origins) narrowed to the module by
 * the ownership answer `uninstall --hard` reverts by — one population, so what
 * `status` lists is exactly what a hard uninstall would revert.
 *
 * The database is a stub: the two reads this command makes are the
 * registration rows and the migrator's executed list, and both are answered
 * here so the rendering is what is under test.
 */
const OVERLAY = 'acme_notes';
const OWN_A = 'Migration20261125T120000AcmeNotesCreateNotes';
const OWN_B = 'Migration20261126T090000AcmeNotesAddPinned';
const CORE = 'Migration20260101T000000OrganizationsInit';

const manifestFor = (id: string) =>
  defineModuleManifest({ id, name: id, description: `${id} fixture`, version: '1.0.0', dependencies: [] });

const catalogue: MigrationCatalogue = {
  registered: [
    { name: CORE, origin: 'core' },
    { name: OWN_A, origin: 'overlay' },
    { name: OWN_B, origin: 'overlay' },
  ],
  ownership: migrationOwnershipOf(
    [
      { moduleId: 'organizations', cls: { name: CORE } as never },
      { moduleId: OVERLAY, cls: { name: OWN_B } as never },
      { moduleId: OVERLAY, cls: { name: OWN_A } as never },
    ],
    ['organizations', OVERLAY],
  ),
};

function runtime(
  options: {
    catalogue?: MigrationCatalogue;
    /** Replaces the catalogue thunk outright — a counter, or one that throws. */
    migrations?: () => Promise<MigrationCatalogue>;
    executed?: string[];
    /** The migrator's executed list throws with this message. */
    executedFails?: string;
  } = {},
): {
  rt: OperatorRuntime;
  out: string[];
  err: string[];
  executedReads: () => number;
} {
  const out: string[] = [];
  const err: string[] = [];
  const executed = options.executed ?? [CORE, OWN_A];
  let reads = 0;
  const migrations =
    options.migrations ?? (options.catalogue ? () => Promise.resolve(options.catalogue!) : undefined);
  const rt: OperatorRuntime = {
    resources: () =>
      Promise.resolve({
        orm: {
          migrator: {
            getExecuted: () => {
              reads += 1;
              if (options.executedFails !== undefined) return Promise.reject(new Error(options.executedFails));
              return Promise.resolve(executed.map((name) => ({ name })));
            },
          },
        },
        em: () => ({ find: () => Promise.resolve([]) }),
        redis: {},
      } as never),
    entries: [OVERLAY, 'organizations'].map((id) => ({
      manifest: manifestFor(id),
      filePath: `/fixture/${id}/manifest.js`,
      origin: id === OVERLAY ? ('overlay' as const) : ('core' as const),
    })),
    ...(migrations ? { migrations } : {}),
    out: (line: string) => void out.push(line),
    err: (line: string) => void err.push(line),
  };
  return { rt, out, err, executedReads: () => reads };
}

describe('moduleMigrationsOf', () => {
  it('lists the module’s migrations in execution order, with origin and applied state', () => {
    expect(moduleMigrationsOf(catalogue, OVERLAY, new Set([CORE, OWN_A]))).toEqual([
      { name: OWN_A, origin: 'overlay', state: 'applied' },
      { name: OWN_B, origin: 'overlay', state: 'pending' },
    ]);
  });

  it('answers [] for a covered module that owns none, and null for one the registry cannot answer for', () => {
    const covered = { ...catalogue, ownership: migrationOwnershipOf([], ['fixture_none']) };
    expect(moduleMigrationsOf(covered, 'fixture_none', new Set())).toEqual([]);
    expect(moduleMigrationsOf(catalogue, 'unknown_module', new Set())).toBeNull();
  });
});

describe('module:status — a module’s migrations (190 T091)', () => {
  it('--json carries each row’s migrations with origin and state', async () => {
    const { rt, out } = runtime({ catalogue });
    expect(await runStatusCommand(['--json'], rt)).toBe(0);
    const { modules } = JSON.parse(out.join('')) as {
      modules: Array<{ id: string; migrations?: unknown }>;
    };
    expect(modules.find((row) => row.id === OVERLAY)?.migrations).toEqual([
      { name: OWN_A, origin: 'overlay', state: 'applied' },
      { name: OWN_B, origin: 'overlay', state: 'pending' },
    ]);
    expect(modules.find((row) => row.id === 'organizations')?.migrations).toEqual([
      { name: CORE, origin: 'core', state: 'applied' },
    ]);
  });

  it('the table for one module lists its migrations by name, origin and state', async () => {
    const { rt, out } = runtime({ catalogue });
    expect(await runStatusCommand([OVERLAY], rt)).toBe(0);
    const text = out.join('');
    expect(text).toMatch(new RegExp(`${OWN_A}\\s+overlay\\s+applied`));
    expect(text).toMatch(new RegExp(`${OWN_B}\\s+overlay\\s+pending`));
    expect(text).not.toContain(CORE);
  });

  it('says so when the module owns no migration', async () => {
    const { rt, out } = runtime({
      catalogue: { ...catalogue, ownership: migrationOwnershipOf([], [OVERLAY, 'organizations']) },
    });
    await runStatusCommand([OVERLAY], rt);
    expect(out.join('')).toContain('(no migrations)');
  });

  it('lists nothing and opens no migrator when the host supplies no catalogue', async () => {
    const { rt, out } = runtime();
    await runStatusCommand(['--json'], rt);
    const { modules } = JSON.parse(out.join('')) as { modules: Array<Record<string, unknown>> };
    expect(modules.every((row) => !('migrations' in row))).toBe(true);
  });
});

/**
 * Issue #1940 — one answer for a migration-less overlay module, whichever
 * runtime builds the catalogue. The instance applied overlay coverage and this
 * repository's backend did not, so the same module read "(no migrations)" in
 * one and "not known to this platform's migration order" in the other.
 */
describe('migrationCatalogueFor — overlay ownership coverage (#1940)', () => {
  // The order as discovery returns it when it did not see the overlay module:
  // `organizations` covered, the overlay not.
  const discovered: MigrationCatalogue = {
    registered: [{ name: CORE, origin: 'core' }],
    ownership: migrationOwnershipOf([{ moduleId: 'organizations', cls: { name: CORE } as never }], ['organizations']),
  };

  it('covers every overlay module in the resolved set, and leaves the rest of the answer alone', () => {
    const { rt } = runtime();
    const covered = migrationCatalogueFor(discovered, rt.entries);
    expect(covered.registered).toBe(discovered.registered);
    expect(covered.ownership.migrationNamesFor(OVERLAY)).toEqual([]);
    expect(covered.ownership.migrationNamesFor('organizations')).toEqual([CORE]);
    expect(covered.ownership.migrationNamesFor('not_installed_here')).toBeNull();
    expect([...covered.ownership.coveredModuleIds].sort()).toEqual([OVERLAY, 'organizations']);
  });

  it('keeps an overlay module’s own chain when the order did see it', () => {
    const { rt } = runtime();
    expect(migrationCatalogueFor(catalogue, rt.entries).ownership.migrationNamesFor(OVERLAY)).toEqual([OWN_A, OWN_B]);
  });

  it('so status says "(no migrations)" for a migration-less overlay module', async () => {
    const { rt: base } = runtime();
    const { rt, out } = runtime({ catalogue: migrationCatalogueFor(discovered, base.entries) });
    await runStatusCommand([OVERLAY], rt);
    expect(out.join('')).toContain('MIGRATIONS  (no migrations)');
    expect(out.join('')).not.toContain('not known');
  });
});

/**
 * Issue #1939 — the catalogue is built only for an output that shows it, and a
 * catalogue that cannot be read costs the migration section, never the table.
 *
 * The whole table renders no migration column (core alone owns hundreds), so
 * building the order there was discovery of every installed package and the
 * deployment's overlay schema for nothing — and a throw out of that discovery
 * replaced the module overview with a `[status]` line.
 */
describe('module:status — the migration catalogue is read only where it is shown (#1939)', () => {
  const counting = (): { thunk: () => Promise<MigrationCatalogue>; calls: () => number } => {
    let calls = 0;
    return {
      thunk: () => {
        calls += 1;
        return Promise.resolve(catalogue);
      },
      calls: () => calls,
    };
  };

  it('the whole table builds no catalogue and reads no executed list', async () => {
    const { thunk, calls } = counting();
    const { rt, out, executedReads } = runtime({ migrations: thunk });
    expect(await runStatusCommand([], rt)).toBe(0);
    expect(calls()).toBe(0);
    expect(executedReads()).toBe(0);
    expect(out.join('')).toMatch(new RegExp(`^${OVERLAY}\\s+`, 'm'));
  });

  it('a --filter on the whole table builds none either', async () => {
    const { thunk, calls } = counting();
    const { rt } = runtime({ migrations: thunk });
    await runStatusCommand(['--filter=uninstalled'], rt);
    expect(calls()).toBe(0);
  });

  it('one module by id, and --json, do build it', async () => {
    const byId = counting();
    await runStatusCommand([OVERLAY], runtime({ migrations: byId.thunk }).rt);
    expect(byId.calls()).toBe(1);
    const json = counting();
    await runStatusCommand(['--json'], runtime({ migrations: json.thunk }).rt);
    expect(json.calls()).toBe(1);
  });

  it('a catalogue that throws degrades the migration section of one module, not its row', async () => {
    const { rt, out, err } = runtime({
      migrations: () => Promise.reject(new Error('overlay discovery refused: acme_notes')),
    });
    expect(await runStatusCommand([OVERLAY], rt)).toBe(0);
    const text = out.join('');
    expect(text).toMatch(new RegExp(`^${OVERLAY}\\s+not-installed`, 'm'));
    expect(text).toContain('MIGRATIONS  (could not be read: overlay discovery refused: acme_notes)');
    expect(err.join('')).toContain('[migrations] overlay discovery refused: acme_notes');
    expect(err.join('')).not.toContain('[status]');
  });

  it('an executed list that throws degrades the same way', async () => {
    const { rt, out } = runtime({ catalogue, executedFails: 'relation "mikro_orm_migrations" does not exist' });
    expect(await runStatusCommand([OVERLAY], rt)).toBe(0);
    expect(out.join('')).toContain(
      'MIGRATIONS  (could not be read: relation "mikro_orm_migrations" does not exist)',
    );
  });

  it('--json keeps every row and leaves `migrations` off them when the catalogue throws', async () => {
    const { rt, out, err } = runtime({ migrations: () => Promise.reject(new Error('boom')) });
    expect(await runStatusCommand(['--json'], rt)).toBe(0);
    const { modules } = JSON.parse(out.join('')) as { modules: Array<Record<string, unknown>> };
    expect(modules.map((row) => row['id']).sort()).toEqual([OVERLAY, 'organizations']);
    expect(modules.every((row) => !('migrations' in row))).toBe(true);
    expect(err.join('')).toContain('[migrations] boom');
  });
});
