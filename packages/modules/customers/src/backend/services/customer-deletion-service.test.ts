import { describe, expect, it, vi } from 'vitest';
import { CustomerDeletionService } from './customer-deletion-service.js';

const DAY = 24 * 60 * 60 * 1000;

function restoring(deletedAt: Date | null, retentionDays: () => Promise<number>) {
  const restore = vi.fn(async () => ({ id: 'a' }) as never);
  const service = new CustomerDeletionService(
    { findById: async () => ({ id: 'a', organizationId: 'o', deletedAt, anonymizedAt: null }) as never },
    { restore, softDelete: vi.fn() },
    { canManageCustomer: async () => true } as never,
    retentionDays,
  );
  return { restore, run: () => service.restore('a', { isPlatformAdmin: true, adminUserId: 'x' } as never) };
}

describe('restoring a deleted account (issue #3955)', () => {
  it('is refused, to be tried again, while the period cannot be read', async () => {
    const { restore, run } = restoring(new Date(Date.now() - DAY), () => Promise.reject(new Error('connection lost')));
    await expect(run()).rejects.toMatchObject({
      statusCode: 503,
      code: 'CUSTOMER_RESTORE_WINDOW_UNKNOWN',
      message: 'The period in which this account can be restored could not be read. Try again in a moment.',
    });
    expect(restore).not.toHaveBeenCalled();
  });

  it('goes through within the period', async () => {
    const { restore, run } = restoring(new Date(Date.now() - DAY), async () => 30);
    await run();
    expect(restore).toHaveBeenCalledWith('a');
  });
});
