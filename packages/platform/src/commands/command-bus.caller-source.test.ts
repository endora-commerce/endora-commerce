import { describe, expect, it } from 'vitest';
import type { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import { hookableAction } from '@endora-commerce/contracts';
import { CommandBus } from './command-bus.js';
import type { Command } from './command.js';
import { CommandHookRegistry } from './hooks/registry.js';
import { EventBus, type EventBase } from '../events/bus.js';
import { HttpError } from '../http/error-envelope.js';
import type { AuditPort, RecordAuditInput } from '../kernel/ports/audit.js';
import { runWithTenantContext, type TenantContext } from '../tenancy/tenant-context.js';

/**
 * Issue #2672 — the code a port caller names itself with is recorded as the
 * entry's own `callerSource`, beside the actor, and never inside the
 * after-state, where it replaced a field of the record that happened to be
 * called `source`.
 */

function makeHarness(options: { hooks?: CommandHookRegistry } = {}) {
  const audit: RecordAuditInput[] = [];
  const fakeEm = {
    async transactional<T>(cb: (em: EntityManager) => Promise<T>): Promise<T> {
      return cb(fakeEm as unknown as EntityManager);
    },
  };
  const fakeOrm = { em: { fork: () => fakeEm } } as unknown as MikroORM;
  const port = {
    recordWithin(_em: EntityManager, input: RecordAuditInput) {
      audit.push(input);
      return {} as never;
    },
  } as unknown as AuditPort;
  const bus = new CommandBus(fakeOrm, port, new EventBus<Record<string, EventBase>>(), options.hooks ? { hooks: options.hooks } : {});
  return { bus, audit };
}

const adminCtx: TenantContext = { mode: 'all', actor: { kind: 'admin', id: 'admin-1' } };
const run = <T>(fn: () => Promise<T>): Promise<T> => runWithTenantContext(adminCtx, fn);

function opportunityCreate(overrides: Partial<Command<{ id: string }>> = {}): Command<{ id: string }> {
  return {
    action: 'thing.create',
    objectType: 'thing',
    objectId: 't-1',
    async run() {
      return { result: { id: 't-1' }, before: null, after: { number: 'T-1', source: 'manual' } };
    },
    ...overrides,
  };
}

describe('CommandBus — Command.callerSource (issue #2672)', () => {
  it('records the caller code in its own column and leaves a record field named `source` as written', async () => {
    const h = makeHarness();

    await run(() => h.bus.run(opportunityCreate({ callerSource: 'erp' })));

    expect(h.audit).toHaveLength(1);
    expect(h.audit[0]).toMatchObject({ callerSource: 'erp', stateAfter: { number: 'T-1', source: 'manual' } });
  });

  it('records `null` when the Command names no caller', async () => {
    const h = makeHarness();

    await run(() => h.bus.run(opportunityCreate()));

    expect(h.audit[0]).toMatchObject({ callerSource: null, stateAfter: { number: 'T-1', source: 'manual' } });
  });

  it('keeps a removal recorded only with a caller code at `stateAfter: null`', async () => {
    const h = makeHarness();

    await run(() =>
      h.bus.run({
        action: 'thing.link.remove',
        objectType: 'thing',
        objectId: 't-1',
        callerSource: 'erp.sync',
        async run() {
          return { result: null, before: { linkId: 'l-1' }, after: null };
        },
      }),
    );

    expect(h.audit[0]).toMatchObject({ callerSource: 'erp.sync', stateBefore: { linkId: 'l-1' }, stateAfter: null });
  });

  it('records nothing for a Command that skips its audit, the caller code included', async () => {
    const h = makeHarness();

    await run(() =>
      h.bus.run(opportunityCreate({ callerSource: 'erp', async run() { return { result: { id: 't-1' }, skipAudit: true }; } })),
    );

    expect(h.audit).toEqual([]);
  });

  it('carries the caller code on an entry that holds only what a hook noted', async () => {
    const registry = new CommandHookRegistry({});
    const WIDGET_CREATE = hookableAction<{ id: string }>('widget.create', 'widget', ['beforeCommit']);
    registry.register('acme_erp', [
      { id: 'note', on: WIDGET_CREATE, phase: 'beforeCommit', handler: (ctx) => ctx.noteAuditChanges(['x_acme_erp_code']) },
    ]);
    registry.seal({
      hookableActions: [{ moduleId: 'widgets', action: 'widget.create', objectType: 'widget', phases: ['beforeCommit'] }],
      moduleDependencies: { widgets: [], acme_erp: ['widgets'] },
      commandHookOrder: {},
    });
    const h = makeHarness({ hooks: registry });

    await run(() =>
      h.bus.run({
        action: 'widget.create',
        objectType: 'widget',
        objectId: 'w-1',
        callerSource: 'erp',
        async run() {
          return { result: { id: 'w-1' }, skipAudit: true };
        },
        hookData: (result) => result,
      }),
    );

    expect(h.audit).toHaveLength(1);
    expect(h.audit[0]).toMatchObject({
      callerSource: 'erp',
      stateAfter: { extensions: { acme_erp: { changedFields: ['x_acme_erp_code'] } } },
    });
  });

  it('does not pass the caller code on to a child Command', async () => {
    const h = makeHarness();
    const child: Command<null> = {
      action: 'thing.child',
      objectType: 'thing',
      objectId: 'c-1',
      async run() {
        return { result: null, after: { done: true } };
      },
    };

    await run(() =>
      h.bus.run(
        opportunityCreate({
          callerSource: 'erp',
          async run(ctx) {
            await ctx.run!(child);
            return { result: { id: 't-1' }, after: { number: 'T-1' } };
          },
        }),
      ),
    );

    expect(h.audit.map((entry) => [entry.action, entry.callerSource])).toEqual([
      ['thing.child', null],
      ['thing.create', 'erp'],
    ]);
  });

  it.each(['ERP', 'erp sync', '', 'x'.repeat(65), 'website_rule:r1'])(
    'refuses the malformed caller code %j with 422 VALIDATION_FAILED before capture',
    async (callerSource) => {
      const h = makeHarness();
      let captured = false;
      let ran = false;

      const err = await run(() =>
        h.bus.run(
          opportunityCreate({
            callerSource,
            async capture() {
              captured = true;
              return null;
            },
            async run() {
              ran = true;
              return { result: { id: 't-1' } };
            },
          }),
        ),
      ).catch((e: unknown) => e);

      expect(err).toBeInstanceOf(HttpError);
      expect(err).toMatchObject({ statusCode: 422, code: 'VALIDATION_FAILED' });
      expect(captured).toBe(false);
      expect(ran).toBe(false);
      expect(h.audit).toEqual([]);
    },
  );

  it('refuses a malformed caller code on a child Command too', async () => {
    const h = makeHarness();
    const err = await run(() =>
      h.bus.run(
        opportunityCreate({
          async run(ctx) {
            await ctx.run!({
              action: 'thing.child',
              objectType: 'thing',
              objectId: 'c-1',
              callerSource: 'Not A Code',
              async run() {
                return { result: null };
              },
            });
            return { result: { id: 't-1' } };
          },
        }),
      ),
    ).catch((e: unknown) => e);

    expect(err).toMatchObject({ statusCode: 422, code: 'VALIDATION_FAILED' });
    expect(h.audit).toEqual([]);
  });
});
