import { describe, expect, it, vi } from 'vitest';
import type { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import { hookableAction, type CommandMiddlewareDeclaration } from '@endora-commerce/contracts';
import { BuyerSelfServiceGrantRegistry } from './buyer-self-service-grant.js';
import { CommandBus } from './command-bus.js';
import type { Command } from './command.js';
import { CommandHookRegistry, type CommandHookCompositionInput } from './hooks/registry.js';
import type { FieldAgreementContext, FieldRuleCheck, FieldRuleCheckContext } from './hooks/types.js';
import { InvalidHookActionError, UndeclaredBuyerSelfServiceActionError } from './hooks/errors.js';
import { CommandMiddlewareRegistry } from './middleware/registry.js';
import type { CommandMiddlewareEntry } from './middleware/types.js';
import type { FieldRuleProbe } from './index.js';
import { EventBus, type EventBase } from '../events/bus.js';
import { HttpError } from '../http/error-envelope.js';
import type { AuditPort, RecordAuditInput } from '../kernel/ports/audit.js';
import {
  MissingTenantContextError,
  runWithTenantContext,
  runWithoutTenantContext,
  type TenantContext,
} from '../tenancy/tenant-context.js';

/**
 * `specs/193-admin-form-extensions/` D-300.95 (issue #2156, research R-39) —
 * `CommandBus.checkFieldRules` runs the field-rule check `run` would run in
 * `beforeCommit` for a probe, and nothing else: the actor (fail closed), the
 * `hookAction` check, the `buyerSelfService` declaration, the projection step's
 * `derive` and agreement, then the check. No `admit`, no module hook, no audit
 * entry, no outbox row, no event — and the refusal is the one `run` throws.
 */

interface Row {
  readonly table: string;
  readonly id: string;
}

const NAME_MAX = 8;

/**
 * A rule on `name`: over {@link NAME_MAX} is `422 FIELD_RULE_VIOLATION`; `'forbidden'` is
 * `403 FIELD_WRITE_FORBIDDEN`. The details are built as the platform's check builds them
 * (`kernel/forms/field-rule-check.ts`): an array of `{ path, code, params?, message }`.
 */
const nameRule: FieldRuleCheck = (ctx) => {
  const name = (ctx.data as { widget: { name: string } }).widget.name;
  if (name === 'forbidden') {
    const forbidden = [{ path: 'name', code: 'write_forbidden', message: 'You may not change this field.' }];
    throw new HttpError(403, 'FIELD_WRITE_FORBIDDEN', 'You may not change some of these fields.', forbidden as unknown as Record<string, unknown>);
  }
  if (name.length > NAME_MAX) {
    const violations = [{ path: 'name', code: 'too_long', params: { limit: NAME_MAX }, message: 'Too long.' }];
    throw new HttpError(422, 'FIELD_RULE_VIOLATION', 'Some values break the rules of this form.', violations as unknown as Record<string, unknown>);
  }
};

const WIDGET_UPDATE = hookableAction<{ widget: { id: string; name: string } }, { widgetId: string }>('widget.update', 'widget', [
  'beforeCommit',
  'afterCommit',
]);

function composition(extra: Partial<CommandHookCompositionInput> = {}): CommandHookCompositionInput {
  return {
    hookableActions: [
      { moduleId: 'widgets', action: 'widget.update', objectType: 'widget', phases: ['beforeCommit', 'afterCommit'] },
    ],
    moduleDependencies: { widgets: [], acme_erp: ['widgets'] },
    commandHookOrder: {},
    buyerSelfServiceActions: [{ moduleId: 'widgets', action: 'widget.update' }],
    ...extra,
  };
}

/**
 * A bus with every side-effecting collaborator a spy: the ORM fork and its
 * transaction, the audit writer, the event bus, an `admit` and an `observe`
 * middleware, a module `beforeCommit` hook and an `afterCommit` handler (an
 * outbox row per run).
 */
function makeHarness(check: FieldRuleCheck = nameRule) {
  const committedRows: Row[] = [];
  const committedAudit: RecordAuditInput[] = [];
  let pendingRows: Row[] = [];
  let pendingAudit: RecordAuditInput[] = [];
  const persist = vi.fn((row: Row) => {
    pendingRows.push(row);
  });
  const transactional = vi.fn(async <T>(cb: (em: EntityManager) => Promise<T>): Promise<T> => {
    pendingRows = [];
    pendingAudit = [];
    const result = await cb(fakeEm as unknown as EntityManager);
    committedRows.push(...pendingRows);
    committedAudit.push(...pendingAudit);
    return result;
  });
  const fakeEm = { persist, transactional };
  const fork = vi.fn(() => fakeEm);
  const orm = { em: { fork } } as unknown as MikroORM;
  const recordWithin = vi.fn((_em: EntityManager, entry: RecordAuditInput) => {
    pendingAudit.push(entry);
    return {} as never;
  });
  const audit = { recordWithin } as unknown as AuditPort;
  const events = new EventBus<Record<string, EventBase>>();
  const emit = vi.spyOn(events, 'emit');
  const eventsRun = vi.spyOn(events, 'run');

  const admit = vi.fn(() => undefined);
  const observe = vi.fn(() => undefined);
  const entries: CommandMiddlewareEntry[] = [
    { id: 'hold', phase: 'admit', admit },
    { id: 'watch', phase: 'observe', observe },
  ];
  const middleware = new CommandMiddlewareRegistry({ log: { info: () => undefined, warn: () => undefined, error: () => undefined } });
  middleware.register('acme_mw', entries);
  const declarations: Array<CommandMiddlewareDeclaration & { moduleId: string }> = entries.map((entry) => ({
    moduleId: 'acme_mw',
    id: entry.id,
    phase: entry.phase,
    actions: '*',
  }));
  middleware.seal({ declarations, moduleDependencies: {}, origins: { acme_mw: 'deployment' } });

  const beforeCommit = vi.fn(() => undefined);
  const afterCommit = vi.fn(async () => undefined);
  const hooks = new CommandHookRegistry();
  hooks.register('acme_erp', [
    { id: 'sync', on: WIDGET_UPDATE, phase: 'beforeCommit', handler: beforeCommit },
    { id: 'deliver', on: WIDGET_UPDATE, phase: 'afterCommit', handler: afterCommit },
  ]);
  hooks.seal(composition());
  const checked: FieldRuleCheckContext[] = [];
  hooks.useFieldRuleCheck({
    permissionChecker: () => undefined,
    fieldRuleCheck: (action) =>
      action === 'widget.update'
        ? (ctx) => {
            checked.push(ctx);
            return check(ctx);
          }
        : undefined,
  });

  // `specs/189-command-middleware/` D-296.14 — sealed from the same declarations as the hook seal.
  const buyerSelfServiceGrants = new BuyerSelfServiceGrantRegistry();
  buyerSelfServiceGrants.seal(composition().buyerSelfServiceActions ?? []);
  const outboxWake = { wake: vi.fn(async () => undefined) };
  const bus = new CommandBus(orm, audit, events, { hooks, middleware, outboxWake, buyerSelfServiceGrants });
  return {
    bus,
    /** What `ctx.buyerSelfServiceGrant('widget.update')` answers `widgets`. */
    widgetGrant: buyerSelfServiceGrants.grant('widgets', 'widget.update'),
    hooks,
    checked,
    committedRows,
    committedAudit,
    spies: { fork, transactional, persist, recordWithin, emit, eventsRun, admit, observe, beforeCommit, afterCommit, wake: outboxWake.wake },
  };
}

const adminCtx: TenantContext = { mode: 'all', actor: { kind: 'admin', id: 'admin-1' } };
const systemCtx: TenantContext = { mode: 'system', actor: { kind: 'system' } };
const asAdmin = <T>(fn: () => Promise<T>): Promise<T> => runWithTenantContext(adminCtx, fn);

/** The real Command writing `name`: its hook data is what the probe carries. */
function updateWidget(name: string, overrides: Partial<Command<{ id: string; name: string }>> = {}): Command<{ id: string; name: string }> {
  return {
    action: 'widget.update',
    objectType: 'widget',
    objectId: 'w-1',
    async run({ em }) {
      (em as unknown as { persist(row: Row): void }).persist({ table: 'widgets', id: 'w-1' });
      return { result: { id: 'w-1', name }, after: { changedFields: ['name'] } };
    },
    hookData: (result) => ({ widget: result }),
    outboxData: (result) => ({ widgetId: result.id }),
    event: (result) => ({ eventName: 'widget.updated.v1', payload: { id: result.id } as never }),
    ...overrides,
  };
}

const probeOf = (name: string, extra: Partial<FieldRuleProbe> = {}): FieldRuleProbe => ({
  action: 'widget.update',
  objectType: 'widget',
  objectId: 'w-1',
  data: { widget: { id: 'w-1', name } },
  ...extra,
});

/** The refusal a promise settles with, or `undefined` when it resolves. */
async function refusalOf(promise: Promise<unknown>): Promise<HttpError | undefined> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    if (error instanceof HttpError) return error;
    throw error;
  }
}

const shapeOf = (error: HttpError | undefined) =>
  error === undefined ? undefined : { statusCode: error.statusCode, code: error.code, message: error.message, details: error.details };

describe('CommandBus.checkFieldRules — refusal parity with run (D-300.95)', () => {
  it.each([
    ['422 FIELD_RULE_VIOLATION', 'much too long a name'],
    ['403 FIELD_WRITE_FORBIDDEN', 'forbidden'],
  ])('refuses the same input as run with an identical %s: status, code, message and details', async (_label, name) => {
    const real = makeHarness();
    const probe = makeHarness();

    const fromRun = await refusalOf(asAdmin(() => real.bus.run(updateWidget(name))));
    const fromProbe = await refusalOf(asAdmin(() => probe.bus.checkFieldRules(probeOf(name))));

    expect(fromRun).toBeInstanceOf(HttpError);
    expect(shapeOf(fromProbe)).toEqual(shapeOf(fromRun));
    // The check saw the same context, field for field.
    expect(probe.checked).toEqual(real.checked);
    expect(real.committedAudit).toHaveLength(0);
  });

  it('admits what run admits, resolving with nothing', async () => {
    const real = makeHarness();
    const probe = makeHarness();
    await asAdmin(() => real.bus.run(updateWidget('fits')));
    await expect(asAdmin(() => probe.bus.checkFieldRules(probeOf('fits')))).resolves.toBeUndefined();
    expect(probe.checked).toEqual(real.checked);
  });

  it('keys the check on hookAction, as run does', async () => {
    const h = makeHarness();
    await asAdmin(() =>
      h.bus.checkFieldRules(probeOf('fits', { action: 'widget.update_name', hookAction: 'widget.update' })),
    );
    expect(h.checked.map((ctx) => ctx.action)).toEqual(['widget.update']);
  });

  it('refuses a hookAction run would refuse, before the check', async () => {
    const h = makeHarness();
    await expect(
      asAdmin(() => h.bus.checkFieldRules(probeOf('fits', { action: 'widget.update', hookAction: 'gadget.update' }))),
    ).rejects.toBeInstanceOf(InvalidHookActionError);
    expect(h.checked).toEqual([]);
  });

  it('resolves for an action with no field-rule check', async () => {
    const h = makeHarness();
    await expect(asAdmin(() => h.bus.checkFieldRules(probeOf('much too long a name', { action: 'widget.other' })))).resolves.toBeUndefined();
    expect(h.checked).toEqual([]);
  });
});

describe('CommandBus.checkFieldRules — no side effects (D-300.95)', () => {
  it.each([
    ['admitted', 'fits'],
    ['refused', 'much too long a name'],
  ])('asks no admit middleware, runs no module hook, and writes no audit entry, outbox row or event when %s', async (_label, name) => {
    const h = makeHarness();
    await refusalOf(asAdmin(() => h.bus.checkFieldRules(probeOf(name))));

    expect(h.checked).toHaveLength(1);
    expect(h.spies.admit).not.toHaveBeenCalled();
    expect(h.spies.observe).not.toHaveBeenCalled();
    expect(h.spies.beforeCommit).not.toHaveBeenCalled();
    expect(h.spies.afterCommit).not.toHaveBeenCalled();
    expect(h.spies.recordWithin).not.toHaveBeenCalled();
    expect(h.spies.persist).not.toHaveBeenCalled();
    expect(h.spies.transactional).not.toHaveBeenCalled();
    expect(h.spies.emit).not.toHaveBeenCalled();
    expect(h.spies.eventsRun).not.toHaveBeenCalled();
    expect(h.spies.wake).not.toHaveBeenCalled();
    expect(h.committedAudit).toEqual([]);
    expect(h.committedRows).toEqual([]);
  });

  it('the same harness under run does call every one of them, so the spies measure something', async () => {
    const h = makeHarness();
    await asAdmin(() => h.bus.run(updateWidget('fits')));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.spies.admit).toHaveBeenCalledTimes(1);
    expect(h.spies.beforeCommit).toHaveBeenCalledTimes(1);
    expect(h.spies.recordWithin).toHaveBeenCalledTimes(1);
    expect(h.spies.emit).toHaveBeenCalledTimes(1);
    // The owner's row and one outbox row for the `afterCommit` handler.
    expect(h.spies.persist).toHaveBeenCalledTimes(2);
    expect(h.committedRows).toHaveLength(2);
  });
});

describe('CommandBus.checkFieldRules — tenancy and buyer self-service (D-300.95)', () => {
  it('fails closed without a tenant, before the check', async () => {
    const h = makeHarness();
    await runWithoutTenantContext(async () => {
      await expect(h.bus.checkFieldRules(probeOf('fits'))).rejects.toThrow(MissingTenantContextError);
    });
    expect(h.checked).toEqual([]);
  });

  it('passes the actor run would resolve', async () => {
    const h = makeHarness();
    await runWithTenantContext(systemCtx, () => h.bus.checkFieldRules(probeOf('fits')));
    expect(h.checked[0]).toMatchObject({ actor: { kind: 'system' }, buyerSelfService: false });
  });

  it('refuses a buyerSelfService no module declares, before the check', async () => {
    const h = makeHarness();
    await expect(
      runWithTenantContext(systemCtx, () =>
        h.bus.checkFieldRules(probeOf('fits', { action: 'widget.import', buyerSelfService: h.widgetGrant })),
      ),
    ).rejects.toBeInstanceOf(UndeclaredBuyerSelfServiceActionError);
    expect(h.checked).toEqual([]);
  });

  it('hands a declared buyerSelfService to the check', async () => {
    const h = makeHarness();
    await runWithTenantContext(systemCtx, () => h.bus.checkFieldRules(probeOf('fits', { buyerSelfService: h.widgetGrant })));
    expect(h.checked.map((ctx) => ctx.buyerSelfService)).toEqual([true]);
  });

  it('refuses a bare `true` on a declared action, as run does (189 D-296.14)', async () => {
    const h = makeHarness();
    const bare = { buyerSelfService: true } as unknown as Partial<FieldRuleProbe>;
    await expect(runWithTenantContext(systemCtx, () => h.bus.checkFieldRules(probeOf('fits', bare)))).rejects.toMatchObject({
      statusCode: 500,
      code: 'COMMAND_BUYER_SELF_SERVICE_UNBOUND',
    });
    expect(h.checked).toEqual([]);
  });
});

describe('CommandBus.checkFieldRules — the projection step (D-300.95)', () => {
  it('derives with no extensions, agrees on a read fork outside any transaction, and re-paths the check', async () => {
    const h = makeHarness();
    const derived: unknown[] = [];
    const agreed: FieldAgreementContext[] = [];
    const order: string[] = [];
    h.hooks.useFieldProjections({
      fieldProjection: (action) =>
        action === 'widget.update'
          ? {
              derive: (ctx) => {
                derived.push({ extensions: ctx.extensions, fieldInput: ctx.fieldInput });
                return {
                  projected: new Map([['name', 'extensions.acme_erp.label']]),
                  agree: async (agreement) => {
                    order.push('agree');
                    agreed.push(agreement);
                  },
                };
              },
            }
          : undefined,
    });

    await asAdmin(() => h.bus.checkFieldRules(probeOf('fits')));

    expect(derived).toEqual([{ extensions: undefined, fieldInput: undefined }]);
    expect(agreed).toHaveLength(1);
    expect(agreed[0]).toMatchObject({ action: 'widget.update', objectType: 'widget', objectId: 'w-1', data: probeOf('fits').data });
    expect(h.spies.fork).toHaveBeenCalledTimes(1);
    expect(h.spies.transactional).not.toHaveBeenCalled();
    expect(h.checked[0]!.projected).toEqual(new Map([['name', 'extensions.acme_erp.label']]));
  });
});
