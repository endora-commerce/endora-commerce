import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import { defineFieldSet, hookableAction } from '@endora-commerce/contracts';
import type { BuyerSelfServiceGrant } from './buyer-self-service-grant.js';
import { CommandBus } from './command-bus.js';
import type { Command } from './command.js';
import { UndeclaredBuyerSelfServiceActionError } from './hooks/errors.js';
import { CommandHookRegistry } from './hooks/registry.js';
import { EventBus, type EventBase } from '../events/bus.js';
import { HttpError } from '../http/error-envelope.js';
import { fieldSlotHook } from '../kernel/forms/field-slot-hook.js';
import { FormRegistry } from '../kernel/forms/registry.js';
import type { FieldSetWriter } from '../kernel/forms/types.js';
import type { AuditPort, RecordAuditInput } from '../kernel/ports/audit.js';
import { runWithTenantContext, type TenantContext } from '../tenancy/tenant-context.js';

/**
 * `specs/193-admin-form-extensions/` T151 (issue #2080, FR-017, D-300.73 to
 * D-300.78; `contracts/field-slots.md` §4.1): the Command Bus's projection
 * step. A slot module's `fieldSlotHook` declares that its `tier` projects onto
 * the core `kind`; the bus derives `kind` into the owner's input before
 * `capture`, holds a sent core value to the projection, and, after `run`,
 * holds a write of the core value alone to the stored slot value. Real hook
 * and form registries, sealed as `composeModules` seals them; a fake owner
 * Command whose input is a plain object.
 */

const WIDGET = defineFieldSet({
  id: 'widget',
  ownerModuleId: 'widgets',
  fields: [
    { key: 'name', type: 'string', required: false, accepts: ['validation'] },
    { key: 'kind', type: 'enum', options: ['a', 'b', 'c'], required: false, accepts: ['validation', 'writePermission'] },
  ],
});

interface Widget {
  readonly id: string;
  readonly name: string | null;
  readonly kind: string | null;
}
interface WidgetHookData {
  readonly widget: Widget;
  readonly changedFields: readonly string[];
}
type WidgetValues = { name?: string | null; kind?: string | null };

const CREATE = hookableAction<WidgetHookData>('widget.create', 'widget', ['beforeCommit']);
const UPDATE = hookableAction<WidgetHookData>('widget.update', 'widget', ['beforeCommit']);
const RENAME = hookableAction<WidgetHookData>('widget.rename', 'widget', ['beforeCommit']);

/** The owner's own write schema, per key: what `derive` parses with. */
const WRITE_SCHEMAS: Readonly<Record<string, z.ZodType>> = {
  name: z.string().max(20).nullable(),
  kind: z.enum(['a', 'b', 'c']).nullable(),
};

const pick = (widget: Widget, keys: readonly string[]): Record<string, unknown> =>
  Object.fromEntries(keys.map((key) => [key, widget[key as keyof Widget]]));

const projectUpdate = (writes: readonly string[]) => (data: unknown) => {
  const { widget, changedFields } = data as WidgetHookData;
  return { after: pick(widget, writes), changed: changedFields.filter((key) => writes.includes(key)) };
};

const WRITERS: FieldSetWriter[] = [
  {
    on: CREATE,
    mode: 'create',
    writes: ['name', 'kind'],
    derivedInput: true,
    project: (data) => ({ before: null, after: pick((data as WidgetHookData).widget, ['name', 'kind']) }),
  },
  { on: UPDATE, mode: 'update', writes: ['name', 'kind'], derivedInput: true, project: projectUpdate(['name', 'kind']) },
  // On the slot hook's `on`, and does not write `kind`.
  { on: RENAME, mode: 'update', writes: ['name'], project: projectUpdate(['name']) },
];

const adminCtx: TenantContext = { mode: 'all', actor: { kind: 'admin', id: 'admin-1' } };
const systemCtx: TenantContext = { mode: 'system', actor: { kind: 'system' } };

function makeHarness(options: { readonly tierPermission?: string } = {}) {
  const order: string[] = [];
  const calls: string[] = [];
  const projected: unknown[] = [];
  const derives: Record<string, unknown>[] = [];
  const captured: WidgetValues[] = [];
  const committedAudit: RecordAuditInput[] = [];
  const asked: string[] = [];
  const present = new Set(['widgets', 'acme', 'acme_two']);
  const state = { stored: { id: 'w-1', name: 'Gizmo', kind: null } as Widget, tier: null as string | null, granted: true, holders: null as ReadonlySet<string> | null };
  let pendingAudit: RecordAuditInput[] = [];

  const fakeEm = {
    async transactional<T>(cb: (em: EntityManager) => Promise<T>): Promise<T> {
      pendingAudit = [];
      const result = await cb(fakeEm as unknown as EntityManager);
      committedAudit.push(...pendingAudit);
      return result;
    },
  };
  const orm = { em: { fork: () => fakeEm } } as unknown as MikroORM;
  const audit = {
    recordWithin(_em: EntityManager, entry: RecordAuditInput) {
      pendingAudit.push(entry);
      return {} as never;
    },
  } as unknown as AuditPort;

  const isPresent = (moduleId: string): boolean => present.has(moduleId);
  const hooks = new CommandHookRegistry({ isPresent });
  hooks.register('acme', [
    ...fieldSlotHook({
      id: 'erp-kind',
      on: [CREATE, UPDATE, RENAME],
      schema: z.strictObject({ tier: z.enum(['gold', 'silver', 'plain']).nullable().optional() }),
      ...(options.tierPermission === undefined ? {} : { writePermissions: { tier: options.tierPermission } }),
      write: async (_ctx, slice) => {
        if (slice.tier === undefined) return [];
        state.tier = slice.tier;
        return ['tier'];
      },
      projects: {
        fieldSet: WIDGET,
        mismatchCode: 'ACME_KIND_MISMATCH',
        entries: [
          {
            key: 'kind',
            from: 'tier',
            project: (value) => {
              projected.push(value);
              return value === 'gold' ? 'a' : value === 'silver' ? 'b' : undefined;
            },
            current: async () => {
              order.push('current');
              calls.push('current');
              return state.tier as 'gold' | 'silver' | 'plain' | null;
            },
          },
        ],
      },
    }),
    { id: 'observe', on: UPDATE, phase: 'beforeCommit', handler: () => void order.push('hook') },
  ]);
  hooks.register(
    'acme_two',
    fieldSlotHook({
      id: 'erp-label',
      on: [UPDATE],
      schema: z.strictObject({ label: z.string().optional() }),
      write: async () => [],
      projects: {
        fieldSet: WIDGET,
        mismatchCode: 'ACME_TWO_MISMATCH',
        entries: [{ key: 'name', from: 'label', project: (value) => (value === null ? undefined : value.toUpperCase()), current: async () => null }],
        // The writers of `name` outside `on` (D-300.80): the seal refuses the projection without them.
        unprojected: [
          { action: 'widget.create', reason: 'A widget is created before its label is set.' },
          { action: 'widget.rename', reason: 'A rename sets the name the label is derived from elsewhere.' },
        ],
      },
    }),
  );
  const hookableActions = [
    { moduleId: 'widgets', action: 'widget.create', objectType: 'widget', phases: ['beforeCommit' as const] },
    { moduleId: 'widgets', action: 'widget.update', objectType: 'widget', phases: ['beforeCommit' as const] },
    { moduleId: 'widgets', action: 'widget.rename', objectType: 'widget', phases: ['beforeCommit' as const] },
  ];
  const moduleDependencies = { widgets: [], acme: ['widgets'], acme_two: ['widgets'] };
  hooks.seal({
    hookableActions,
    moduleDependencies,
    commandHookOrder: { 'widget.update': ['acme', 'acme_two'] },
    buyerSelfServiceActions: [],
  });

  const forms = new FormRegistry({
    isPresent,
    permissionChecker: () => ({
      hasPermission: async (adminUserId: string, code: string) => {
        order.push('field-rules');
        asked.push(`${adminUserId}:${code}`);
        return state.granted && (state.holders === null || state.holders.has(adminUserId));
      },
      isActiveAdministrator: async () => true,
    }),
  });
  forms.registerFieldSets('widgets', [{ set: WIDGET, writers: WRITERS }]);
  forms.seal({
    fieldSets: [{ moduleId: 'widgets', set: WIDGET }],
    adminForms: [],
    formOverrides: [{ moduleId: 'acme', override: { target: 'widget.kind', writePermission: 'widgets:kind', reason: 'The ERP decides kinds.' } }],
    inputControls: [],
    hookableActions,
    moduleDependencies,
    permissionCodes: ['widgets:kind', ...(options.tierPermission === undefined ? [] : [options.tierPermission])],
    origins: { widgets: 'core', acme: 'deployment', acme_two: 'deployment' },
    installedPackageNames: {},
    errorCodes: [
      { moduleId: 'acme', code: 'ACME_KIND_MISMATCH' },
      { moduleId: 'acme_two', code: 'ACME_TWO_MISMATCH' },
    ],
    projections: hooks.slotProjections(),
  });
  hooks.useFieldRuleCheck(forms);
  hooks.useFieldProjections(forms);

  const bus = new CommandBus(orm, audit, new EventBus<Record<string, EventBase>>(), { hooks });

  /** The owner's Command: a plain input object, captured in its closure as a real owner's is. */
  function widget(
    action: string,
    input: WidgetValues,
    // `buyerSelfService: true` builds a pre-0.114.0 bare claim (189 D-296.14), refused before the projection step.
    options: { extensions?: Record<string, unknown>; fieldInput?: false; buyerSelfService?: true } = {},
  ): Command<Widget> {
    const values: WidgetValues = { ...input };
    let changed: string[] = [];
    return {
      action,
      objectType: 'widget',
      objectId: 'w-1',
      ...(options.extensions ? { extensions: options.extensions } : {}),
      ...(options.buyerSelfService ? { buyerSelfService: true as unknown as BuyerSelfServiceGrant } : {}),
      ...(options.fieldInput === false
        ? {}
        : {
            fieldInput: {
              sent: () => {
                calls.push('sent');
                return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
              },
              derive: (derived: Readonly<Record<string, unknown>>) => {
                derives.push({ ...derived });
                for (const [key, value] of Object.entries(derived)) {
                  (values as Record<string, unknown>)[key] = WRITE_SCHEMAS[key]!.parse(value);
                }
              },
            },
          }),
      capture: async () => {
        order.push('capture');
        captured.push({ ...values });
        return null;
      },
      run: async () => {
        order.push('run');
        const next = { ...state.stored };
        changed = [];
        for (const key of ['name', 'kind'] as const) {
          const value = values[key];
          if (value !== undefined && value !== state.stored[key]) {
            (next as Record<string, unknown>)[key] = value;
            changed.push(key);
          }
        }
        state.stored = next;
        return { result: next, after: { changedFields: changed } };
      },
      hookData: (result) => ({ widget: result, changedFields: changed }) satisfies WidgetHookData,
    };
  }

  const run = <T>(command: Command<T>, tenant: TenantContext = adminCtx): Promise<T> => runWithTenantContext(tenant, () => bus.run(command));
  return { bus, order, calls, projected, derives, captured, committedAudit, asked, present, state, widget, run };
}

async function refusal(promise: Promise<unknown>): Promise<HttpError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpError) return error;
    throw error;
  }
  throw new Error('expected a refusal, and the Command committed');
}

describe('CommandBus — the projection step: order (193 T151)', () => {
  it('derives before capture: capture and run see the derived input, and the audit entry names it', async () => {
    const h = makeHarness();
    await h.run(h.widget('widget.update', {}, { extensions: { acme: { tier: 'gold' } } }));
    expect(h.derives).toEqual([{ kind: 'a' }]);
    expect(h.captured).toEqual([{ kind: 'a' }]);
    expect(h.order.indexOf('capture')).toBeLessThan(h.order.indexOf('run'));
    expect(h.state.stored.kind).toBe('a');
    expect(h.state.tier).toBe('gold');
    expect(h.committedAudit).toHaveLength(1);
    expect(h.committedAudit[0]!.stateAfter).toEqual({ changedFields: ['kind'], extensions: { acme: { changedFields: ['tier'] } } });
  });

  it('calls derive once, with every module’s values, keys sorted', async () => {
    const h = makeHarness();
    await h.run(h.widget('widget.update', {}, { extensions: { acme_two: { label: 'neo' }, acme: { tier: 'silver' } } }));
    expect(h.derives).toEqual([{ kind: 'b', name: 'NEO' }]);
    expect(Object.keys(h.derives[0]!)).toEqual(['kind', 'name']);
  });

  it('runs after the extension claim and the buyer-self-service guard', async () => {
    const h = makeHarness();
    const unclaimed = await refusal(h.run(h.widget('widget.update', {}, { extensions: { acme: { tier: 'gold' }, nobody: {} } })));
    expect(unclaimed.code).toBe('COMMAND_EXTENSION_UNCLAIMED');
    await expect(
      h.run(h.widget('widget.update', {}, { extensions: { acme: { tier: 'gold' } }, buyerSelfService: true }), systemCtx),
    ).rejects.toBeInstanceOf(UndeclaredBuyerSelfServiceActionError);
    expect(h.calls).toEqual([]);
    expect(h.derives).toEqual([]);
    expect(h.order).toEqual([]);
  });

  it('runs the agreement check before the field-rule check, and both before the module hooks', async () => {
    const h = makeHarness();
    h.state.tier = 'silver';
    await h.run(h.widget('widget.update', { kind: 'b' }));
    expect(h.order).toEqual(['capture', 'run', 'current', 'field-rules', 'hook']);
  });

  it('the field-rule check sees the derived value, and refuses it at the slot’s path', async () => {
    const h = makeHarness();
    h.state.granted = false;
    const error = await refusal(h.run(h.widget('widget.update', {}, { extensions: { acme: { tier: 'gold' } } })));
    expect(error).toMatchObject({ statusCode: 403, code: 'FIELD_WRITE_FORBIDDEN' });
    expect(error.details).toEqual([
      expect.objectContaining({ path: 'extensions.acme.tier', projectedOnto: 'kind', permission: 'widgets:kind', reason: 'missing-permission' }),
    ]);
    expect(h.order).not.toContain('hook');
    expect(h.committedAudit).toEqual([]);
  });
});

describe('CommandBus — the projection step: writePermission over the composed checker (193 D-300.78, #2103)', () => {
  // The harness's form registry carries the composed checker; no platform
  // scope is open, so the ambient fallback finds none and would refuse a holder.
  const holderCtx: TenantContext = { mode: 'all', actor: { kind: 'admin', id: 'holder' } };
  const otherCtx: TenantContext = { mode: 'all', actor: { kind: 'admin', id: 'other' } };

  it('allows a holder a slot write whose derived core value is guarded, asking both codes of the composed checker', async () => {
    const h = makeHarness({ tierPermission: 'acme:tier' });
    h.state.holders = new Set(['holder']);
    await h.run(h.widget('widget.update', {}, { extensions: { acme: { tier: 'gold' } } }), holderCtx);
    expect(h.state.stored.kind).toBe('a');
    expect(h.state.tier).toBe('gold');
    expect(h.asked).toEqual(['holder:widgets:kind', 'holder:acme:tier']);
    expect(h.committedAudit).toHaveLength(1);
  });

  it('refuses a non-holder the derived core value at the slot’s path, over the composed checker, writing nothing', async () => {
    const h = makeHarness({ tierPermission: 'acme:tier' });
    h.state.holders = new Set(['holder']);
    const error = await refusal(h.run(h.widget('widget.update', {}, { extensions: { acme: { tier: 'gold' } } }), otherCtx));
    expect(error).toMatchObject({ statusCode: 403, code: 'FIELD_WRITE_FORBIDDEN' });
    expect(error.details).toEqual([
      expect.objectContaining({ path: 'extensions.acme.tier', projectedOnto: 'kind', permission: 'widgets:kind', reason: 'missing-permission' }),
    ]);
    expect(h.asked).toEqual(['other:widgets:kind']);
    expect(h.committedAudit).toEqual([]);
  });
});

describe('CommandBus — the projection step: refusals (193 T151, D-300.74, D-300.75)', () => {
  it('refuses an invalid slice with 422 FIELD_SLOT_INPUT_INVALID before capture', async () => {
    const h = makeHarness();
    const error = await refusal(h.run(h.widget('widget.update', {}, { extensions: { acme: { tier: 'bronze' } } })));
    expect(error).toMatchObject({ statusCode: 422, code: 'FIELD_SLOT_INPUT_INVALID' });
    expect((error.details as { path: string }[]).map((detail) => detail.path)).toEqual(['extensions.acme.tier']);
    expect(h.order).toEqual([]);
    expect(h.derives).toEqual([]);
  });

  it('accepts a sent core value that matches the projection, and derives nothing for it', async () => {
    const h = makeHarness();
    await h.run(h.widget('widget.update', { kind: 'a' }, { extensions: { acme: { tier: 'gold' } } }));
    expect(h.derives).toEqual([]);
    expect(h.state.stored.kind).toBe('a');
    expect(h.committedAudit).toHaveLength(1);
  });

  it('refuses a sent core value that disagrees, with the module’s code at the core key’s path, writing nothing', async () => {
    const h = makeHarness();
    const error = await refusal(h.run(h.widget('widget.update', { kind: 'c' }, { extensions: { acme: { tier: 'gold' } } })));
    expect(error).toMatchObject({ statusCode: 422, code: 'ACME_KIND_MISMATCH' });
    expect(error.details).toEqual([{ path: 'kind', issue: 'The value must match the projection of acme.tier.' }]);
    expect(h.order).toEqual([]);
    expect(h.committedAudit).toEqual([]);
  });

  it('refuses a slot value with a defined projection on an action whose writer does not write the key', async () => {
    const h = makeHarness();
    const error = await refusal(h.run(h.widget('widget.rename', { name: 'New' }, { extensions: { acme: { tier: 'gold' } } })));
    expect(error).toMatchObject({ statusCode: 422, code: 'FIELD_SLOT_INPUT_INVALID' });
    expect(error.details).toEqual([
      expect.objectContaining({ path: 'extensions.acme.tier', message: 'This value cannot be set here: it also sets a field this action does not write.' }),
    ]);
    expect(h.order).toEqual([]);
  });

  it('a project answering undefined derives and refuses nothing', async () => {
    const h = makeHarness();
    await h.run(h.widget('widget.update', { kind: 'c' }, { extensions: { acme: { tier: 'plain' } } }));
    await h.run(h.widget('widget.rename', { name: 'New' }, { extensions: { acme: { tier: 'plain' } } }));
    expect(h.derives).toEqual([]);
    expect(h.state.stored).toMatchObject({ kind: 'c', name: 'New' });
    expect(h.calls).not.toContain('current');
  });
});

describe('CommandBus — the agreement check (193 T151, D-300.73)', () => {
  it('refuses an update changing the key without the slot value when it disagrees with the stored one', async () => {
    const h = makeHarness();
    h.state.tier = 'gold';
    const error = await refusal(h.run(h.widget('widget.update', { kind: 'b' })));
    expect(error).toMatchObject({ statusCode: 422, code: 'ACME_KIND_MISMATCH', details: [{ path: 'kind' }] });
    expect(h.order).not.toContain('hook');
    expect(h.committedAudit).toEqual([]);
  });

  it('admits any value when the stored slot value is null and projects to undefined', async () => {
    const h = makeHarness();
    await h.run(h.widget('widget.update', { kind: 'c' }));
    expect(h.calls).toContain('current');
    expect(h.projected).toEqual([null]);
    expect(h.state.stored.kind).toBe('c');
  });

  it('holds a create to project(null), and never reads current', async () => {
    const h = makeHarness();
    h.state.tier = 'gold';
    await h.run(h.widget('widget.create', { kind: 'c' }));
    expect(h.calls).not.toContain('current');
    expect(h.projected).toEqual([null]);
  });

  it('never reads current on an update that does not change the key', async () => {
    const h = makeHarness();
    h.state.tier = 'gold';
    await h.run(h.widget('widget.update', { name: 'Other' }));
    expect(h.calls).not.toContain('current');
  });
});

describe('CommandBus — the projection step: off, and no projection (193 T151, D-300.78)', () => {
  it('derives and checks nothing for a projecting module that is off; its slice is unclaimed', async () => {
    const h = makeHarness();
    h.state.tier = 'gold';
    h.present.delete('acme');
    const error = await refusal(h.run(h.widget('widget.update', {}, { extensions: { acme: { tier: 'gold' } } })));
    expect(error.code).toBe('COMMAND_EXTENSION_UNCLAIMED');
    await h.run(h.widget('widget.update', { kind: 'c' }));
    expect(h.state.stored.kind).toBe('c');
    expect(h.calls).toEqual([]);
    expect(h.derives).toEqual([]);
  });

  it('asks an action with no projection neither sent nor current', async () => {
    const h = makeHarness();
    await h.run(h.widget('widget.touch', { kind: 'c' }));
    expect(h.calls).toEqual([]);
  });
});

describe('CommandBus — the projection step: owner defects (193 T151)', () => {
  it('answers 500 COMMAND_FIELD_INPUT_MISSING for a Command without fieldInput', async () => {
    const h = makeHarness();
    const error = await refusal(h.run(h.widget('widget.update', {}, { extensions: { acme: { tier: 'gold' } }, fieldInput: false })));
    expect(error).toMatchObject({ statusCode: 500, code: 'COMMAND_FIELD_INPUT_MISSING' });
    expect(h.order).toEqual([]);
  });

  it('answers 500 FIELD_PROJECTION_INVALID when derive refuses, naming module, hook and key and never the value', async () => {
    const h = makeHarness();
    const label = 'a label far longer than twenty characters';
    const error = await refusal(h.run(h.widget('widget.update', {}, { extensions: { acme_two: { label } } })));
    expect(error).toMatchObject({ statusCode: 500, code: 'FIELD_PROJECTION_INVALID' });
    expect(error.message).toContain('acme_two');
    expect(error.message).toContain('erp-label');
    expect(error.message).toContain("'name'");
    expect(error.message).not.toContain(label.toUpperCase());
    expect(h.order).toEqual([]);
  });
});

describe('CommandBus — the projection step: children (193 T151)', () => {
  it('runs for a child Command run through ctx.run with its own extensions', async () => {
    const h = makeHarness();
    const child = h.widget('widget.update', {}, { extensions: { acme: { tier: 'silver' } } });
    await h.run<Widget>({
      action: 'widget.batch',
      objectType: 'widget',
      objectId: 'batch-1',
      async run(ctx) {
        const result = await ctx.run!(child);
        return { result, after: null };
      },
    });
    expect(h.derives).toEqual([{ kind: 'b' }]);
    expect(h.state.stored.kind).toBe('b');
  });
});
