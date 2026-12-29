import { describe, expect, it, vi } from 'vitest';
import type { TransactionalEmailSendInput, TransactionalSendOutcome } from '@endora-commerce/contracts';

import { ModuleDisabledError } from './lifecycle/plugin-helpers.js';
import { sendOfficeEmailCopies } from './office-email-copies.js';

/** Issue #3121 — the office's copies of an e-mail to a customer. */
const MESSAGE = {
  code: 'shipment_created',
  salesChannelId: 'channel-1',
  language: 'pl-PL',
  messageId: 'shipment_created:1',
  variables: { order: { businessId: 'ORD-1' } },
  meta: { orderId: 'order-1' },
};

async function run(
  recipients: unknown,
  answer: (to: string) => TransactionalSendOutcome = () => ({ status: 'sent' }),
  customerEmail: string | null = 'buyer@example.com',
) {
  const sent: TransactionalEmailSendInput[] = [];
  const missed: string[] = [];
  const get = vi.fn(async () => {
    if (recipients instanceof Error) throw recipients;
    return recipients;
  });
  await sendOfficeEmailCopies({
    sender: { send: async (input) => (sent.push(input), answer(input.to)) },
    settings: { get: get as never },
    settingCode: 'shipments.created_email_recipients',
    message: MESSAGE,
    customerEmail,
    notSent: (reason) => missed.push(reason),
  });
  return { sent, missed, to: sent.map((message) => message.to), get };
}

describe('sendOfficeEmailCopies', () => {
  it('sends nothing for an empty list', async () => {
    expect(await run([])).toMatchObject({ to: [], missed: [] });
  });

  it("sends each address its own message, in the customer's language, marked as a copy", async () => {
    const { sent, get } = await run(['Office@shop.example', 'office@shop.example', 'store@shop.example']);
    expect(get).toHaveBeenCalledWith('shipments.created_email_recipients', 'channel-1', expect.anything());
    expect(sent).toEqual(
      ['office@shop.example', 'store@shop.example'].map((to) => ({
        ...MESSAGE,
        to,
        messageId: `shipment_created:1:${to}`,
        meta: { orderId: 'order-1', copy: true },
      })),
    );
  });

  it("leaves out the customer's own address, however it is written", async () => {
    expect((await run(['BUYER@example.com', 'office@shop.example'])).to).toEqual(['office@shop.example']);
  });

  it('reports an entry that is not an address, and one that fails, and sends the others', async () => {
    const { to, missed } = await run(['nobody', 'a@shop.example', 'b@shop.example'], (address) => {
      if (address === 'a@shop.example') throw new Error('refused');
      return { status: 'sent' };
    });
    expect(to).toEqual(['a@shop.example', 'b@shop.example']);
    expect(missed).toEqual(['invalid_recipient', 'failed']);
  });

  it('stops at the first copy of an e-mail that is switched off', async () => {
    const { to, missed } = await run(['a@shop.example', 'b@shop.example'], () => ({ status: 'deactivated' }), null);
    expect(to).toEqual(['a@shop.example']);
    expect(missed).toEqual(['deactivated']);
  });

  // Issue #3029 — the unsubscribe address withdraws the customer's consent: an office copy never names it.
  it("sends no copy with the customer's unsubscribe address, and leaves the customer's own message as it was", async () => {
    const listUnsubscribe = { url: 'https://shop.example/consent/withdraw/one-click?token=t' };
    const message = { ...MESSAGE, listUnsubscribe };
    const sent: TransactionalEmailSendInput[] = [];
    await sendOfficeEmailCopies({
      sender: { send: async (input) => (sent.push(input), { status: 'sent' }) },
      settings: { get: (async () => ['office@shop.example', 'store@shop.example']) as never },
      settingCode: 'shipments.created_email_recipients',
      message,
      customerEmail: 'buyer@example.com',
      notSent: () => undefined,
    });
    expect(sent.map((copy) => copy.to)).toEqual(['office@shop.example', 'store@shop.example']);
    for (const copy of sent) expect(copy).not.toHaveProperty('listUnsubscribe');
    expect(message.listUnsubscribe).toBe(listUnsubscribe);
  });

  it('reports a list that cannot be read', async () => {
    expect(await run(new Error('no setting'))).toMatchObject({ to: [], missed: ['recipients_not_read'] });
  });

  it('passes on that a module is switched off', async () => {
    await expect(
      run(['a@shop.example'], () => {
        throw new ModuleDisabledError('transactional_emails');
      }),
    ).rejects.toBeInstanceOf(ModuleDisabledError);
  });
});
