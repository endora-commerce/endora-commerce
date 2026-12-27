import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { EntityManager } from '@mikro-orm/core';
import { EventBus } from '../../events/index.js';
import { createRootContainer } from '../container.js';
import { createModuleContext, createModuleRegistrationSink } from '../module-context.js';
import { EntityExtensionInvalidError, EntityExtensionLoaderOutputError } from '../entity-extensions/errors.js';
import type { EntityExtensionLoaderEntry } from '../entity-extensions/loaders.js';
import { EntityExtensionLoaderRegistry } from '../entity-extensions/registry.js';
import { asFunction, asValue } from 'awilix';
import { runWithTenantContext, runWithoutTenantContext } from '../../tenancy/tenant-context.js';
import { containerPermissionChecker } from '../forms/permissions.js';
import { defineColumnExtension } from './define.js';
import { actorMayReadExtension, createSchemaExtensionReads } from './reads.js';
import type { ColumnExtension } from './types.js';

/**
 * `specs/193-admin-form-extensions/` T035 (FR-015, D-300.1) — a side-table
 * loader that opts in with `adminReads: true` is served on the host's admin
 * `?extensions=<moduleId>` read beside D2's columns (187 R-17 rules 1 and 2):
 * consulted only when it opts in and its module is present, once per module per
 * response, and refused at registration when the same module also serves D2
 * columns under that key on that host (`loader-and-columns-on-one-host`).
 *
 * The D2 column path itself needs a database and stays in
 * `backend/test/integration/db/schema-extension-reads.test.ts`; nothing here
 * declares an `adminReads` column on a module whose loader is read.
 */

const HOST_TABLE = 'organizations';
const HOST_ENTITY = 'organizations.Organization';
const em = { marker: 'the route’s em' } as unknown as EntityManager;
const log = { info: () => {}, warn: () => {}, error: () => {} };

interface Call {
  readonly moduleId: string;
  readonly ids: readonly string[];
  readonly em: EntityManager;
}

const records = [{ id: 'a' }, { id: 'b' }, { id: 'c' }] as const;

function loaderFor(
  moduleId: string,
  calls: Call[],
  options: { adminReads?: boolean; values?: Record<string, unknown>; schema?: z.ZodType } = {},
): EntityExtensionLoaderEntry<unknown> {
  return {
    host: HOST_ENTITY,
    ...(options.adminReads === undefined ? {} : { adminReads: options.adminReads }),
    schema: options.schema ?? z.object({ ref: z.string() }),
    load: async (ids, ctx) => {
      calls.push({ moduleId, ids: [...ids], em: ctx.em });
      // `b` has no side row: a loader resolves only ids that have a value.
      const values = options.values ?? { a: { ref: `${moduleId}:a` }, c: { ref: `${moduleId}:c` } };
      return new Map(Object.entries(values));
    },
  };
}

function registryWith(
  modules: readonly string[],
  options: { columns?: readonly ColumnExtension[] } = {},
): EntityExtensionLoaderRegistry {
  return new EntityExtensionLoaderRegistry({
    declarations: modules.map((moduleId) => ({ moduleId, entity: HOST_ENTITY, table: `${moduleId}_refs` })),
    ...(options.columns === undefined ? {} : { columnExtensions: () => options.columns! }),
  });
}

function setup(
  entries: Record<string, { adminReads?: boolean; values?: Record<string, unknown>; schema?: z.ZodType }>,
  present?: string[],
) {
  const calls: Call[] = [];
  const modules = Object.keys(entries);
  const registry = registryWith(modules);
  for (const moduleId of modules) registry.register(moduleId, [loaderFor(moduleId, calls, entries[moduleId])]);
  registry.seal();
  const on = new Set(present ?? modules);
  const reads = createSchemaExtensionReads({
    permissionChecker: () => undefined,
    declarations: () => [],
    state: { isPresent: (moduleId) => on.has(moduleId) },
    loaders: registry,
  });
  return { reads, calls };
}

function refusal(run: () => void): EntityExtensionInvalidError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(EntityExtensionInvalidError);
    return error as EntityExtensionInvalidError;
  }
  throw new Error('expected a refusal');
}

describe('schemaExtensionReads over adminReads loaders (FR-015)', () => {
  it('consults an adminReads loader and answers its value under the module key, null where none', async () => {
    const { reads, calls } = setup({ acme_links: { adminReads: true } });
    const out = await reads.attach(em, HOST_TABLE, records, ['acme_links']);
    expect(Object.fromEntries(out)).toEqual({
      a: { acme_links: { ref: 'acme_links:a' } },
      b: { acme_links: null },
      c: { acme_links: { ref: 'acme_links:c' } },
    });
    expect(calls).toEqual([{ moduleId: 'acme_links', ids: ['a', 'b', 'c'], em }]);
  });

  it('omits a loader without adminReads, and never calls it', async () => {
    const { reads, calls } = setup({ acme_links: {}, acme_crm: { adminReads: false } });
    const out = await reads.attach(em, HOST_TABLE, records, ['acme_links', 'acme_crm']);
    expect(out.size).toBe(0);
    expect(calls).toEqual([]);
  });

  it('omits a switched-off module, and never calls its loader', async () => {
    const { reads, calls } = setup({ acme_links: { adminReads: true }, acme_crm: { adminReads: true } }, ['acme_crm']);
    const out = await reads.attach(em, HOST_TABLE, records, ['acme_links', 'acme_crm']);
    expect(Object.keys(out.get('a')!)).toEqual(['acme_crm']);
    expect(calls.map((call) => call.moduleId)).toEqual(['acme_crm']);
  });

  it('omits a module no loader and no column serves — no error, as D2 does', async () => {
    const { reads, calls } = setup({ acme_links: { adminReads: true } });
    const out = await reads.attach(em, HOST_TABLE, records, ['acme_unknown']);
    expect(out.size).toBe(0);
    expect(calls).toEqual([]);
  });

  it('calls each loader once per response, whatever the number of records or repeats of the module', async () => {
    const { reads, calls } = setup({ acme_links: { adminReads: true }, acme_crm: { adminReads: true } });
    await reads.attach(em, HOST_TABLE, records, ['acme_links', 'acme_crm', 'acme_links']);
    expect(calls.map((call) => call.moduleId)).toEqual(['acme_links', 'acme_crm']);
    expect(calls.every((call) => call.ids.length === 3)).toBe(true);
  });

  it('does not call a loader for no records or no request', async () => {
    const { reads, calls } = setup({ acme_links: { adminReads: true } });
    expect((await reads.attach(em, HOST_TABLE, [], ['acme_links'])).size).toBe(0);
    expect((await reads.attach(em, HOST_TABLE, records, [])).size).toBe(0);
    expect(calls).toEqual([]);
  });

  it('only reads the loader registered for the requested host', async () => {
    const { reads, calls } = setup({ acme_links: { adminReads: true } });
    expect((await reads.attach(em, 'projects', records, ['acme_links'])).size).toBe(0);
    expect(calls).toEqual([]);
  });

  it('parses every value with the loader’s schema and refuses one it does not admit, naming the module', async () => {
    const { reads } = setup({ acme_links: { adminReads: true, values: { a: { ref: 42 } } } });
    await expect(reads.attach(em, HOST_TABLE, records, ['acme_links'])).rejects.toBeInstanceOf(
      EntityExtensionLoaderOutputError,
    );
    await expect(reads.attach(em, HOST_TABLE, records, ['acme_links'])).rejects.toThrow(/acme_links/);
  });

  it('refuses a value its schema admits but that is neither an object keyed by field nor null (D-300.24)', async () => {
    for (const value of [['a', 'b'], 'plain', 42, true]) {
      const { reads } = setup({ acme_links: { adminReads: true, schema: z.unknown(), values: { a: value } } });
      const failure = await reads.attach(em, HOST_TABLE, records, ['acme_links']).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(EntityExtensionLoaderOutputError);
      expect((failure as Error).message).toMatch(/object keyed by field, or null/);
      expect((failure as Error).message).toContain('acme_links');
    }
  });

  it('answers a nested Date as its ISO string, in an object and in an array', async () => {
    const at = new Date('2026-11-30T08:00:00.000Z');
    const { reads } = setup({
      acme_links: { adminReads: true, schema: z.unknown(), values: { a: { seenAt: at, history: [{ at }] } } },
    });
    const out = await reads.attach(em, HOST_TABLE, records, ['acme_links']);
    expect(out.get('a')).toEqual({
      acme_links: { seenAt: '2026-11-30T08:00:00.000Z', history: [{ at: '2026-11-30T08:00:00.000Z' }] },
    });
  });

  it('refuses a nested class instance that is not a Date, rather than flattening it to {} (#2035)', async () => {
    class Money {
      constructor(readonly amount: number) {}
    }
    const nested: Array<[string, Record<string, unknown>]> = [
      ['a Map', { tags: new Map([['vip', true]]) }],
      ['a Set', { tags: new Set(['vip']) }],
      ['a class instance', { limit: new Money(100) }],
      ['a Map inside an array', { rows: [{ tags: new Map() }] }],
    ];
    for (const [what, value] of nested) {
      const { reads } = setup({ acme_links: { adminReads: true, schema: z.unknown(), values: { a: value } } });
      const failure = await reads.attach(em, HOST_TABLE, records, ['acme_links']).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure, what).toBeInstanceOf(EntityExtensionLoaderOutputError);
      expect((failure as Error).message, what).toContain('acme_links');
      expect((failure as Error).message, what).toMatch(/for id "a"/);
    }
  });

  it('admits a parsed null from the loader as the record’s value (D-300.24)', async () => {
    const { reads } = setup({ acme_links: { adminReads: true, schema: z.object({ ref: z.string() }).nullable(), values: { a: null } } });
    const out = await reads.attach(em, HOST_TABLE, records, ['acme_links']);
    expect(out.get('a')).toEqual({ acme_links: null });
  });

  it('ignores a value for an id the route did not hand it', async () => {
    const { reads } = setup({ acme_links: { adminReads: true, values: { a: { ref: 'x' }, z: { ref: 'y' } } } });
    const out = await reads.attach(em, HOST_TABLE, records, ['acme_links']);
    expect(out.has('z')).toBe(false);
  });

  it('without a loader registry behaves as before: a loader-only module is omitted', async () => {
    const reads = createSchemaExtensionReads({ permissionChecker: () => undefined, declarations: () => [], state: { isPresent: () => true } });
    expect((await reads.attach(em, HOST_TABLE, records, ['acme_links'])).size).toBe(0);
  });
});

describe('loader-and-columns-on-one-host (FR-015)', () => {
  const columns = (adminReads: boolean): ColumnExtension =>
    defineColumnExtension({ host: 'organizations', module: 'acme_links', columns: { erpCode: { type: 'text', nullable: true } }, adminReads });

  it('refuses an adminReads loader from a module that serves D2 columns on the same host, naming both', () => {
    const registry = registryWith(['acme_links'], { columns: [columns(true)] });
    const error = refusal(() => registry.register('acme_links', [loaderFor('acme_links', [], { adminReads: true })]));
    expect(error.rule).toBe('loader-and-columns-on-one-host');
    expect(error.moduleId).toBe('acme_links');
    expect(error.entity).toBe(HOST_ENTITY);
    expect(error.message).toContain('extensions.acme_links');
    expect(registry.loaderFor('acme_links', HOST_ENTITY)).toBeUndefined();
  });

  it('accepts the pair when only one of them is on the admin wire', () => {
    const quietColumns = registryWith(['acme_links'], { columns: [columns(false)] });
    quietColumns.register('acme_links', [loaderFor('acme_links', [], { adminReads: true })]);
    expect(quietColumns.loaderFor('acme_links', HOST_ENTITY)?.adminReads).toBe(true);

    const quietLoader = registryWith(['acme_links'], { columns: [columns(true)] });
    quietLoader.register('acme_links', [loaderFor('acme_links', [])]);
    expect(quietLoader.loaderFor('acme_links', HOST_ENTITY)?.adminReads).toBe(false);
  });

  it('accepts columns of one module beside another module’s loader on the same host', () => {
    const registry = registryWith(['acme_crm'], { columns: [columns(true)] });
    registry.register('acme_crm', [loaderFor('acme_crm', [], { adminReads: true })]);
    expect(registry.loaderFor('acme_crm', HOST_ENTITY)?.adminReads).toBe(true);
  });
});

/**
 * Issue #2078 — a module whose admin reads name a `readPermission` is served
 * only to an actor who holds it. Otherwise its key is omitted, as for a module
 * that is off, and the rest of the record still reads.
 */
describe('readPermission on admin reads (#2078)', () => {
  const PERMISSIONS = { permissionsByModule: { acme_links: ['acme_links:read'] }, moduleDependencies: {} };

  function guardedSetup(holds: ReadonlySet<string>) {
    const calls: Call[] = [];
    const registry = new EntityExtensionLoaderRegistry({
      declarations: ['acme_links', 'acme_crm'].map((moduleId) => ({ moduleId, entity: HOST_ENTITY, table: `${moduleId}_refs` })),
      permissions: PERMISSIONS,
    });
    registry.register('acme_links', [{ ...loaderFor('acme_links', calls, { adminReads: true }), readPermission: 'acme_links:read' }]);
    registry.register('acme_crm', [loaderFor('acme_crm', calls, { adminReads: true })]);
    registry.seal();
    const asked: string[] = [];
    const reads = createSchemaExtensionReads({
      permissionChecker: () => undefined,
      declarations: () => [],
      state: { isPresent: () => true },
      loaders: registry,
      mayRead: async (permission) => {
        asked.push(permission);
        return holds.has(permission);
      },
    });
    return { reads, calls, asked };
  }

  it('serves a guarded loader to an actor who holds its permission', async () => {
    const { reads, calls, asked } = guardedSetup(new Set(['acme_links:read']));
    const out = await reads.attach(em, HOST_TABLE, records, ['acme_links', 'acme_crm']);
    expect(out.get('a')).toEqual({ acme_links: { ref: 'acme_links:a' }, acme_crm: { ref: 'acme_crm:a' } });
    expect(asked).toEqual(['acme_links:read']);
    expect(calls.map((call) => call.moduleId)).toEqual(['acme_links', 'acme_crm']);
  });

  it('omits the guarded module’s key for an actor who lacks it, never calls its loader, and serves the rest', async () => {
    const { reads, calls } = guardedSetup(new Set());
    const out = await reads.attach(em, HOST_TABLE, records, ['acme_links', 'acme_crm']);
    expect(out.get('a')).toEqual({ acme_crm: { ref: 'acme_crm:a' } });
    expect(out.get('b')).toEqual({ acme_crm: null });
    expect(calls.map((call) => call.moduleId)).toEqual(['acme_crm']);
  });

  it('asks the permission once per response, and not at all for a module that is off', async () => {
    const { reads, asked } = guardedSetup(new Set(['acme_links:read']));
    await reads.attach(em, HOST_TABLE, records, ['acme_links', 'acme_links']);
    expect(asked).toEqual(['acme_links:read']);

    const calls: Call[] = [];
    const registry = new EntityExtensionLoaderRegistry({
      declarations: [{ moduleId: 'acme_links', entity: HOST_ENTITY, table: 'acme_links_refs' }],
      permissions: PERMISSIONS,
    });
    registry.register('acme_links', [{ ...loaderFor('acme_links', calls, { adminReads: true }), readPermission: 'acme_links:read' }]);
    const off: string[] = [];
    const reads2 = createSchemaExtensionReads({
      permissionChecker: () => undefined,
      declarations: () => [],
      state: { isPresent: () => false },
      loaders: registry,
      mayRead: async (permission) => {
        off.push(permission);
        return true;
      },
    });
    expect((await reads2.attach(em, HOST_TABLE, records, ['acme_links'])).size).toBe(0);
    expect(off).toEqual([]);
  });

  it('omits a guarded D2 column declaration for an actor who lacks it, without a query', async () => {
    const columns = defineColumnExtension({
      host: 'organizations',
      module: 'acme_erp',
      adminReads: true,
      readPermission: 'acme_erp:read',
      columns: { erpCode: { type: 'text', nullable: true } },
    });
    // The route's em is a marker: any query on it would throw.
    const reads = createSchemaExtensionReads({
      permissionChecker: () => undefined,
      declarations: () => [columns],
      state: { isPresent: () => true },
      mayRead: async () => false,
    });
    expect((await reads.attach(em, HOST_TABLE, records, ['acme_erp'])).size).toBe(0);
  });

  it('by default asks the ambient actor: closed outside any request, the system actor exempt', async () => {
    const { reads, calls } = (() => {
      const calls: Call[] = [];
      const registry = new EntityExtensionLoaderRegistry({
        declarations: [{ moduleId: 'acme_links', entity: HOST_ENTITY, table: 'acme_links_refs' }],
        permissions: PERMISSIONS,
      });
      registry.register('acme_links', [{ ...loaderFor('acme_links', calls, { adminReads: true }), readPermission: 'acme_links:read' }]);
      return { reads: createSchemaExtensionReads({ permissionChecker: () => undefined, declarations: () => [], state: { isPresent: () => true }, loaders: registry }), calls };
    })();
    // Outside any request: no actor to ask, so closed.
    expect((await runWithoutTenantContext(() => reads.attach(em, HOST_TABLE, records, ['acme_links']))).size).toBe(0);
    expect(calls).toEqual([]);
    // The system actor (this package's default test scope) is exempt, as from a writePermission.
    expect((await reads.attach(em, HOST_TABLE, records, ['acme_links'])).get('a')).toEqual({ acme_links: { ref: 'acme_links:a' } });
  });
});

describe('the composition’s permission checker (#2078)', () => {
  it('asks the checker the root passes, not the ambient scope', async () => {
    const asked: string[] = [];
    const registry = new EntityExtensionLoaderRegistry({
      declarations: [{ moduleId: 'acme_links', entity: HOST_ENTITY, table: 'acme_links_refs' }],
      permissions: { permissionsByModule: { acme_links: ['acme_links:read'] }, moduleDependencies: {} },
    });
    registry.register('acme_links', [{ ...loaderFor('acme_links', [], { adminReads: true }), readPermission: 'acme_links:read' }]);
    const reads = createSchemaExtensionReads({
      declarations: () => [],
      state: { isPresent: () => true },
      loaders: registry,
      permissionChecker: () => ({ hasPermission: async (id: string, permission: string) => (asked.push(`${id}:${permission}`), true) }) as never,
    });
    const admin = { mode: 'all', actor: { kind: 'admin', id: 'u1' } } as never;
    const out = await runWithTenantContext(admin, () => reads.attach(em, HOST_TABLE, records, ['acme_links']));
    expect(out.get('a')).toEqual({ acme_links: { ref: 'acme_links:a' } });
    expect(asked).toEqual(['u1:acme_links:read']);
  });

  it('refuses to be built without one, naming what to pass (#2202)', () => {
    const deps = { declarations: () => [], state: { isPresent: () => true } };
    expect(() => createSchemaExtensionReads(deps as never)).toThrow(/without a permissionChecker.*containerPermissionChecker/su);
  });

  it('containerPermissionChecker resolves admin_roles’ checker from the container, and undefined when it cannot', () => {
    const checker = { hasPermission: async () => true };
    const container = createRootContainer();
    expect(containerPermissionChecker(container)()).toBeUndefined();
    container.register({ permissionService: asValue(checker) } as never);
    expect(containerPermissionChecker(container)()).toBe(checker);
    const gated = createRootContainer();
    gated.register({
      permissionService: asFunction(() => {
        throw new Error('admin_roles is off');
      }),
    } as never);
    expect(containerPermissionChecker(gated)()).toBeUndefined();
  });
});

describe('actorMayReadExtension (#2078)', () => {
  const holder = { hasPermission: async (_id: string, permission: string) => permission === 'acme_links:read' } as never;
  const context = (actor: { kind: 'admin' | 'system' | 'api_key' | 'customer'; id?: string }, impersonation?: object) =>
    ({ mode: 'all', actor, ...(impersonation === undefined ? {} : { impersonation }) }) as never;

  it('asks an administrator’s permissions through the checker', async () => {
    const admin = context({ kind: 'admin', id: 'u1' });
    expect(await actorMayReadExtension('acme_links:read', { context: () => admin, checker: () => holder })).toBe(true);
    expect(await actorMayReadExtension('acme_other:read', { context: () => admin, checker: () => holder })).toBe(false);
    // No checker (admin_roles absent or off): closed.
    expect(await actorMayReadExtension('acme_links:read', { context: () => admin, checker: () => undefined })).toBe(false);
  });

  it('asks the real administrator of an impersonation', async () => {
    const asked: string[] = [];
    const checker = { hasPermission: async (id: string) => (asked.push(id), true) } as never;
    const impersonating = context({ kind: 'customer', id: 'c1' }, { realAdminUserId: 'u9', impersonatedCustomerAccountId: 'c1' });
    expect(await actorMayReadExtension('acme_links:read', { context: () => impersonating, checker: () => checker })).toBe(true);
    expect(asked).toEqual(['u9']);
  });

  it('exempts the system actor, refuses a bound API key, and refuses with no ambient context', async () => {
    expect(await actorMayReadExtension('acme_links:read', { context: () => context({ kind: 'system' }), checker: () => undefined })).toBe(true);
    expect(await actorMayReadExtension('acme_links:read', { context: () => context({ kind: 'api_key', id: 'k1' }), checker: () => holder })).toBe(false);
    expect(await actorMayReadExtension('acme_links:read', { context: () => undefined, checker: () => holder })).toBe(false);
  });
});

/**
 * Issue #2112 — an admin read is served to the system actor and to
 * administrators (who are still asked for the permission); every other actor
 * kind is refused, rather than let through for not being an admin or a key.
 */
describe('actorMayReadExtension allows only the system actor and administrators (#2112)', () => {
  const everything = { hasPermission: async () => true } as never;
  const context = (actor: { kind: string; id?: string }, impersonation?: object) =>
    ({ mode: 'all', actor, ...(impersonation === undefined ? {} : { impersonation }) }) as never;
  const mayRead = (tenant: unknown) =>
    actorMayReadExtension('acme_links:read', { context: () => tenant as never, checker: () => everything });

  it('serves the system actor, with no checker to ask', async () => {
    expect(await actorMayReadExtension('acme_links:read', { context: () => context({ kind: 'system' }), checker: () => undefined })).toBe(true);
  });

  it('serves an administrator who holds the permission', async () => {
    expect(await mayRead(context({ kind: 'admin', id: 'u1' }))).toBe(true);
  });

  it('serves the real administrator of an impersonation who holds the permission', async () => {
    expect(await mayRead(context({ kind: 'customer', id: 'c1' }, { realAdminUserId: 'u9', impersonatedCustomerAccountId: 'c1' }))).toBe(true);
  });

  it('refuses a customer acting for themselves, whatever a checker would answer', async () => {
    expect(await mayRead(context({ kind: 'customer', id: 'c1' }))).toBe(false);
  });

  it('refuses a bound API key, whatever a checker would answer', async () => {
    expect(await mayRead(context({ kind: 'api_key', id: 'k1' }))).toBe(false);
  });

  it('refuses an admin actor that carries no admin user id', async () => {
    expect(await mayRead(context({ kind: 'admin' }))).toBe(false);
  });

  it('refuses an actor kind it does not know', async () => {
    expect(await mayRead(context({ kind: 'partner', id: 'p1' }))).toBe(false);
  });
});

describe('ModuleContext.entityExtensionLoaders carries adminReads (FR-015)', () => {
  it('passes the opt-in through to the registry, and absent reads as false', () => {
    const registry = registryWith(['acme_links', 'acme_crm']);
    const contextFor = (id: string) =>
      createModuleContext({
        module: { id, version: '1.0.0' },
        container: createRootContainer(),
        eventBus: new EventBus(),
        sink: createModuleRegistrationSink(),
        log,
        entityExtensionLoaderRegistry: registry,
      });
    contextFor('acme_links').entityExtensionLoaders([loaderFor('acme_links', [], { adminReads: true })]);
    contextFor('acme_crm').entityExtensionLoaders([loaderFor('acme_crm', [])]);
    expect(registry.loaderFor('acme_links', HOST_ENTITY)?.adminReads).toBe(true);
    expect(registry.loaderFor('acme_crm', HOST_ENTITY)?.adminReads).toBe(false);
  });

  it('passes readPermission through to the registry (#2078)', () => {
    const registry = registryWith(['acme_links']);
    createModuleContext({
      module: { id: 'acme_links', version: '1.0.0' },
      container: createRootContainer(),
      eventBus: new EventBus(),
      sink: createModuleRegistrationSink(),
      log,
      entityExtensionLoaderRegistry: registry,
    }).entityExtensionLoaders([{ ...loaderFor('acme_links', [], { adminReads: true }), readPermission: 'acme_links:read' }]);
    expect(registry.loaderFor('acme_links', HOST_ENTITY)?.readPermission).toBe('acme_links:read');
  });
});
