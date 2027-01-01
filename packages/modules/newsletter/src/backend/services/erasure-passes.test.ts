import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it, vi } from 'vitest';
import type { CommandBus, ErasureGrant } from '@endora-commerce/platform/commands';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { NewsletterErasureService } from './erasure.service.js';

/**
 * Issues #3755 and #3915 — one account of the daily erasure pass. That the pass goes on past one that fails,
 * and logs its error, is the platform's: here the error says why without the address, and no message is sent.
 */
const ACCOUNT = '00000000-0000-4000-8000-00000000a001';
const EMAIL = 'failing-account@example.test';

function harness(run: () => Promise<unknown>) {
  const notices = { dispatch: vi.fn(async () => undefined), queue: vi.fn(async () => undefined) };
  const links = { releaseHeldByAnother: async () => new Set<string>() };
  const proofs = { archiveBeforeDelete: async () => ({ archived: 0, alreadyArchived: 0, notArchived: 0, reason: null, noticeIds: [] }) };
  const service = new NewsletterErasureService({
    emFactory: () => ({}) as EntityManager,
    commandBus: { run } as unknown as CommandBus,
    links,
    erasure: {} as ErasureGrant,
    proofs,
    notices,
  });
  return { notices, erase: (sendsNotices: boolean) => service.eraseInPass(ACCOUNT, { links, proofs, sendsNotices }) };
}

describe('newsletter — one account of the erasure pass (#3755, #3915)', () => {
  it('queues its notices while the module is on, and leaves them to the daily tick while it is off', async () => {
    const { erase, notices } = harness(async () => ({ deletedSubscribers: 2, deletedConsentRecords: 1, noticeIds: ['n1'] }));
    await expect(erase(false)).resolves.toBe(2);
    expect(notices.queue).not.toHaveBeenCalled();
    await expect(erase(true)).resolves.toBe(2);
    expect(notices.queue).toHaveBeenCalledWith(['n1']);
    expect(notices.dispatch).not.toHaveBeenCalled();
  });

  it('fails with a code and without the address', async () => {
    const { erase } = harness(() => Promise.reject(Object.assign(new Error(`duplicate key (email)=(${EMAIL})`), { code: '23505' })));
    const error = await erase(true).catch((caught: unknown) => caught as Error);
    expect(String(error)).toContain('23505');
    expect(String(error)).not.toContain(EMAIL);
  });

  it('hands on that the module was switched off meanwhile', async () => {
    const { erase } = harness(() => Promise.reject(new ModuleDisabledError('newsletter')));
    await expect(erase(true)).rejects.toBeInstanceOf(ModuleDisabledError);
  });
});
