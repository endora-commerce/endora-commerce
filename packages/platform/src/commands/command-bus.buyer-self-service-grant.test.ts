import { describe, expect, it } from 'vitest';
import type { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import { ERROR_CODES, type ModuleOrigin } from '@endora-commerce/contracts';
import { BuyerSelfServiceCallGrantRegistry } from './buyer-self-service-call-grant.js';
import { BuyerSelfServiceGrantRegistry, type BuyerSelfServiceGrant } from './buyer-self-service-grant.js';
import { CommandBus, type FieldRuleProbe } from './command-bus.js';
import type { Command } from './command.js';
import { UndeclaredBuyerSelfServiceActionError } from './hooks/errors.js';
import { CommandHookRegistry } from './hooks/registry.js';
import type { FieldRuleCheckContext } from './hooks/types.js';
import { CommandMiddlewareRegistry } from './middleware/registry.js';
import { EventBus, type EventBase } from '../events/bus.js';
import type { AuditPort, RecordAuditInput } from '../kernel/ports/audit.js';
import { runWithTenantContext, type TenantContext } from '../tenancy/tenant-context.js';

/**
 * `specs/189-command-middleware/` D-296.14, FR-065 (issue #2172): a Command is
 * buyer self-service only when its `buyerSelfService` is the grant the kernel
 * minted for its own hook key, for the module whose manifest lists that key in
 * `buyerSelfServiceActions`. A bare `true`, a copy, another module's grant and
 * a grant from another composition are refused
 * `500 COMMAND_BUYER_SELF_SERVICE_UNBOUND` — the root before admission and
 * before its transaction, a child before its admission, with or without
 * middleware composed, and by `checkFieldRules` exactly as by `run`. Children
 * inherit a bound root's claim; a child that sets one needs its own grant.
 */

const UNBOUND = ERROR_CODES.COMMAND_BUYER_SELF_SERVICE_UNBOUND;
const DECLARED = [
  { moduleId: 'widgets', action: 'widget.register' },
  { moduleId: 'widgets', action: 'widget.update' },
  { moduleId: 'gadgets', action: 'gadget.register' },
] as const;

interface Row {
  readonly table: string;
  readonly id: string;
}

function makeHarness(options: { readonly middleware?: boolean; readonly grants?: boolean } = {}) {
  const calls: string[] = [];
  const committedRows: Row[] = [];
  const committedAudit: RecordAuditInput[] = [];
  let pendingRows: Row[] = [];
  let pendingAudit: RecordAuditInput[] = [];
  const fakeEm = {
    persist(row: Row) {
      pendingRows.push(row);
    },
    async transactional<T>(cb: (em: EntityManager) => Promise<T>): Promise<T> {
      calls.push('transactional');
      pendingRows = [];
      pendingAudit = [];
      const result = await cb(fakeEm as unknown as EntityManager);
      committedRows.push(...pendingRows);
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

  const hooks = new CommandHookRegistry();
  hooks.seal({
    hookableActions: [
      { moduleId: 'widgets', action: 'widget.update', objectType: 'widget', phases: ['beforeCommit'] },
      { moduleId: 'widgets', action: 'widget.import', objectType: 'widget', phases: ['beforeCommit'] },
    ],
    moduleDependencies: { widgets: [], gadgets: [] },
    commandHookOrder: {},
    buyerSelfServiceActions: DECLARED,
  });
  const seen: [string, boolean][] = [];
  hooks.useFieldRuleCheck({
    permissionChecker: () => undefined,
    fieldRuleCheck: (action) =>
      ['widget.update', 'widget.import', 'widget.register', 'gadget.register'].includes(action)
        ? (ctx: FieldRuleCheckContext) => void seen.push([`${ctx.action}:${ctx.objectId}`, ctx.buyerSelfService])
        : undefined,
  });

  const grants = new BuyerSelfServiceGrantRegistry();
  grants.seal(DECLARED);

  const log = { info: () => {}, warn: () => {}, error: () => {} };
  const middleware = new CommandMiddlewareRegistry({ log });
  if (options.middleware) {
    // A deployment's catch-all admit that records every Command it is asked about and admits it.
    middleware.register('acme_hold', [
      {
        id: 'record',
        phase: 'admit',
        admit: (meta) => {
          calls.push(`admit:${meta.action}`);
        },
      },
    ]);
    const origins: Record<string, ModuleOrigin> = { acme_hold: 'deployment' };
    middleware.seal({
      declarations: [{ moduleId: 'acme_hold', id: 'record', phase: 'admit', actions: '*' }],
      moduleDependencies: {},
      origins,
    });
  }

  const bus = new CommandBus(orm, audit, new EventBus<Record<string, EventBase>>(), {
    hooks,
    ...(options.middleware ? { middleware } : {}),
    ...(options.grants === false ? {} : { buyerSelfServiceGrants: grants }),
  });
  /** What `ctx.buyerSelfServiceGrant(action)` answers the owner of `action`. */
  const grantOf = (action: string): BuyerSelfServiceGrant => {
    const owner = DECLARED.find((entry) => entry.action === action)!;
    return grants.grant(owner.moduleId, action);
  };
  return { bus, grants, grantOf, calls, seen, committedRows, committedAudit };
}

const systemCtx: TenantContext = { mode: 'system', actor: { kind: 'system' } };
const asSystem = <T>(fn: () => Promise<T>): Promise<T> => runWithTenantContext(systemCtx, fn);

type Claim = BuyerSelfServiceGrant | true | undefined;

/** A widget write of `action`, claiming `claim` (a bare `true` is a pre-0.114.0 caller), running `children`. */
function write(action: string, claim: Claim, children: Command<unknown>[] = [], id = 'w-1', ran?: string[]): Command<string> {
  return {
    action,
    objectType: action.split('.')[0]!,
    objectId: id,
    ...(claim === undefined ? {} : { buyerSelfService: claim as BuyerSelfServiceGrant }),
    hookData: () => ({ widget: { id } }),
    async run(ctx) {
      ran?.push(`${action}:${id}`);
      (ctx.em as unknown as { persist(row: Row): void }).persist({ table: action, id });
      for (const child of children) await ctx.run!(child);
      return { result: id, after: null };
    },
  };
}

async function refusal(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a refusal');
}

describe('CommandBus — buyer self-service is bound to its grant (189 D-296.14, FR-065; issue #2172)', () => {
  it("runs the declaring module's own Command with its grant, tells the check, and a child inherits it", async () => {
    const h = makeHarness();
    const child = write('widget.update', undefined, [], 'child');
    await asSystem(() => h.bus.run(write('widget.register', h.grantOf('widget.register'), [child], 'root')));
    expect(h.seen).toEqual([
      ['widget.update:child', true],
      ['widget.register:root', true],
    ]);
    expect(h.committedAudit.map((entry) => entry.action)).toEqual(['widget.update', 'widget.register']);
  });

  it('runs a Command without a claim bound by the rules, as before', async () => {
    const h = makeHarness();
    await asSystem(() => h.bus.run(write('widget.update', undefined)));
    expect(h.seen).toEqual([['widget.update:w-1', false]]);
  });

  describe.each([
    ['without middleware', false],
    ['with middleware composed', true],
  ])('a forged root claim, %s', (_label, withMiddleware) => {
    it.each<[string, (h: ReturnType<typeof makeHarness>) => Claim]>([
      ['a bare `true`', () => true],
      ['a copy of the right shape', () => Object.freeze({ action: 'widget.register', moduleId: 'widgets' }) as unknown as BuyerSelfServiceGrant],
      ["module gadgets' grant on module widgets' action", (h) => h.grantOf('gadget.register')],
      ["the same module's grant for another of its actions", (h) => h.grantOf('widget.update')],
      ['a grant another composition minted', () => {
        const other = new BuyerSelfServiceGrantRegistry();
        other.seal(DECLARED);
        return other.grant('widgets', 'widget.register');
      }],
      // `specs/189-command-middleware/` D-296.15 — a caller's grant proves a
      // port call; the bus never takes it as the Command's claim.
      ["a caller's call grant for the same action", () => {
        const calls = new BuyerSelfServiceCallGrantRegistry();
        calls.seal({ calls: [{ moduleId: 'gadgets', action: 'widget.register', edges: ['widgets'] }], owners: DECLARED });
        return calls.grant('gadgets', 'widget.register') as unknown as BuyerSelfServiceGrant;
      }],
    ])('is refused %s before admission and before the transaction, writing nothing', async (_name, claim) => {
      const h = makeHarness({ middleware: withMiddleware });
      const ran: string[] = [];
      const error = await refusal(asSystem(() => h.bus.run(write('widget.register', claim(h), [], 'w-1', ran))));
      expect(error).toMatchObject({ statusCode: 500, code: UNBOUND });
      expect(ran).toEqual([]);
      expect(h.calls).toEqual([]);
      expect(h.seen).toEqual([]);
      expect(h.committedAudit).toEqual([]);
      expect(h.committedRows).toEqual([]);
    });
  });

  it('refuses a grant on an action no manifest declares, before the Command runs', async () => {
    const h = makeHarness();
    const ran: string[] = [];
    const error = await refusal(asSystem(() => h.bus.run(write('widget.import', h.grantOf('widget.update'), [], 'w-1', ran))));
    expect(error).toBeInstanceOf(UndeclaredBuyerSelfServiceActionError);
    expect(ran).toEqual([]);
    expect(h.committedAudit).toEqual([]);
  });

  it('refuses a bare `true` on an undeclared action as undeclared, as before', async () => {
    const h = makeHarness();
    await expect(asSystem(() => h.bus.run(write('widget.import', true)))).rejects.toBeInstanceOf(UndeclaredBuyerSelfServiceActionError);
  });

  it('fails closed on a bus with no grant registry: even a minted grant is refused', async () => {
    const h = makeHarness({ grants: false });
    await expect(asSystem(() => h.bus.run(write('widget.register', h.grantOf('widget.register'))))).rejects.toMatchObject({ code: UNBOUND });
    expect(h.committedAudit).toEqual([]);
  });

  describe.each([
    ['without middleware', false],
    ['with middleware composed', true],
  ])('a child, %s', (_label, withMiddleware) => {
    it('carrying a forged claim under a bound root is refused before its admission, rolling the root back', async () => {
      const h = makeHarness({ middleware: withMiddleware });
      const ran: string[] = [];
      const child = write('gadget.register', h.grantOf('widget.update'), [], 'child', ran);
      const error = await refusal(asSystem(() => h.bus.run(write('widget.register', h.grantOf('widget.register'), [child], 'root', ran))));
      expect(error).toMatchObject({ code: UNBOUND });
      expect(ran).toEqual(['widget.register:root']);
      expect(h.calls.filter((call) => call.startsWith('admit:'))).toEqual(withMiddleware ? ['admit:widget.register'] : []);
      expect(h.committedAudit).toEqual([]);
    });

    it('carrying a bare `true` under an unclaimed root is refused', async () => {
      const h = makeHarness({ middleware: withMiddleware });
      const child = write('gadget.register', true, [], 'child');
      await expect(asSystem(() => h.bus.run(write('widget.update', undefined, [child], 'root')))).rejects.toMatchObject({ code: UNBOUND });
      expect(h.committedAudit).toEqual([]);
    });

    it('carrying its own grant under an unclaimed root runs exempt, and the root stays bound', async () => {
      const h = makeHarness({ middleware: withMiddleware });
      const child = write('gadget.register', h.grantOf('gadget.register'), [], 'child');
      await asSystem(() => h.bus.run(write('widget.update', undefined, [child], 'root')));
      expect(h.seen).toEqual([
        ['gadget.register:child', true],
        ['widget.update:root', false],
      ]);
    });
  });

  describe('checkFieldRules — the dry run agrees with run (Q7)', () => {
    const probe = (action: string, claim: Claim): FieldRuleProbe => ({
      action,
      objectType: action.split('.')[0]!,
      objectId: 'w-1',
      data: { widget: { id: 'w-1' } },
      ...(claim === undefined ? {} : { buyerSelfService: claim as BuyerSelfServiceGrant }),
    });

    it.each<[string, string, (h: ReturnType<typeof makeHarness>) => Claim]>([
      ['its own grant', 'widget.register', (h) => h.grantOf('widget.register')],
      ['no claim', 'widget.update', () => undefined],
      ['a bare `true`', 'widget.register', () => true],
      ["another module's grant", 'widget.register', (h) => h.grantOf('gadget.register')],
      ['a grant on an undeclared action', 'widget.import', (h) => h.grantOf('widget.update')],
    ])('with %s, refuses or passes exactly as run does', async (_name, action, claim) => {
      const dry = makeHarness();
      const wet = makeHarness();
      const outcome = async (promise: Promise<unknown>) => {
        try {
          await promise;
          return 'passed';
        } catch (error) {
          return (error as { code?: string; name?: string }).code ?? (error as Error).name;
        }
      };
      const dryRun = await outcome(asSystem(() => dry.bus.checkFieldRules(probe(action, claim(dry)))));
      const run = await outcome(asSystem(() => wet.bus.run(write(action, claim(wet)))));
      expect(dryRun).toBe(run);
      expect(dry.seen).toEqual(wet.seen);
      expect(dry.committedAudit).toEqual([]);
    });
  });
});
