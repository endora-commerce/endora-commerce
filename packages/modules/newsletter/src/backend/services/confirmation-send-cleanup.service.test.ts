import type { EntityManager } from '@mikro-orm/postgresql';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { describe, expect, it, vi } from 'vitest';
import { getTenantContext, withSystemScope } from '@endora-commerce/platform/tenancy';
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
    expect(execute.mock.calls[0]![1]).toEqual([null, null, new Date(NOW.getTime() - DAY), 500]);
  });
});
