import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { AdminNotificationRecordPort } from '@endora-commerce/contracts';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { RefundAnomalyNotifier } from './refund-anomaly-notifier.js';

describe('taking the bell entries of a checked payment away', () => {
  const withdraw = (removal: () => Promise<number>) => {
    const bell = { removeBySubjectWithin: vi.fn(removal) } as unknown as AdminNotificationRecordPort;
    return new RefundAnomalyNotifier(() => bell, { warn: vi.fn() }).withdrawWithin({} as EntityManager, 'p1');
  };

  it('lets the check count when the bell goes off in between', async () => {
    await expect(withdraw(() => { throw new ModuleDisabledError('admin_notifications'); })).resolves.toBeUndefined();
    await expect(withdraw(() => Promise.reject(new ModuleDisabledError('admin_notifications')))).resolves.toBeUndefined();
  });

  it('hides no other failure', async () => {
    await expect(withdraw(() => Promise.reject(new Error('lost')))).rejects.toThrow('lost');
    await expect(withdraw(() => Promise.reject(new ModuleDisabledError('payments')))).rejects.toThrow('payments');
  });
});
