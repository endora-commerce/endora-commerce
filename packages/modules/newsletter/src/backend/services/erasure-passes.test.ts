import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it, vi } from 'vitest';
import type { Command, CommandBus, ErasureGrant } from '@endora-commerce/platform/commands';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { NewsletterErasureService } from './erasure.service.js';

/**
 * Issue #3755 — the daily erasure pass goes on past an account whose erasure fails: one that fails every day
 * would otherwise stop every account after it, every day. What the notices' pass does, the integration test
 * of the proofs holds.
 */
const ACCOUNTS = [
  '00000000-0000-4000-8000-00000000a001',
  '00000000-0000-4000-8000-00000000a002',
  '00000000-0000-4000-8000-00000000a003',
];
const EMAIL = 'failing-account@example.test';

/** An entity manager whose one query is the page of owning account ids. */
function owningAccounts(ids: readonly string[]): () => EntityManager {
  const page = ids.map((customerAccountId) => ({ customerAccountId }));
  const builder = {
    select: () => builder,
    where: () => builder,
    orderBy: () => builder,
    limit: () => builder,
    execute: async () => page,
  };
  return () => ({ createQueryBuilder: () => builder }) as unknown as EntityManager;
}

function pass(fail: (accountId: string) => unknown) {
  const erased: string[] = [];
  const log = { warn: vi.fn() };
  const service = new NewsletterErasureService({
    emFactory: owningAccounts(ACCOUNTS),
    commandBus: {
      run: async (command: Command<unknown>) => {
        const failure = fail(command.objectId!);
        if (failure) throw failure;
        erased.push(command.objectId!);
        return { deletedSubscribers: 1, deletedConsentRecords: 1, noticeIds: [] };
      },
    } as unknown as CommandBus,
    // Every account is gone, so each is erased.
    customerAccounts: { findByIds: async () => [] },
    links: { releaseHeldByAnother: async () => new Set() },
    erasure: {} as ErasureGrant,
    proofs: { archiveBeforeDelete: async () => ({ archived: 0, alreadyArchived: 0, notArchived: 0, reason: null, noticeIds: [] }) },
    notices: { dispatch: async () => undefined },
    log,
  });
  return { service, erased, log };
}

describe('newsletter — the daily erasure pass (#3755)', () => {
  it('goes on past an account whose erasure fails, says how many failed, and logs no address', async () => {
    const { service, erased, log } = pass((id) =>
      id === ACCOUNTS[1] ? Object.assign(new Error(`duplicate key (email)=(${EMAIL})`), { code: '23505' }) : null,
    );

    await expect(service.reconcile()).resolves.toEqual({ erased: 2, failed: 1 });

    expect(erased).toEqual([ACCOUNTS[0], ACCOUNTS[2]]);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn.mock.calls[0]![0]).toEqual({ customerAccountId: ACCOUNTS[1], reason: '23505' });
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain(EMAIL);
  });

  it('stops at once when the module is switched off meanwhile', async () => {
    const { service, erased } = pass((id) => (id === ACCOUNTS[0] ? new ModuleDisabledError('newsletter') : null));

    await expect(service.reconcile()).rejects.toBeInstanceOf(ModuleDisabledError);
    expect(erased).toEqual([]);
  });
});
