import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it, vi } from 'vitest';
import type { Command } from '@endora-commerce/platform/commands';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { sealedErasureGrants } from '@endora-commerce/test-kit/command-middleware';
import { ORGANIZATION_JOIN_REQUEST_ERASE_TEXTS_ACTION } from '../commands/join-request-transitions.command.js';
import { JoinRequestService, type JoinRequestServiceDeps } from './join-request-service.js';

/**
 * Issue #2242 — the reconciliation of `organization.join_request.erase_texts`
 * (`specs/191-membership-join-requests/` R-19, `specs/189-command-middleware/`
 * D-296.13). The subscriber erases a person's join-request texts once, when
 * the account is anonymised; a run a hold refused, a failure, or a module
 * switched off at the event left them behind for good. The reconciliation walks
 * every account that still holds a text, asks the account port which are
 * anonymised, and erases those with the module's grant, as `newsletter`,
 * `forms` and `returns` reconcile theirs.
 */
const GRANT = sealedErasureGrants([{ action: ORGANIZATION_JOIN_REQUEST_ERASE_TEXTS_ACTION, moduleId: 'organizations' }]).grantOf(
  ORGANIZATION_JOIN_REQUEST_ERASE_TEXTS_ACTION,
);
const ACCOUNT = (n: number): string => `00000000-0000-4000-8000-0000002242${String(n).padStart(2, '0')}`;
const REQUEST = (n: number): string => `00000000-0000-4000-8000-0000002243${String(n).padStart(2, '0')}`;

interface Fixture {
  /** Accounts holding a text, each with its requests. */
  readonly holders: Record<string, readonly string[]>;
  readonly anonymised: ReadonlySet<string>;
  readonly pageSize?: number;
  /** A Command run for this request id throws; `'*'` for every request. */
  readonly failOn?: string;
  /** What it throws; `Error('refused')` by default. */
  readonly failWith?: Error;
}

function fixture(input: Fixture) {
  const ran: Command<unknown>[] = [];
  const pages: Array<{ after: string | null; limit: number }> = [];
  const lookups: string[][] = [];
  const holders = Object.keys(input.holders).sort();
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  const em = {
    execute: async (_sql: string, params: unknown[]) => {
      const after = (params[0] ?? null) as string | null;
      const limit = params[params.length - 1] as number;
      pages.push({ after, limit });
      return holders.filter((id) => after === null || id > after).slice(0, limit).map((id) => ({ id }));
    },
    find: async (_entity: unknown, where: { customerAccountId: string }) =>
      (input.holders[where.customerAccountId] ?? []).map((id) => ({ id })),
  };
  const service = new JoinRequestService({
    erasure: GRANT,
    ...(input.pageSize === undefined ? {} : { reconcilePageSize: input.pageSize }),
    emFactory: () => em as unknown as EntityManager,
    accounts: () => ({
      findByIds: async (ids: readonly string[]) => {
        lookups.push([...ids]);
        return ids.map((id) => ({ id, anonymizedAt: input.anonymised.has(id) ? new Date('2026-12-01T00:00:00Z') : null }));
      },
    }),
    commandBus: () => ({
      run: async <T>(command: Command<T>): Promise<T> => {
        if (input.failOn === '*' || command.objectId === input.failOn) throw input.failWith ?? new Error('refused');
        ran.push(command as Command<unknown>);
        return { erased: true } as T;
      },
    }),
    log,
  } as unknown as JoinRequestServiceDeps);
  return { service, ran, pages, lookups, log };
}

describe('JoinRequestService.reconcileErasuresInScope (#2242)', () => {
  it("erases the texts of every request of an anonymised account, with the module's grant, and no one else's", async () => {
    const { service, ran } = fixture({
      holders: { [ACCOUNT(1)]: [REQUEST(1), REQUEST(2)], [ACCOUNT(2)]: [REQUEST(3)], [ACCOUNT(3)]: [REQUEST(4)] },
      anonymised: new Set([ACCOUNT(1), ACCOUNT(3)]),
    });

    await expect(service.reconcileErasuresInScope()).resolves.toBe(3);

    expect(ran.map((command) => [command.action, command.objectId, command.erasure])).toEqual([
      [ORGANIZATION_JOIN_REQUEST_ERASE_TEXTS_ACTION, REQUEST(1), GRANT],
      [ORGANIZATION_JOIN_REQUEST_ERASE_TEXTS_ACTION, REQUEST(2), GRANT],
      [ORGANIZATION_JOIN_REQUEST_ERASE_TEXTS_ACTION, REQUEST(4), GRANT],
    ]);
  });

  it('walks the holders in keyset pages, asking the account port once per page', async () => {
    const { service, pages, lookups } = fixture({
      holders: { [ACCOUNT(1)]: [REQUEST(1)], [ACCOUNT(2)]: [REQUEST(2)], [ACCOUNT(3)]: [REQUEST(3)] },
      anonymised: new Set([ACCOUNT(3)]),
      pageSize: 2,
    });

    await expect(service.reconcileErasuresInScope()).resolves.toBe(1);

    expect(pages).toEqual([
      { after: null, limit: 2 },
      { after: ACCOUNT(2), limit: 2 },
    ]);
    expect(lookups).toEqual([[ACCOUNT(1), ACCOUNT(2)], [ACCOUNT(3)]]);
  });

  it('runs nothing when no account holds a text', async () => {
    const { service, ran, lookups } = fixture({ holders: {}, anonymised: new Set() });
    await expect(service.reconcileErasuresInScope()).resolves.toBe(0);
    expect(ran).toEqual([]);
    expect(lookups).toEqual([]);
  });

  it('walks past an account whose erasure fails, and names it in one warn at the end of the pass', async () => {
    const { service, ran, log } = fixture({
      holders: { [ACCOUNT(1)]: [REQUEST(1)], [ACCOUNT(2)]: [REQUEST(2)], [ACCOUNT(3)]: [REQUEST(3)] },
      anonymised: new Set([ACCOUNT(1), ACCOUNT(2), ACCOUNT(3)]),
      failOn: REQUEST(2),
    });

    await expect(service.reconcileErasuresInScope()).resolves.toBe(2);

    expect(ran.map((command) => command.objectId)).toEqual([REQUEST(1), REQUEST(3)]);
    expect(log.warn).toHaveBeenCalledOnce();
    expect(log.warn).toHaveBeenCalledWith(
      { failedCount: 1, failedAccountIds: [ACCOUNT(2)], error: 'refused' },
      'organizations: the join-request erasure reconciliation left accounts unerased; the next pass retries them',
    );
  });

  it('names at most five failed accounts, and counts them all', async () => {
    const holders = Object.fromEntries(Array.from({ length: 7 }, (_, n) => [ACCOUNT(n + 1), [REQUEST(n + 1)]]));
    const { service, log } = fixture({ holders, anonymised: new Set(Object.keys(holders)), failOn: '*' });

    await expect(service.reconcileErasuresInScope()).resolves.toBe(0);

    expect(log.warn).toHaveBeenCalledWith(
      { failedCount: 7, failedAccountIds: [1, 2, 3, 4, 5].map(ACCOUNT), error: 'refused' },
      'organizations: the join-request erasure reconciliation left accounts unerased; the next pass retries them',
    );
  });

  it('does not warn on a clean pass', async () => {
    const { service, log } = fixture({ holders: { [ACCOUNT(1)]: [REQUEST(1)] }, anonymised: new Set([ACCOUNT(1)]) });
    await service.reconcileErasuresInScope();
    expect(log.warn).not.toHaveBeenCalled();
  });

  it("rethrows the module's absence instead of walking on", async () => {
    const { service, ran } = fixture({
      holders: { [ACCOUNT(1)]: [REQUEST(1)], [ACCOUNT(2)]: [REQUEST(2)] },
      anonymised: new Set([ACCOUNT(1), ACCOUNT(2)]),
      failOn: REQUEST(1),
      failWith: new ModuleDisabledError('organizations'),
    });
    await expect(service.reconcileErasuresInScope()).rejects.toBeInstanceOf(ModuleDisabledError);
    expect(ran).toEqual([]);
  });

  it('the subscriber erases through the same per-account step', async () => {
    const { service, ran } = fixture({ holders: { [ACCOUNT(1)]: [REQUEST(1)] }, anonymised: new Set() });
    await service.onAccountAnonymized(ACCOUNT(1));
    expect(ran.map((command) => [command.objectId, command.erasure])).toEqual([[REQUEST(1), GRANT]]);
  });
});
