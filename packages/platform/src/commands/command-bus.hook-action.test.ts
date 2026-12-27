import { describe, expect, it } from 'vitest';
import type { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import { hookableAction, type OutboxData } from '@endora-commerce/contracts';
import { BuyerSelfServiceGrantRegistry } from './buyer-self-service-grant.js';
import { CommandBus } from './command-bus.js';
import type { Command } from './command.js';
import { CommandHookRegistry, type CommandHookCompositionInput } from './hooks/registry.js';
import { InvalidHookActionError, UndeclaredBuyerSelfServiceActionError } from './hooks/errors.js';
import type {
  AfterCommitContext,
  CommandHookContext,
  FieldProjectionStepContext,
  FieldRuleCheckContext,
} from './hooks/types.js';
import { CommandMiddlewareRegistry } from './middleware/registry.js';
import type { CommandAdmissionMeta, CommandRunOutcome } from './middleware/types.js';
import { CommandOutboxEntry } from './outbox/command-outbox-entry.entity.js';
import { drainCommandOutbox } from './outbox/drain.js';
import type { ClaimedOutboxRow, OutboxStore } from './outbox/store.js';
import { EventBus, type EventBase } from '../events/bus.js';
import { HttpError } from '../http/error-envelope.js';
import type { AuditPort, RecordAuditInput } from '../kernel/ports/audit.js';
import { runWithTenantContext, type TenantContext } from '../tenancy/tenant-context.js';

/**
 * Issue #1887 — `Command.hookAction`: a Command's hook key may differ from its
 * audit action, so several audit actions (`order.place`,
 * `order.place_on_behalf`, `order.place_via_api_key`) share ONE hookable
 * action. Hooks, outbox rows, the drain and the hook-cycle bound follow the
 * hook key; the audit entry, the domain event, middleware admission and
 * `observe` keep the audit action.
 *
 * Fixtures use neutral names (`gadget.*`); no orders code is involved.
 */

const ORG_ID = '7a4f3e2d-1c0b-4a9e-8d7c-6b5a4f3e2d1c';

interface GadgetOutbox {
  readonly [key: string]: string | null;
  readonly organizationId: string;
  readonly origin: string;
}
const GADGET_PLACE = hookableAction<{ id: string; origin: string }, GadgetOutbox>('gadget.place', 'gadget', [
  'beforeCommit',
  'afterCommit',
]);

function composition(options: { buyerSelfServiceActions?: readonly string[] } = {}): CommandHookCompositionInput {
  return {
    hookableActions: [
      { moduleId: 'gadgets', action: 'gadget.place', objectType: 'gadget', phases: ['beforeCommit', 'afterCommit'] },
    ],
    moduleDependencies: { gadgets: [], acme_erp: ['gadgets'] },
    commandHookOrder: {},
    buyerSelfServiceActions: (options.buyerSelfServiceActions ?? []).map((action) => ({ moduleId: 'gadgets', action })),
  };
}

function makeHarness(options: { middleware?: CommandMiddlewareRegistry } = {}) {
  const committed: unknown[] = [];
  const committedAudit: RecordAuditInput[] = [];
  const emitted: string[] = [];
  let pending: unknown[] = [];
  let pendingAudit: RecordAuditInput[] = [];
  const fakeEm = {
    persist(row: unknown) {
      pending.push(row);
    },
    async transactional<T>(cb: (em: EntityManager) => Promise<T>): Promise<T> {
      pending = [];
      pendingAudit = [];
      const result = await cb(fakeEm as unknown as EntityManager);
      committed.push(...pending);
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
  const registry = new CommandHookRegistry();
  // `specs/189-command-middleware/` D-296.14 — sealed by a test that claims buyer self-service.
  const grants = new BuyerSelfServiceGrantRegistry();
  const events = new EventBus<Record<string, EventBase>>();
  for (const name of ['gadget.placed', 'gadget.placed_on_behalf']) {
    events.on(name as never, () => void emitted.push(name));
  }
  const bus = new CommandBus(orm, audit, events, {
    hooks: registry,
    buyerSelfServiceGrants: grants,
    getRequestMeta: () => ({ requestId: 'req-1' }),
    ...(options.middleware ? { middleware: options.middleware } : {}),
  });
  const outboxRows = (): CommandOutboxEntry[] =>
    committed.filter((row): row is CommandOutboxEntry => row instanceof CommandOutboxEntry);
  return { bus, registry, grants, committedAudit, outboxRows, emitted };
}

const adminCtx: TenantContext = { mode: 'all', actor: { kind: 'admin', id: 'admin-1' } };
const run = <T>(fn: () => Promise<T>): Promise<T> => runWithTenantContext(adminCtx, fn);

/** A Command whose audit action is `action` and whose hook key is `gadget.place`. */
function placeGadget(action: string, id = 'g-1', overrides: Partial<Command<{ id: string; origin: string }>> = {}) {
  const origin = action === 'gadget.place' ? 'self' : 'on_behalf';
  const command: Command<{ id: string; origin: string }> = {
    action,
    hookAction: 'gadget.place',
    objectType: 'gadget',
    objectId: id,
    async run() {
      return { result: { id, origin }, after: { origin } };
    },
    event: () => ({ eventName: action === 'gadget.place' ? 'gadget.placed' : 'gadget.placed_on_behalf', payload: {} as EventBase }),
    hookData: (result) => result,
    outboxData: () => ({ organizationId: ORG_ID, origin }),
    ...overrides,
  };
  return command;
}

/** The smallest store that hands the drain the bus's committed rows. */
function storeOver(rows: readonly CommandOutboxEntry[]): OutboxStore & { delivered: Set<string>; dead: Set<string> } {
  const delivered = new Set<string>();
  const dead = new Set<string>();
  let claimed = false;
  return {
    delivered,
    dead,
    hasWork: async () => !claimed,
    reclaimExpiredLeases: async () => 0,
    async claim() {
      if (claimed) return [];
      claimed = true;
      return rows.map(
        (row, i): ClaimedOutboxRow => ({
          id: row.id,
          sequence: i + 1,
          action: row.action,
          objectType: row.objectType,
          objectId: row.objectId,
          organizationId: row.organizationId,
          hookModule: row.hookModule,
          hookId: row.hookId,
          data: row.data,
          actorKind: row.actorKind,
          actorAdminUserId: row.actorAdminUserId,
          impersonatedCustomerAccountId: row.impersonatedCustomerAccountId,
          actorCustomerAccountId: row.actorCustomerAccountId,
          requestId: row.requestId,
          createdAt: row.createdAt,
          attempts: 1,
        }),
      );
    },
    markDelivered: async (row) => void delivered.add(row.id),
    markRetry: async () => undefined,
    markDead: async (row) => void dead.add(row.id),
    release: async () => undefined,
    purge: async () => ({ delivered: 0, dead: 0 }),
  };
}

const silentLog = { info: () => undefined, warn: () => undefined, error: () => undefined };

describe('CommandBus — Command.hookAction (issue #1887)', () => {
  it('audits the audit action, runs the hook-key hooks, writes hook-key outbox rows the drain delivers', async () => {
    const h = makeHarness();
    const beforeSeen: Array<Pick<CommandHookContext<unknown>, 'action' | 'data'>> = [];
    const afterSeen: Array<Pick<AfterCommitContext<OutboxData>, 'action' | 'data'>> = [];
    h.registry.register('acme_erp', [
      {
        id: 'check',
        on: GADGET_PLACE,
        phase: 'beforeCommit',
        handler: (ctx) => void beforeSeen.push({ action: ctx.action, data: ctx.data }),
      },
      {
        id: 'notify',
        on: GADGET_PLACE,
        phase: 'afterCommit',
        handler: async (ctx) => void afterSeen.push({ action: ctx.action, data: ctx.data }),
      },
    ]);
    h.registry.seal(composition());

    await run(() => h.bus.run(placeGadget('gadget.place_on_behalf')));

    expect(h.committedAudit.map((entry) => entry.action)).toEqual(['gadget.place_on_behalf']);
    expect(h.emitted).toEqual(['gadget.placed_on_behalf']);
    expect(beforeSeen).toEqual([{ action: 'gadget.place', data: { id: 'g-1', origin: 'on_behalf' } }]);
    const rows = h.outboxRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: 'gadget.place', objectType: 'gadget', hookModule: 'acme_erp', hookId: 'notify' });

    const store = storeOver(rows);
    const result = await drainCommandOutbox({ store, handlers: h.registry, log: silentLog });

    expect(result).toMatchObject({ delivered: 1, dead: 0 });
    expect(store.dead.size).toBe(0);
    expect(afterSeen).toEqual([{ action: 'gadget.place', data: { organizationId: ORG_ID, origin: 'on_behalf' } }]);
  });

  it('accepts an extension key claimed on the hook key, and names the hook key when hookData is missing', async () => {
    const h = makeHarness();
    h.registry.register('acme_erp', [{ id: 'check', on: GADGET_PLACE, phase: 'beforeCommit', handler: () => undefined }]);
    h.registry.seal(composition());

    await run(() => h.bus.run(placeGadget('gadget.place_on_behalf', 'g-1', { extensions: { acme_erp: { code: 'x' } } })));
    expect(h.committedAudit).toHaveLength(1);

    const { hookData: _omit, ...withoutHookData } = placeGadget('gadget.place_on_behalf');
    const err = await run(() => h.bus.run(withoutHookData)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(err).toMatchObject({ code: 'COMMAND_HOOK_DATA_MISSING' });
    expect((err as Error).message).toContain("'gadget.place'");
  });

  it('detects a hook cycle across two audit actions that share one hook key', async () => {
    const h = makeHarness();
    h.registry.register('acme_erp', [
      {
        id: 'resubmit',
        on: GADGET_PLACE,
        phase: 'beforeCommit',
        handler: async (ctx) => {
          // A sibling Command: another audit action, the same hook key.
          if (ctx.objectId === 'g-1') await ctx.run(placeGadget('gadget.place_on_behalf', 'g-2'));
        },
      },
    ]);
    h.registry.seal(composition());

    const err = await run(() => h.bus.run(placeGadget('gadget.place', 'g-1'))).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(HttpError);
    expect(err).toMatchObject({ statusCode: 500, code: 'COMMAND_HOOK_CYCLE' });
    expect((err as Error).message).toContain("'gadget.place'");
    expect(h.committedAudit).toEqual([]);
  });

  it('shows middleware admit and observe the audit action, never the hook key', async () => {
    const admitted: CommandAdmissionMeta[] = [];
    const observed: CommandRunOutcome[] = [];
    const middleware = new CommandMiddlewareRegistry({ log: silentLog });
    middleware.register('acme_mw', [
      { id: 'gate', phase: 'admit', admit: (meta) => void admitted.push(meta) },
      { id: 'timing', phase: 'observe', observe: (outcome) => void observed.push(outcome) },
    ]);
    middleware.seal({
      declarations: [
        { moduleId: 'acme_mw', id: 'gate', phase: 'admit', actions: ['gadget.place_on_behalf'] },
        { moduleId: 'acme_mw', id: 'timing', phase: 'observe', actions: ['gadget.place_on_behalf'] },
      ],
      moduleDependencies: {},
      origins: { acme_mw: 'deployment' },
    });
    const h = makeHarness({ middleware });
    h.registry.register('acme_erp', [{ id: 'check', on: GADGET_PLACE, phase: 'beforeCommit', handler: () => undefined }]);
    h.registry.seal(composition());

    await run(() => h.bus.run(placeGadget('gadget.place_on_behalf')));
    await middleware.settled();

    expect(admitted.map((meta) => meta.action)).toEqual(['gadget.place_on_behalf']);
    expect(admitted[0]).not.toHaveProperty('hookAction');
    expect(observed).toHaveLength(1);
    expect(observed[0]!.root.action).toBe('gadget.place_on_behalf');
    expect(observed[0]!.commands.map((entry) => entry.action)).toEqual(['gadget.place_on_behalf']);
  });

  it('admits buyerSelfService on the declared hook key, and refuses it when only the audit action is declared', async () => {
    const allowed = makeHarness();
    allowed.registry.seal(composition({ buyerSelfServiceActions: ['gadget.place'] }));
    allowed.grants.seal(composition({ buyerSelfServiceActions: ['gadget.place'] }).buyerSelfServiceActions ?? []);
    // 189 D-296.14 — the grant is minted for the hook key, and bound against it.
    const placeGrant = allowed.grants.grant('gadgets', 'gadget.place');
    await run(() => allowed.bus.run(placeGadget('gadget.place_on_behalf', 'g-1', { buyerSelfService: placeGrant })));
    expect(allowed.committedAudit.map((entry) => entry.action)).toEqual(['gadget.place_on_behalf']);

    const refused = makeHarness();
    refused.registry.seal(composition({ buyerSelfServiceActions: ['gadget.place_on_behalf'] }));
    refused.grants.seal(composition({ buyerSelfServiceActions: ['gadget.place_on_behalf'] }).buyerSelfServiceActions ?? []);
    const auditActionGrant = refused.grants.grant('gadgets', 'gadget.place_on_behalf');
    const err = await run(() => refused.bus.run(placeGadget('gadget.place_on_behalf', 'g-1', { buyerSelfService: auditActionGrant }))).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(UndeclaredBuyerSelfServiceActionError);
    expect(err).toMatchObject({ action: 'gadget.place' });
    expect(refused.committedAudit).toEqual([]);
  });

  it('looks the field-rule check up by the hook key and hands it the hook key', async () => {
    const h = makeHarness();
    h.registry.seal(composition());
    const seen: FieldRuleCheckContext[] = [];
    h.registry.useFieldRuleCheck({
      permissionChecker: () => undefined,
      fieldRuleCheck: (action) => (action === 'gadget.place' ? (ctx) => void seen.push(ctx) : undefined),
    });

    await run(() => h.bus.run(placeGadget('gadget.place_on_behalf')));

    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ action: 'gadget.place', objectType: 'gadget', objectId: 'g-1' });
    expect(h.committedAudit.map((entry) => entry.action)).toEqual(['gadget.place_on_behalf']);
  });

  it('looks the projection step up by the hook key and hands it the hook key', async () => {
    const h = makeHarness();
    h.registry.seal(composition());
    const derived: FieldProjectionStepContext[] = [];
    h.registry.useFieldProjections({
      fieldProjection: (action) =>
        action === 'gadget.place'
          ? {
              derive: (ctx) => {
                derived.push(ctx);
                return undefined;
              },
            }
          : undefined,
    });

    await run(() => h.bus.run(placeGadget('gadget.place_on_behalf')));

    expect(derived.map((ctx) => ctx.action)).toEqual(['gadget.place']);
  });

  describe('validating hookAction before anything is written', () => {
    async function attempt(command: Command<unknown>, options: { registry?: boolean } = {}) {
      const h = makeHarness();
      let ran = false;
      h.registry.register('acme_erp', [{ id: 'check', on: GADGET_PLACE, phase: 'beforeCommit', handler: () => undefined }]);
      h.registry.seal(composition());
      const bus =
        options.registry === false
          ? new CommandBus(
              { em: { fork: () => ({ transactional: (cb: (em: unknown) => unknown) => cb({ persist: () => undefined }) }) } } as unknown as MikroORM,
              { recordWithin: () => ({}) as never } as unknown as AuditPort,
              new EventBus<Record<string, EventBase>>(),
            )
          : h.bus;
      const err = await run(() =>
        bus.run({
          ...command,
          async run(ctx) {
            ran = true;
            return command.run(ctx);
          },
        }),
      ).then(
        () => undefined,
        (e: unknown) => e,
      );
      return { err, ran, audit: h.committedAudit, outbox: h.outboxRows() };
    }

    it('refuses a hookAction that no composed module declares hookable (a typo)', async () => {
      const { err, ran, audit, outbox } = await attempt(placeGadget('gadget.place_on_behalf', 'g-1', { hookAction: 'gadget.plcae' }));
      expect(err).toBeInstanceOf(InvalidHookActionError);
      expect(err).toMatchObject({ action: 'gadget.place_on_behalf', hookAction: 'gadget.plcae', reason: 'undeclared' });
      expect(ran).toBe(false);
      expect(audit).toEqual([]);
      expect(outbox).toEqual([]);
    });

    it('refuses a hookAction in another namespace than the audit action, even a declared one', async () => {
      const { err, ran } = await attempt(placeGadget('widget.place_on_behalf', 'g-1'));
      expect(err).toBeInstanceOf(InvalidHookActionError);
      expect(err).toMatchObject({ action: 'widget.place_on_behalf', hookAction: 'gadget.place', reason: 'namespace' });
      expect(ran).toBe(false);
    });

    it('refuses a hookAction that is not hookable-action syntax, with or without a registry', async () => {
      for (const registry of [true, false]) {
        const { err, ran } = await attempt(placeGadget('gadget.place_on_behalf', 'g-1', { hookAction: 'gadget.Place' }), { registry });
        expect(err).toBeInstanceOf(InvalidHookActionError);
        expect(err).toMatchObject({ hookAction: 'gadget.Place', reason: 'syntax' });
        expect(ran).toBe(false);
      }
    });

    it('refuses a hookAction in a child Command before the child writes', async () => {
      const h = makeHarness();
      h.registry.seal(composition());
      let childRan = false;
      const child: Command<{ id: string; origin: string }> = {
        ...placeGadget('gadget.place_on_behalf', 'g-1', { hookAction: 'gadget.plcae' }),
        async run() {
          childRan = true;
          return { result: { id: 'g-1', origin: 'on_behalf' } };
        },
      };
      const parent: Command<null> = {
        action: 'gadget.batch',
        objectType: 'gadget',
        objectId: 'batch-1',
        async run(ctx) {
          await ctx.run!(child);
          return { result: null };
        },
      };
      const err = await run(() => h.bus.run(parent)).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(InvalidHookActionError);
      expect(childRan).toBe(false);
      expect(h.committedAudit).toEqual([]);
    });

    it('refuses a root hookAction before middleware admits it', async () => {
      const admitted: string[] = [];
      const middleware = new CommandMiddlewareRegistry({ log: silentLog });
      middleware.register('acme_mw', [{ id: 'gate', phase: 'admit', admit: (meta) => void admitted.push(meta.action) }]);
      middleware.seal({
        declarations: [{ moduleId: 'acme_mw', id: 'gate', phase: 'admit', actions: ['gadget.place_on_behalf'] }],
        moduleDependencies: {},
        origins: { acme_mw: 'deployment' },
      });
      const h = makeHarness({ middleware });
      h.registry.seal(composition());
      const err = await run(() => h.bus.run(placeGadget('gadget.place_on_behalf', 'g-1', { hookAction: 'gadget.plcae' }))).catch(
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(InvalidHookActionError);
      expect(admitted).toEqual([]);
      expect(h.committedAudit).toEqual([]);
    });

    it('accepts a declared hookAction in the audit action’s namespace', async () => {
      const { err, ran, audit } = await attempt(placeGadget('gadget.place_on_behalf'));
      expect(err).toBeUndefined();
      expect(ran).toBe(true);
      expect(audit.map((entry) => entry.action)).toEqual(['gadget.place_on_behalf']);
    });
  });
});
