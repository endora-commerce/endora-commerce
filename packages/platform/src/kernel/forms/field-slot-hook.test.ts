import { asValue } from 'awilix';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import { defineFieldSet, hookableAction } from '@endora-commerce/contracts';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { CommandActor } from '../../commands/command.js';
import { runWithFieldPermissionChecker } from '../../commands/hooks/field-permission.js';
import type { CommandHookContext } from '../../commands/hooks/types.js';
import { HttpError } from '../../http/error-envelope.js';
import { createRootContainer } from '../container.js';
import { enterPlatformScope } from '../scope.js';
import { FieldSlotValueRequiredError, fieldSlotHook, slotWritePermissionsOf } from './field-slot-hook.js';

/**
 * `specs/193-admin-form-extensions/` T022 (FR-014, `contracts/field-slots.md`
 * §4): the platform's slot-field hook. An absent slice is a no-op; an invalid
 * one answers `422 FIELD_SLOT_INPUT_INVALID` with paths under
 * `extensions.<moduleId>`; a changed key the actor may not write answers
 * `403 FIELD_WRITE_FORBIDDEN`; what was written is noted for the audit entry.
 */

const CREATE = hookableAction<{ organization: { id: string } }>('organization.create', 'organization', ['beforeCommit']);
const UPDATE = hookableAction<{ organization: { id: string } }>('organization.admin_patch', 'organization', ['beforeCommit']);

const admin: CommandActor = { actorAdminUserId: 'admin-1', impersonatedCustomerAccountId: null, actorCustomerAccountId: null, kind: 'admin' };
const system: CommandActor = { actorAdminUserId: null, impersonatedCustomerAccountId: null, actorCustomerAccountId: null, kind: 'system' };

const Slice = z.strictObject({ code: z.string().max(8).optional(), tier: z.enum(['gold', 'silver']).optional() });

function hookCtx(extension: unknown, actor: CommandActor = admin) {
  const noted: string[][] = [];
  const ctx: CommandHookContext<unknown> = {
    action: 'organization.create',
    objectType: 'organization',
    objectId: 'org-1',
    data: { organization: { id: 'org-1' } },
    extension,
    em: {} as EntityManager,
    actor,
    module: { id: 'acme_erp' },
    run: async () => {
      throw new Error('not used');
    },
    noteAuditChanges: (fields) => void noted.push([...fields]),
  };
  return { ctx, noted };
}

/** Run inside a platform scope whose container answers `permissionService` with `granted`. */
function asAdmin<T>(granted: readonly string[], fn: () => Promise<T>): Promise<T> {
  const container = createRootContainer();
  container.register({
    permissionService: asValue({ hasPermission: async (_id: string, code: string) => granted.includes(code), isActiveAdministrator: async () => true }),
  });
  return enterPlatformScope({ mode: 'all', actor: { kind: 'admin', id: 'admin-1' } }, fn, { container, entryPoint: 'worker' });
}

function slotHook(written: unknown[] = []) {
  return fieldSlotHook({
    id: 'erp-code',
    on: [CREATE, UPDATE],
    schema: Slice,
    writePermissions: { tier: 'acme_erp:tier' },
    write: async (_ctx, slice) => {
      written.push(slice);
      return Object.keys(slice);
    },
  });
}

describe('fieldSlotHook (193 T022)', () => {
  it('returns one beforeCommit entry per writer it extends, with stable kebab-case ids', () => {
    const entries = slotHook();
    expect(entries.map((entry) => [entry.id, entry.on.action, entry.phase])).toEqual([
      ['erp-code-organization-create', 'organization.create', 'beforeCommit'],
      ['erp-code-organization-admin-patch', 'organization.admin_patch', 'beforeCommit'],
    ]);
    const single = fieldSlotHook({ id: 'erp-code', on: [CREATE], schema: Slice, write: async () => [] });
    expect(single.map((entry) => entry.id)).toEqual(['erp-code']);
  });

  it('is a no-op for an absent slice: nothing written, nothing noted', async () => {
    const written: unknown[] = [];
    const [entry] = slotHook(written);
    const { ctx, noted } = hookCtx(undefined);
    await entry!.handler(ctx as never);
    expect(written).toEqual([]);
    expect(noted).toEqual([]);
  });

  it('refuses an invalid slice with 422 FIELD_SLOT_INPUT_INVALID and paths under extensions.<moduleId>', async () => {
    const written: unknown[] = [];
    const [entry] = slotHook(written);
    const { ctx } = hookCtx({ code: 'TOO-LONG-CODE', tier: 'bronze', extra: 1 });
    const error = await Promise.resolve(entry!.handler(ctx as never)).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(HttpError);
    expect(error).toMatchObject({ statusCode: 422, code: 'FIELD_SLOT_INPUT_INVALID' });
    const paths = ((error as HttpError).details as { path: string }[]).map((detail) => detail.path).sort();
    expect(paths).toEqual(['extensions.acme_erp', 'extensions.acme_erp.code', 'extensions.acme_erp.tier']);
    expect(written).toEqual([]);
  });

  it('writes a valid slice and notes the changed field names', async () => {
    const written: unknown[] = [];
    const [entry] = slotHook(written);
    const { ctx, noted } = hookCtx({ code: 'A1' });
    await asAdmin([], () => Promise.resolve(entry!.handler(ctx as never)));
    expect(written).toEqual([{ code: 'A1' }]);
    expect(noted).toEqual([['code']]);
  });

  it('refuses a changed key the administrator may not write with 403 FIELD_WRITE_FORBIDDEN', async () => {
    const [entry] = slotHook();
    const { ctx, noted } = hookCtx({ code: 'A1', tier: 'gold' });
    const error = await asAdmin([], () => Promise.resolve(entry!.handler(ctx as never))).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toMatchObject({ statusCode: 403, code: 'FIELD_WRITE_FORBIDDEN' });
    expect((error as HttpError).details).toEqual([
      { path: 'extensions.acme_erp.tier', permission: 'acme_erp:tier', reason: 'missing-permission', message: expect.any(String) },
    ]);
    expect(noted).toEqual([]);
  });

  it('admits the administrator holding the permission, and the system actor', async () => {
    const [entry] = slotHook();
    const granted = hookCtx({ tier: 'gold' });
    await asAdmin(['acme_erp:tier'], () => Promise.resolve(entry!.handler(granted.ctx as never)));
    expect(granted.noted).toEqual([['tier']]);
    const bySystem = hookCtx({ tier: 'gold' }, system);
    await Promise.resolve(entry!.handler(bySystem.ctx as never));
    expect(bySystem.noted).toEqual([['tier']]);
  });

  it('asks the permission of a key only when the write changed it', async () => {
    const [entry] = fieldSlotHook({
      id: 'erp-code',
      on: [CREATE],
      schema: Slice,
      writePermissions: { tier: 'acme_erp:tier' },
      // The stored tier was already gold: the module reports no change to it.
      write: async () => ['code'],
    });
    const { ctx, noted } = hookCtx({ code: 'A1', tier: 'gold' });
    await asAdmin([], () => Promise.resolve(entry!.handler(ctx as never)));
    expect(noted).toEqual([['code']]);
  });

  // Issue #2103 — over HTTP the platform scope is the empty process root's child and resolves no
  // `permissionService`; the bus hands the hook the form registry's composed checker instead.
  it('asks the checker the Command Bus hands it before the ambient scope', async () => {
    const [entry] = slotHook();
    const checker = (granted: readonly string[]) => () => ({ hasPermission: async (_id: string, code: string) => granted.includes(code) }) as never;

    const allowed = hookCtx({ tier: 'gold' });
    // The ambient scope grants nothing; the handed checker grants the code.
    await asAdmin([], () => runWithFieldPermissionChecker(checker(['acme_erp:tier']), () => Promise.resolve(entry!.handler(allowed.ctx as never))));
    expect(allowed.noted).toEqual([['tier']]);

    const refused = hookCtx({ tier: 'gold' });
    const error = await asAdmin(['acme_erp:tier'], () =>
      runWithFieldPermissionChecker(checker([]), () => Promise.resolve(entry!.handler(refused.ctx as never))),
    ).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toMatchObject({ statusCode: 403, code: 'FIELD_WRITE_FORBIDDEN' });

    // With no platform scope at all, as inside an HTTP request's Command, the handed checker answers.
    const bare = hookCtx({ tier: 'gold' });
    await runWithFieldPermissionChecker(checker(['acme_erp:tier']), () => Promise.resolve(entry!.handler(bare.ctx as never)));
    expect(bare.noted).toEqual([['tier']]);
  });
});

describe('fieldSlotInputInvalid — a cross-key refusal in write (field-slots.md §4, D-300.59)', () => {
  it('builds the platform’s 422 FIELD_SLOT_INPUT_INVALID, one detail per key, in order', async () => {
    const { fieldSlotInputInvalid } = await import('./field-slot-hook.js');
    const error = fieldSlotInputInvalid('acme_erp', [
      { key: 'to', message: 'The end comes after the start.' },
      { key: 'from', message: 'The start comes before the end.' },
    ]);
    expect(error).toMatchObject({
      statusCode: 422,
      code: 'FIELD_SLOT_INPUT_INVALID',
      details: [
        { path: 'extensions.acme_erp.to', issue: 'The end comes after the start.' },
        { path: 'extensions.acme_erp.from', issue: 'The start comes before the end.' },
      ],
    });
  });

  it('is published on the kernel barrel', async () => {
    const kernel = await import('../index.js');
    expect(typeof (kernel as Record<string, unknown>)['fieldSlotInputInvalid']).toBe('function');
  });
});

describe('a slot value is never required (193 D-300.17, field-slots.md §4)', () => {
  it('refuses at registration a schema that does not accept {}, naming the hook and the remedy', () => {
    const required = z.strictObject({ code: z.string().max(8) });
    expect(() => fieldSlotHook({ id: 'erp-code', on: [CREATE], schema: required, write: async () => [] })).toThrowError(
      /fieldSlotHook 'erp-code'.*\{\}.*optional/su,
    );
    expect(() => fieldSlotHook({ id: 'erp-code', on: [CREATE], schema: required, write: async () => [] })).toThrowError(FieldSlotValueRequiredError);
  });

  it('admits a schema whose every key is optional, and a defaulted one', () => {
    expect(fieldSlotHook({ id: 'erp-code', on: [CREATE], schema: Slice, write: async () => [] })).toHaveLength(1);
    const defaulted = z.strictObject({ tier: z.enum(['gold', 'silver']).default('silver') });
    expect(fieldSlotHook({ id: 'erp-tier', on: [CREATE], schema: defaulted, write: async () => [] })).toHaveLength(1);
  });
});

describe('fieldSlotHook projects (193 T149, issue #2080, field-slots.md §4.1)', () => {
  const ORG = defineFieldSet({
    id: 'organization',
    ownerModuleId: 'organizations',
    fields: [
      { key: 'name', type: 'string', required: true, accepts: [] },
      { key: 'strategy', type: 'enum', options: ['first', 'any'], required: false, accepts: ['hidden'] },
    ],
  });
  const PolicySlice = z.strictObject({ policy: z.enum(['near', 'far']).nullable().optional(), note: z.string().optional() });
  const projects = {
    fieldSet: ORG,
    mismatchCode: 'ACME_ERP_PROJECTION_MISMATCH',
    entries: [
      {
        key: 'strategy' as const,
        from: 'policy' as const,
        project: (value: 'near' | 'far' | null) => (value === null ? undefined : value === 'near' ? ('first' as const) : ('any' as const)),
        current: async () => null,
      },
    ],
  };

  it('is optional: without it the entries carry no projection', () => {
    for (const entry of slotHook()) expect('slotProjection' in entry).toBe(false);
  });

  it('stamps the same declaration on every entry it returns, with the hook id and actions', () => {
    const entries = fieldSlotHook({ id: 'erp-policy', on: [CREATE, UPDATE], schema: PolicySlice, write: async () => [], projects });
    expect(entries).toHaveLength(2);
    const [first, second] = entries.map((entry) => (entry.phase === 'beforeCommit' ? entry.slotProjection : undefined));
    expect(first).toBeDefined();
    expect(second).toBe(first);
    expect(first).toMatchObject({
      hookId: 'erp-policy',
      on: ['organization.create', 'organization.admin_patch'],
      schema: PolicySlice,
      fieldSet: ORG,
      mismatchCode: 'ACME_ERP_PROJECTION_MISMATCH',
      entries: [{ key: 'strategy', from: 'policy' }],
    });
    expect(first?.entries[0]?.project('far')).toBe('any');
    expect(first?.entries[0]?.project(null)).toBeUndefined();
  });

  it('carries both the projection and the writePermissions on every entry (#2080 with #2099)', () => {
    const writePermissions = { policy: 'acme:policy' };
    const entries = fieldSlotHook({ id: 'erp-policy', on: [CREATE, UPDATE], schema: PolicySlice, writePermissions, write: async () => [], projects });
    for (const entry of entries) {
      expect(entry.phase === 'beforeCommit' ? entry.slotProjection?.hookId : undefined).toBe('erp-policy');
      expect(slotWritePermissionsOf(entry)).toEqual(writePermissions);
    }
  });

  it('stamps unprojected, each writer outside on with its reason (D-300.80)', () => {
    const unprojected = [{ action: 'organization.merge.start', reason: 'A merge keeps the survivor’s policy.' }];
    const [entry] = fieldSlotHook({ id: 'erp-policy', on: [UPDATE], schema: PolicySlice, write: async () => [], projects: { ...projects, unprojected } });
    expect(entry?.phase === 'beforeCommit' ? entry.slotProjection?.unprojected : undefined).toEqual(unprojected);
  });

  it('refuses at registration an unprojected writer with an empty reason, naming the hook and the action (D-300.80)', () => {
    expect(() =>
      fieldSlotHook({
        id: 'erp-policy',
        on: [UPDATE],
        schema: PolicySlice,
        write: async () => [],
        projects: { ...projects, unprojected: [{ action: 'organization.merge.start', reason: '  ' }] },
      }),
    ).toThrow(/'erp-policy'.*'organization\.merge\.start'.*reason/s);
  });

  it('types the key against the field set, from against the slice, and project against FieldValueOf', () => {
    // Never called: `tsc`'s cases.
    const typeCases = () => {
      fieldSlotHook({
        id: 'erp-policy',
        on: [UPDATE],
        schema: PolicySlice,
        write: async () => [],
        // @ts-expect-error — 'colour' is not a key of the organization field set
        projects: { fieldSet: ORG, mismatchCode: 'X', entries: [{ key: 'colour', from: 'policy', project: () => undefined, current: async () => null }] },
      });
      fieldSlotHook({
        id: 'erp-policy',
        on: [UPDATE],
        schema: PolicySlice,
        write: async () => [],
        // @ts-expect-error — 'tier' is not a key of the slice
        projects: { fieldSet: ORG, mismatchCode: 'X', entries: [{ key: 'strategy', from: 'tier', project: () => undefined, current: async () => null }] },
      });
      fieldSlotHook({
        id: 'erp-policy',
        on: [UPDATE],
        schema: PolicySlice,
        write: async () => [],
        projects: {
          fieldSet: ORG,
          mismatchCode: 'X',
          // @ts-expect-error — 'teleport' is not a value of the strategy enum
          entries: [{ key: 'strategy', from: 'policy', project: () => 'teleport' as const, current: async () => null }],
        },
      });
    };
    expect(typeof typeCases).toBe('function');
    fieldSlotHook({
      id: 'erp-policy',
      on: [UPDATE],
      schema: PolicySlice,
      write: async () => [],
      projects: {
        fieldSet: ORG,
        mismatchCode: 'X',
        entries: [
          {
            key: 'strategy',
            from: 'policy',
            project: (value) => {
              expectTypeOf(value).toEqualTypeOf<'near' | 'far' | null>();
              return value === 'near' ? 'first' : undefined;
            },
            current: async () => 'near' as const,
          },
        ],
      },
    });
  });
});
