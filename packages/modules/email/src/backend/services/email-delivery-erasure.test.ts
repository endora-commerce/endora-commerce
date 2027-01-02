import { describe, expect, it, vi } from 'vitest';
import { EmailDeliveryAnonymizationService, EmailDeliveryErasure } from './email-delivery-anonymization-service.js';

/** Issue #3915 — what `email` lets an erasure pass do, and checks for itself. */
const build = (account: object | null, holder: object | null = null) => {
  const anonymizeForRecipient = vi.fn(async () => 2);
  const port = new EmailDeliveryErasure({ findById: async () => account, findByEmail: async () => holder } as never, { anonymizeForRecipient });
  return { port, anonymizeForRecipient };
};
const sentTo = (recipient: string) => ({ recipient, about: { field: 'returnCaseId', ids: ['case-1'] } });
const anonymised = { id: 'a', deletedAt: new Date(), anonymizedAt: new Date() };

describe('emailDeliveryErasurePort', () => {
  it('refuses an account that is not anonymised, deleted or not, or has no record', async () => {
    const live = [null, new Date()].map((deletedAt) => ({ id: 'a', deletedAt, anonymizedAt: null }));
    for (const account of [...live, null]) {
      const { port, anonymizeForRecipient } = build(account);
      await expect(port.anonymizeForAccount('a', sentTo('x@shop.test'))).rejects.toThrow(/not known to be anonymised/);
      expect(anonymizeForRecipient).not.toHaveBeenCalled();
    }
  });

  it('keeps the records of an address that another live account has', async () => {
    const { port, anonymizeForRecipient } = build(anonymised, { id: 'b', deletedAt: null, anonymizedAt: null });
    await expect(port.anonymizeForAccount('a', sentTo('x@shop.test'))).resolves.toBe(0);
    expect(anonymizeForRecipient).not.toHaveBeenCalled();
  });

  it.each([
    ['nobody', null],
    ['a deleted account', { id: 'b', deletedAt: new Date(), anonymizedAt: null }],
  ])('clears the records about the named cases at an address that %s has', async (_label, holder) => {
    const { port, anonymizeForRecipient } = build(anonymised, holder);
    await expect(port.anonymizeForAccount('a', sentTo(' X@Shop.test '))).resolves.toBe(2);
    expect(anonymizeForRecipient).toHaveBeenCalledWith('x@shop.test', { customerAccountId: 'a', field: 'returnCaseId', ids: ['case-1'] });
  });
});

describe('emailDeliveryMessageErasurePort within an erasure pass', () => {
  const clear = (messageId: string) => {
    const transactional = vi.fn(async () => 1);
    const service = new EmailDeliveryAnonymizationService(() => ({ transactional }) as never, {} as never, () => ({ moduleId: 'newsletter', customerAccountId: null }));
    return service.anonymizeForMessage(messageId);
  };

  it('clears the records of the calling module’s own messages only', async () => {
    await expect(clear('newsletter-erasure-notice-1')).resolves.toBe(1);
    for (const foreign of ['order-confirmation-1', 'newsletters-1']) {
      await expect(clear(foreign)).rejects.toThrow(/not its own/);
    }
  });
});
