import type { EntityManager } from '@mikro-orm/postgresql';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { describe, expect, it, vi } from 'vitest';
import { getTenantContext, withSystemScope } from '@endora-commerce/platform/tenancy';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { makeCleanupConfirmationSendsCommand } from '../commands/cleanup-confirmation-sends.command.js';
import { NewsletterSubscriber } from '../entities/newsletter-subscriber.entity.js';
import { NewsletterConfirmationSendCleanupService } from './confirmation-send-cleanup.service.js';

const NOW = new Date('2032-01-02T08:00:00.000Z');
const DAY = 24 * 60 * 60_000;

describe('NewsletterConfirmationSendCleanupService', () => {
  it('removes send times at least 24 hours old and retains younger ones', async () => {
    const subscriber = Object.assign(new NewsletterSubscriber(), {
      id: '00000000-0000-4000-8000-000000315701',
      confirmationSends: [
        new Date(NOW.getTime() - DAY - 1).toISOString(),
        new Date(NOW.getTime() - DAY).toISOString(),
        new Date(NOW.getTime() - DAY + 1).toISOString(),
      ],
    });
    const flush = vi.fn(async () => undefined);
    const execute = vi.fn(async (_query: string, _params: unknown[] = []) => [{ id: subscriber.id }]);
    const em = {
      getConnection: () => ({ execute }),
      findOne: vi.fn(async (entity: unknown) => (entity === NewsletterSubscriber ? subscriber : null)),
      flush,
    } as unknown as EntityManager;
    const actions: string[] = [];
    const commandBus = {
      run: async <T>(command: Command<T>): Promise<T> => {
        actions.push(command.action);
        expect(getTenantContext()?.mode).toBe('system');
        const outcome = await command.run({ em, actor: { kind: 'system' } } as never);
        expect(outcome.skipAudit).not.toBe(true);
        expect(outcome.after).toEqual({ changedFields: ['confirmationSends'], removed: 2 });
        return outcome.result;
      },
    } as CommandBus;
    const service = new NewsletterConfirmationSendCleanupService({ emFactory: () => em, commandBus });

    await withSystemScope('newsletter cleanup test: clear expired confirmation send times', () =>
      service.reconcile(NOW),
    );

    expect(subscriber.confirmationSends).toEqual([new Date(NOW.getTime() - DAY + 1).toISOString()]);
    expect(flush).toHaveBeenCalledOnce();
    expect(actions).toEqual(['newsletter_subscriber.cleanup_confirmation_sends']);
    expect(execute).toHaveBeenCalledOnce();
    expect(execute.mock.calls[0]![0]).toMatch(/exists\s*\(\s*select 1.*jsonb_array_elements_text/is);
    expect(execute.mock.calls[0]![0]).toContain('"id" >');
    expect(execute.mock.calls[0]![0]).toContain('"at"::timestamptz <= ?');
    expect(execute.mock.calls[0]![0]).toContain('limit ?');
    expect(execute.mock.calls[0]![1]).toEqual([null, null, new Date(NOW.getTime() - DAY), Math.floor(NOW.getTime() / 1000), 500]);
  });
});

const NOW_SECONDS = Math.floor(NOW.getTime() / 1000);
const SIGNUP_ID = '00000000-0000-4000-8000-000000315702';

function waitingSubscriber(status: 'pending' | 'active', expiresAt?: number): NewsletterSubscriber {
  const proposal = {
    source: 'storefront' as const,
    grantedAt: '2032-01-01T08:00:00.000Z',
    grants: [],
    tags: ['updates'],
    customFields: { preference: 'weekly' },
    ...(expiresAt === undefined ? {} : { expiresAt }),
  };
  return Object.assign(new NewsletterSubscriber(), {
    id: '00000000-0000-4000-8000-000000315701',
    email: 'cleanup@example.test',
    status,
    source: 'footer',
    version: 7,
    confirmationSends: [new Date(NOW.getTime() - 1_000).toISOString()],
    pendingSignup: { id: SIGNUP_ID, proposal },
  });
}

function commandHarness(subscriber: NewsletterSubscriber) {
  const flush = vi.fn(async () => undefined);
  const findOne = vi.fn(async (entity: unknown) => (entity === NewsletterSubscriber ? subscriber : null));
  const em = { findOne, flush } as unknown as EntityManager;
  const run = (now: Date) => withSystemScope('newsletter cleanup test: pending proposals', () =>
    makeCleanupConfirmationSendsCommand(subscriber.id, now).run({ em, actor: { kind: 'system' } } as never));
  return { run, flush, findOne };
}

describe('newsletter maintenance — confirmation proposal expiry', () => {
  it('retains the proposal through its exact exp second and clears it only after that second', async () => {
    const subscriber = waitingSubscriber('pending', NOW_SECONDS);
    const { run, flush } = commandHarness(subscriber);

    expect((await run(new Date(NOW.getTime() - 1_000))).skipAudit).toBe(true);
    expect((await run(NOW)).skipAudit).toBe(true);
    expect((await run(new Date(NOW.getTime() + 999))).skipAudit).toBe(true);
    expect(subscriber.pendingSignup?.proposal?.expiresAt).toBe(NOW_SECONDS);
    expect(flush).not.toHaveBeenCalled();

    const outcome = await run(new Date(NOW.getTime() + 1_000));
    expect(outcome.skipAudit).not.toBe(true);
    expect(outcome.after).toMatchObject({ changedFields: expect.any(Array) });
    expect(subscriber.pendingSignup).toEqual({ id: SIGNUP_ID, expired: true });
    expect(flush).toHaveBeenCalledOnce();
  });

  it('clears an expired proposal on an active subscriber without changing its other data', async () => {
    const subscriber = waitingSubscriber('active', NOW_SECONDS - 1);
    const before = {
      email: subscriber.email,
      source: subscriber.source,
      status: subscriber.status,
      version: subscriber.version,
      confirmationSends: [...subscriber.confirmationSends],
      customFields: { ...subscriber.customFields },
    };
    const { run, flush } = commandHarness(subscriber);

    await run(NOW);

    expect(subscriber.pendingSignup).toBeNull();
    expect(subscriber).toMatchObject(before);
    expect(flush).toHaveBeenCalledOnce();
  });

  it('preserves a pending subscriber and its signup ID when clearing only the expired proposal', async () => {
    const subscriber = waitingSubscriber('pending', NOW_SECONDS - 1);
    const { run } = commandHarness(subscriber);

    await run(NOW);

    expect(subscriber.status).toBe('pending');
    expect(subscriber.pendingSignup).toEqual({ id: SIGNUP_ID, expired: true });
    expect(subscriber.version).toBe(7);
  });

  it.each(['pending', 'active'] as const)('leaves a %s subscriber proposal without a recorded expiry untouched', async (status) => {
    const subscriber = waitingSubscriber(status);
    const original = subscriber.pendingSignup;
    const { run, flush } = commandHarness(subscriber);

    expect((await run(NOW)).skipAudit).toBe(true);
    expect(subscriber.pendingSignup).toEqual(original);
    expect(flush).not.toHaveBeenCalled();
  });

  it('is idempotent after an expired proposal is removed', async () => {
    const subscriber = waitingSubscriber('pending', NOW_SECONDS - 1);
    const { run, flush } = commandHarness(subscriber);

    await run(NOW);
    const once = subscriber.pendingSignup;
    const again = await run(NOW);

    expect(again.skipAudit).toBe(true);
    expect(subscriber.pendingSignup).toEqual(once);
    expect(flush).toHaveBeenCalledOnce();
  });

  it('discovers expired proposals even when no confirmation send time needs cleanup', async () => {
    const execute = vi.fn(async (_query: string, _params: unknown[] = []) => [{ any: true }]);
    const em = { getConnection: () => ({ execute }) } as unknown as EntityManager;
    const service = new NewsletterConfirmationSendCleanupService({ emFactory: () => em, commandBus: {} as CommandBus });

    expect(await service.hasWork()).toBe(true);
    expect(execute).toHaveBeenCalledOnce();
    expect(execute.mock.calls[0]![0]).toContain('pending_signup');
    expect(execute.mock.calls[0]![0]).toContain('expiresAt');
  });

  it('pages over expired proposals even when their confirmation send times are recent', async () => {
    const subscriber = waitingSubscriber('pending', NOW_SECONDS - 1);
    const execute = vi.fn(async (_query: string, _params: unknown[] = []) => [{ id: subscriber.id }]);
    const flush = vi.fn(async () => undefined);
    const em = {
      getConnection: () => ({ execute }),
      findOne: vi.fn(async (entity: unknown) => (entity === NewsletterSubscriber ? subscriber : null)),
      flush,
    } as unknown as EntityManager;
    const commandBus = {
      run: async <T>(command: Command<T>): Promise<T> =>
        (await command.run({ em, actor: { kind: 'system' } } as never)).result,
    } as CommandBus;
    const service = new NewsletterConfirmationSendCleanupService({ emFactory: () => em, commandBus });

    await withSystemScope('newsletter cleanup test: find expired proposals', () => service.reconcile(NOW));

    expect(execute).toHaveBeenCalledOnce();
    expect(execute.mock.calls[0]![0]).toContain('pending_signup');
    expect(execute.mock.calls[0]![0]).toContain('expiresAt');
    expect(subscriber.pendingSignup).toEqual({ id: SIGNUP_ID, expired: true });
    expect(flush).toHaveBeenCalledOnce();
  });

  it('records only changed field names and counts, never the address, tag or custom-field value', async () => {
    const subscriber = waitingSubscriber('pending', NOW_SECONDS - 1);
    const { run } = commandHarness(subscriber);
    const outcome = await run(NOW);

    expect(outcome.after).toEqual({ changedFields: ['pendingSignup'], removed: 0 });
    expectNoAuditValues([{ stateAfter: outcome.after }], ['cleanup@example.test', 'updates', 'weekly']);
  });

  it('checks presence before each cleanup page, stopping when deactivated after a full page', async () => {
    let present = true;
    const page = Array.from({ length: 500 }, (_, n) => ({ id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}` }));
    const execute = vi.fn(async () => page);
    const commandBus = { run: vi.fn(async () => { present = false; return 0; }) } as unknown as CommandBus;
    const em = { getConnection: () => ({ execute }) } as unknown as EntityManager;
    const service = new NewsletterConfirmationSendCleanupService({ emFactory: () => em, commandBus, isPresent: () => present });

    await withSystemScope('newsletter cleanup test: deactivated between pages', () => service.reconcile(NOW));
    expect(execute).toHaveBeenCalledOnce();
    expect(commandBus.run).toHaveBeenCalledOnce();
  });
});
