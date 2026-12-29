import { describe, expect, it, vi } from 'vitest';
import type { FastifyRequest } from 'fastify';
import { withdrawalReplayOutsideLimit } from './routes.customer.js';

/**
 * Issue #905 (owner ruling of 2026-12-29) — a repeated confirmation of one's own statement is answered
 * with that statement beyond the limit of ten an hour: it mails nobody again. Only the authenticated
 * account's own submission, for the same order and with the same content, is let through; anything
 * else is counted as before, so the limit cannot be used to try other people's ids.
 */
const ORDER = '00000000-0000-4000-8000-0000000000d1';
const BODY = {
  submissionId: '00000000-0000-4000-8000-0000000000e1',
  consumerName: 'Ewa Nowak',
  confirmationEmail: 'ewa@example.test',
  scope: 'whole_order',
  confirm: true,
};

const request = (over: { params?: unknown; body?: unknown } = {}) =>
  ({ params: { orderId: ORDER }, body: BODY, ...over }) as unknown as FastifyRequest;

describe('a repeated confirmation of a withdrawal and the limit', () => {
  it('asks whether the account itself already filed this content under this id, for this order', async () => {
    const own = vi.fn(async () => true);
    const allowed = withdrawalReplayOutsideLimit({ isOwnRepeatedWithdrawal: own }, () => 'account-1');
    await expect(allowed(request())).resolves.toBe(true);
    expect(own).toHaveBeenCalledWith(ORDER, expect.objectContaining({ submissionId: BODY.submissionId, consumerName: 'Ewa Nowak' }), 'account-1');
  });

  it('counts anything else', async () => {
    const own = vi.fn(async () => false);
    const allowed = withdrawalReplayOutsideLimit({ isOwnRepeatedWithdrawal: own }, () => 'account-1');
    await expect(allowed(request())).resolves.toBe(false);
    await expect(allowed(request({ body: { ...BODY, submissionId: 'nope' } })), 'a body that is not a statement').resolves.toBe(false);
    await expect(allowed(request({ body: undefined }))).resolves.toBe(false);
    expect(own).toHaveBeenCalledTimes(1);
  });

  it('counts it when the account or the check cannot be read', async () => {
    const throws = vi.fn(async () => {
      throw new Error('database down');
    });
    await expect(withdrawalReplayOutsideLimit({ isOwnRepeatedWithdrawal: throws }, () => 'account-1')(request())).resolves.toBe(false);
    const noAccount = () => {
      throw new Error('not a customer');
    };
    await expect(withdrawalReplayOutsideLimit({ isOwnRepeatedWithdrawal: vi.fn(async () => true) }, noAccount)(request())).resolves.toBe(false);
  });
});
