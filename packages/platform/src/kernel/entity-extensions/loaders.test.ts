import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { EventBus } from '../../events/index.js';
import { composeModules } from '../compose.js';
import { createRootContainer } from '../container.js';
import { createModuleContext, createModuleRegistrationSink } from '../module-context.js';
import { defineColumnExtension } from '../schema-extensions/define.js';
import { SchemaExtensionInvalidError } from '../schema-extensions/errors.js';
import { recordedSchemaExtensions, schemaExtensionContextRecorded } from '../schema-extensions/registry.js';
import { EntityExtensionInvalidError } from './errors.js';
import type { EntityExtensionLoaderEntry } from './loaders.js';
import {
  EntityExtensionLoaderRegistry,
  entityExtensionDeclarationsFrom,
  entityExtensionPermissionsFrom,
} from './registry.js';

/**
 * `specs/187-side-table-extensions/` T033 (FR-053) — the loader registry and
 * `ctx.entityExtensionLoaders`, `contracts/extension-attributes-read-ports.md`
 * §2: L1 `loader-without-extension`, L2 `duplicate-loader`, L3
 * `registration-after-seal`, and attribution to the registering module.
 */

const log = { info: () => {}, warn: () => {}, error: () => {} };

const DECLARATIONS = entityExtensionDeclarationsFrom([
  { id: 'organizations' },
  {
    id: 'acme_links',
    extends: [
      { entity: 'organizations.Organization', table: 'acme_links_organization_refs' },
      { entity: 'orders.Order', table: 'acme_links_order_notes' },
    ],
  },
]);

function loader(host: string, calls?: string[][]): EntityExtensionLoaderEntry<{ ref: string }> {
  return {
    host,
    schema: z.object({ ref: z.string() }),
    load: async (ids) => {
      calls?.push([...ids]);
      return new Map(ids.map((id) => [id, { ref: `R-${id}` }]));
    },
  };
}

function thrown(run: () => void): EntityExtensionInvalidError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(EntityExtensionInvalidError);
    return error as EntityExtensionInvalidError;
  }
  throw new Error('expected a refusal');
}

describe('entityExtensionDeclarationsFrom', () => {
  it('reads every manifest’s extends, attributed to the manifest’s id', () => {
    expect(DECLARATIONS).toEqual([
      { moduleId: 'acme_links', entity: 'organizations.Organization', table: 'acme_links_organization_refs' },
      { moduleId: 'acme_links', entity: 'orders.Order', table: 'acme_links_order_notes' },
    ]);
  });
});

describe('EntityExtensionLoaderRegistry (§2)', () => {
  it('registers one loader per declared host, attributed to the module', () => {
    const registry = new EntityExtensionLoaderRegistry({ declarations: DECLARATIONS });
    const entry = loader('organizations.Organization');
    registry.register('acme_links', [entry]);
    registry.seal();
    const found = registry.loaderFor('acme_links', 'organizations.Organization');
    expect(found?.moduleId).toBe('acme_links');
    expect(found?.load).toBe(entry.load);
    expect(registry.loaderFor('acme_links', 'orders.Order')).toBeUndefined();
    expect(registry.loaderFor('other', 'organizations.Organization')).toBeUndefined();
  });

  it('L1 — refuses a loader on a host the module’s manifest does not extend', () => {
    const registry = new EntityExtensionLoaderRegistry({ declarations: DECLARATIONS });
    const error = thrown(() => registry.register('acme_links', [loader('projects.Project')]));
    expect(error.rule).toBe('loader-without-extension');
    expect(error.moduleId).toBe('acme_links');
    expect(error.entity).toBe('projects.Project');
    expect(error.message).toContain('extends');
    // A module that declares nothing has nothing to load.
    expect(thrown(() => registry.register('organizations', [loader('orders.Order')])).rule).toBe(
      'loader-without-extension',
    );
  });

  it('L2 — refuses a second loader for the same module and host, in one call or two', () => {
    const once = new EntityExtensionLoaderRegistry({ declarations: DECLARATIONS });
    expect(
      thrown(() =>
        once.register('acme_links', [loader('organizations.Organization'), loader('organizations.Organization')]),
      ).rule,
    ).toBe('duplicate-loader');
    const twice = new EntityExtensionLoaderRegistry({ declarations: DECLARATIONS });
    twice.register('acme_links', [loader('organizations.Organization')]);
    const error = thrown(() => twice.register('acme_links', [loader('organizations.Organization')]));
    expect(error.rule).toBe('duplicate-loader');
    expect(error.table).toBe('acme_links_organization_refs');
  });

  it('L3 — refuses a registration after the composition sealed the registry', () => {
    const registry = new EntityExtensionLoaderRegistry({ declarations: DECLARATIONS });
    registry.seal();
    expect(registry.isSealed).toBe(true);
    expect(thrown(() => registry.register('acme_links', [loader('orders.Order')])).rule).toBe(
      'registration-after-seal',
    );
  });
});

/**
 * Issue #2078 — a loader that serves the host's admin read may name the
 * permission that read needs (`readPermission`). Registration refuses one
 * without `adminReads`; the seal refuses a code that neither the module nor a
 * module it depends on declares, for a loader and for a D2 column declaration.
 */
describe('readPermission (#2078)', () => {
  const PERMISSIONS = entityExtensionPermissionsFrom([
    { id: 'organizations', permissions: [{ code: 'organizations:read' }] },
    { id: 'acme_core', permissions: [{ code: 'acme_core:read' }] },
    { id: 'acme_links', dependencies: ['acme_core'], permissions: [{ code: 'acme_links:read' }] },
    { id: 'acme_other', permissions: [{ code: 'acme_other:read' }] },
  ]);
  const guarded = (readPermission: string, adminReads = true): EntityExtensionLoaderEntry<unknown> => ({
    ...loader('organizations.Organization'),
    adminReads,
    readPermission,
  });
  const sealRefusal = (registry: EntityExtensionLoaderRegistry): Error => {
    try {
      registry.seal();
    } catch (error) {
      return error as Error;
    }
    throw new Error('expected a refusal');
  };

  it('derives each module’s own codes and its transitive dependencies', () => {
    expect(PERMISSIONS.permissionsByModule['acme_links']).toEqual(['acme_links:read']);
    expect(PERMISSIONS.moduleDependencies['acme_links']).toEqual(['acme_core']);
  });

  it('keeps the code on the registered loader', () => {
    const registry = new EntityExtensionLoaderRegistry({ declarations: DECLARATIONS, permissions: PERMISSIONS });
    registry.register('acme_links', [guarded('acme_links:read')]);
    registry.seal();
    expect(registry.loaderFor('acme_links', 'organizations.Organization')?.readPermission).toBe('acme_links:read');
  });

  it('refuses a readPermission on a loader that does not opt into admin reads, at registration', () => {
    const registry = new EntityExtensionLoaderRegistry({ declarations: DECLARATIONS, permissions: PERMISSIONS });
    const error = thrown(() => registry.register('acme_links', [guarded('acme_links:read', false)]));
    expect(error.rule).toBe('read-permission-without-admin-reads');
    expect(error.message).toContain('adminReads');
  });

  it('seals a code of the module’s own or of a module it depends on', () => {
    for (const code of ['acme_links:read', 'acme_core:read']) {
      const registry = new EntityExtensionLoaderRegistry({ declarations: DECLARATIONS, permissions: PERMISSIONS });
      registry.register('acme_links', [guarded(code)]);
      expect(() => registry.seal(), code).not.toThrow();
    }
  });

  it('refuses at seal a code no composed manifest declares, or one of a module it does not depend on', () => {
    for (const [code, because] of [
      ['acme_links:wirte', /no composed manifest declares/],
      ['acme_other:read', /declared by acme_other/],
      ['organizations:read', /declared by organizations/],
    ] as const) {
      const registry = new EntityExtensionLoaderRegistry({ declarations: DECLARATIONS, permissions: PERMISSIONS });
      registry.register('acme_links', [guarded(code)]);
      const error = sealRefusal(registry);
      expect(error, code).toBeInstanceOf(EntityExtensionInvalidError);
      expect((error as EntityExtensionInvalidError).rule, code).toBe('undeclared-read-permission');
      expect((error as EntityExtensionInvalidError).moduleId).toBe('acme_links');
      expect(error.message, code).toMatch(because);
      expect(registry.isSealed, code).toBe(false);
    }
  });

  it('refuses every readPermission when the root hands no permission vocabulary — nothing is declared', () => {
    const registry = new EntityExtensionLoaderRegistry({ declarations: DECLARATIONS });
    registry.register('acme_links', [guarded('acme_links:read')]);
    expect((sealRefusal(registry) as EntityExtensionInvalidError).rule).toBe('undeclared-read-permission');
  });

  it('judges a D2 column declaration’s readPermission at the same seal', () => {
    const columns = (readPermission: string) =>
      defineColumnExtension({
        host: 'organizations',
        module: 'acme_links',
        adminReads: true,
        readPermission,
        columns: { note: { type: 'text', nullable: true } },
      });
    const ok = new EntityExtensionLoaderRegistry({ declarations: DECLARATIONS, permissions: PERMISSIONS, columnReadPermissions: () => [columns('acme_core:read')] });
    expect(() => ok.seal()).not.toThrow();

    const refused = new EntityExtensionLoaderRegistry({ declarations: DECLARATIONS, permissions: PERMISSIONS, columnReadPermissions: () => [columns('acme_other:read')] });
    const error = sealRefusal(refused);
    expect(error).toBeInstanceOf(SchemaExtensionInvalidError);
    expect((error as SchemaExtensionInvalidError).rule).toBe('undeclared-read-permission');
    expect(error.message).toContain('acme_links');
    expect(error.message).toContain('acme_other:read');
    expect(refused.isSealed).toBe(false);
  });

  it("reads the columns' readPermission through columnReadPermissions only, and composeApp's refusing reader refuses the seal (D-300.69)", () => {
    // Nothing in this file configures an ORM, so nothing is recorded in this process.
    expect(schemaExtensionContextRecorded()).toBe(false);
    // L4's reader is not asked at seal: a loader-free registry seals whatever it holds.
    const l4Only = new EntityExtensionLoaderRegistry({ declarations: DECLARATIONS, permissions: PERMISSIONS, columnExtensions: recordedSchemaExtensions });
    expect(() => l4Only.seal()).not.toThrow();
    // composeApp passes the refusing reader as columnReadPermissions too: a reordering fails loudly.
    const composeApp = new EntityExtensionLoaderRegistry({ declarations: DECLARATIONS, permissions: PERMISSIONS, columnReadPermissions: recordedSchemaExtensions });
    expect(sealRefusal(composeApp).message).toMatch(/before any ORM configuration/);
    expect(composeApp.isSealed).toBe(false);
  });
});

describe('ModuleContext.entityExtensionLoaders (§2)', () => {
  it("stamps the registering module's id, never one the entry names", () => {
    const registry = new EntityExtensionLoaderRegistry({ declarations: DECLARATIONS });
    const ctx = createModuleContext({
      module: { id: 'acme_links', version: '1.0.0' },
      container: createRootContainer(),
      eventBus: new EventBus(),
      sink: createModuleRegistrationSink(),
      log,
      entityExtensionLoaderRegistry: registry,
    });
    // An entry cannot answer for another module: an extra `moduleId` is ignored.
    ctx.entityExtensionLoaders([{ ...loader('organizations.Organization'), moduleId: 'organizations' } as never]);
    expect(registry.loaderFor('acme_links', 'organizations.Organization')?.moduleId).toBe('acme_links');
    expect(registry.loaderFor('organizations', 'organizations.Organization')).toBeUndefined();
  });

  it('refuses without a registry, naming the module', () => {
    const ctx = createModuleContext({
      module: { id: 'acme_links', version: '1.0.0' },
      container: createRootContainer(),
      eventBus: new EventBus(),
      sink: createModuleRegistrationSink(),
      log,
    });
    expect(() => ctx.entityExtensionLoaders([loader('organizations.Organization')])).toThrow(/acme_links/);
  });

  it('is sealed by composeModules; a late registration from a command context refuses (L3)', () => {
    const registry = new EntityExtensionLoaderRegistry({ declarations: DECLARATIONS });
    const calls: string[][] = [];
    const composed = composeModules(
      [
        { id: 'organizations', version: '1.0.0', registerModule: () => undefined },
        {
          id: 'acme_links',
          version: '1.0.0',
          registerModule: (ctx) => ctx.entityExtensionLoaders([loader('organizations.Organization', calls)]),
        },
      ],
      { container: createRootContainer(), eventBus: new EventBus(), log, entityExtensionLoaderRegistry: registry },
    );
    expect(registry.isSealed).toBe(true);
    // Registration resolved nothing and ran nothing.
    expect(calls).toEqual([]);
    const late = composed.contextFor('acme_links');
    let error: unknown;
    try {
      late.entityExtensionLoaders([loader('orders.Order')]);
    } catch (caught) {
      error = caught;
    }
    expect((error as EntityExtensionInvalidError).rule).toBe('registration-after-seal');
  });
});
