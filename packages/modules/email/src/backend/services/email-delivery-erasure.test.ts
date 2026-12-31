import { describe, expect, it, vi } from 'vitest';
import { EmailDeliveryErasure } from './email-delivery-anonymization-service.js';

/** Issue #3915 — what `email` lets an erasure pass do, and checks for itself. */
const build = (account: object | null, holder: object | null = null) => {
  const anonymizeForRecipient = vi.fn(async () => 2);
  const port = new EmailDeliveryErasure({ findById: async () => account, findByEmail: async () => holder } as never, { anonymizeForRecipient });
  return { port, anonymizeForRecipient };
};
const anonymised = { id: 'a', deletedAt: new Date(), anonymizedAt: new Date() };

describe('emailDeliveryErasurePort', () => {
  it('refuses an account that is not anonymised, deleted or not', async () => {
    for (const deletedAt of [null, new Date()]) {
      const { port, anonymizeForRecipient } = build({ id: 'a', deletedAt, anonymizedAt: null });
      await expect(port.anonymizeForAccount('a', 'x@shop.test')).rejects.toThrow(/not anonymised/);
      expect(anonymizeForRecipient).not.toHaveBeenCalled();
    }
  });

  it('keeps the records of an address that another live account has', async () => {
    const { port, anonymizeForRecipient } = build(anonymised, { id: 'b', deletedAt: null, anonymizedAt: null });
    await expect(port.anonymizeForAccount('a', 'x@shop.test')).resolves.toBe(0);
    expect(anonymizeForRecipient).not.toHaveBeenCalled();
  });

  it.each([
    ['nobody', null],
    ['a deleted account', { id: 'b', deletedAt: new Date(), anonymizedAt: null }],
  ])('clears the records of an address that %s has', async (_label, holder) => {
    for (const account of [anonymised, null]) {
      const { port, anonymizeForRecipient } = build(account, holder);
      await expect(port.anonymizeForAccount('a', ' X@Shop.test ')).resolves.toBe(2);
      expect(anonymizeForRecipient).toHaveBeenCalledWith('x@shop.test');
    }
  });
});
