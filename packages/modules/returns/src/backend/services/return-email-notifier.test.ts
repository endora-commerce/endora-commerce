import { describe, expect, it } from 'vitest';
import type {
  EmailMailerPort,
  EmailMailerSendInput,
  ReturnAddressSnapshot,
  TransactionalEmailSendInput,
  TransactionalEmailSender,
} from '@endora-commerce/contracts';
import type { ReturnCase } from '../entities/return-case.entity.js';
import { ReturnEmailNotifier } from './return-email-notifier.js';

/**
 * Issues #3777 and #3896 — the e-mail about an authorised return or complaint says where the goods
 * go back to and who pays for sending them, by the same rules as the acknowledgement of a withdrawal.
 */
const ADDRESS: ReturnAddressSnapshot = {
  name: 'Returns desk',
  street: 'Magazynowa 1',
  postalCode: '00-001',
  city: 'Warszawa',
  countryCode: 'PL',
};
const LINE = 'Returns desk, Magazynowa 1, 00-001 Warszawa, Poland';

function returnCase(over: Partial<ReturnCase> = {}): ReturnCase {
  return {
    id: 'cccccccc-0000-4000-8000-000000000001',
    kind: 'return',
    customerAccountId: 'customer-1',
    salesChannelId: 'ch-1',
    rmaNumber: 'RMA-1',
    statedCostBearer: null,
    returnDeliveryMethodId: null,
    goodsNotExpected: false,
    ...over,
  } as unknown as ReturnCase;
}

class Mailer implements EmailMailerPort {
  readonly sent: EmailMailerSendInput[] = [];
  async send(email: EmailMailerSendInput) {
    this.sent.push(email);
    return { status: 'sent' as const };
  }
}

class Sender implements TransactionalEmailSender {
  readonly sent: TransactionalEmailSendInput[] = [];
  async send(input: TransactionalEmailSendInput) {
    this.sent.push(input);
    return { status: 'sent' as const };
  }
}

function notifier(opts: { sender?: Sender; mailer?: Mailer; address?: ReturnAddressSnapshot | null | undefined; reader?: boolean }) {
  return new ReturnEmailNotifier(opts.mailer ?? new Mailer(), async () => 'buyer@example.com', {
    ...(opts.sender ? { getTransactionalEmailSender: () => opts.sender } : {}),
    resolveLanguage: async () => 'en-US',
    log: () => undefined,
    guestTrackingUrl: async () => 'https://shop.example/returns/track/t-1',
    ...(opts.reader === false ? {} : { returnAddress: async () => (opts.address === undefined ? ADDRESS : opts.address) }),
  });
}

async function variablesOf(rc: ReturnCase, address?: ReturnAddressSnapshot | null): Promise<Record<string, unknown>> {
  const sender = new Sender();
  await notifier({ sender, address }).authorized(rc);
  return sender.sent[0]!.variables;
}

describe('return_authorized — how the goods travel back', () => {
  it('names the address and what the case stated at filing', async () => {
    expect(await variablesOf(returnCase({ statedCostBearer: 'customer' }))).toMatchObject({
      returnAddress: LINE,
      costByShop: '',
      costByCustomer: 'yes',
    });
    expect(await variablesOf(returnCase({ statedCostBearer: 'shop' }))).toMatchObject({ costByShop: 'yes', costByCustomer: '' });
  });

  it('says nothing of the cost when nothing was stated', async () => {
    expect(await variablesOf(returnCase())).toMatchObject({ returnAddress: LINE, costByShop: '', costByCustomer: '' });
  });

  it('names no address while none is set', async () => {
    expect(await variablesOf(returnCase({ statedCostBearer: 'shop' }), null)).toMatchObject({ returnAddress: '', costByShop: 'yes' });
  });

  it('names neither the address nor the cost when no goods come back', async () => {
    expect(await variablesOf(returnCase({ goodsNotExpected: true, statedCostBearer: 'customer' }))).toMatchObject({
      returnAddress: '',
      costByShop: '',
      costByCustomer: '',
    });
  });

  it('names neither once the goods are back or proven on their way', async () => {
    for (const over of [{ goodsReceivedAt: new Date() }, { returnProofAt: new Date() }]) {
      expect(await variablesOf(returnCase({ ...over, statedCostBearer: 'shop' }))).toMatchObject({
        returnAddress: '',
        costByShop: '',
        costByCustomer: '',
      });
    }
  });

  it('names no address when a return delivery method fetches the goods', async () => {
    expect(await variablesOf(returnCase({ returnDeliveryMethodId: 'method-1', statedCostBearer: 'shop' }))).toMatchObject({
      returnAddress: '',
      costByShop: 'yes',
    });
  });

  it("gives a complaint's address, and never its cost", async () => {
    expect(await variablesOf(returnCase({ kind: 'complaint', statedCostBearer: 'shop' }))).toMatchObject({
      returnAddress: LINE,
      costByShop: '',
      costByCustomer: '',
    });
  });

  it("gives a guest's complaint the address in its own e-mail, and no cost", async () => {
    const sender = new Sender();
    const guest = returnCase({
      kind: 'complaint',
      customerAccountId: null,
      contact: { name: 'Ewa', email: 'ewa@example.com', phone: null },
      trackingVersion: 1,
      statedCostBearer: 'shop',
    } as Partial<ReturnCase>);
    await notifier({ sender }).authorized(guest);
    expect(sender.sent[0]).toMatchObject({ code: 'return_guest_authorized', to: 'ewa@example.com' });
    expect(sender.sent[0]!.variables).toMatchObject({ returnAddress: LINE });
    expect(sender.sent[0]!.variables).not.toHaveProperty('costByShop');
  });

  it('carries the variables empty without a reader of the address', async () => {
    const sender = new Sender();
    await notifier({ sender, reader: false }).authorized(returnCase({ statedCostBearer: 'customer' }));
    expect(sender.sent[0]!.variables).toMatchObject({ returnAddress: '', costByCustomer: 'yes' });
  });

  it('says the same in the built-in text used without a template sender', async () => {
    const mailer = new Mailer();
    await notifier({ mailer }).authorized(returnCase({ statedCostBearer: 'customer' }));
    expect(mailer.sent[0]!.text).toContain(`Send the goods back to: ${LINE}.`);
    expect(mailer.sent[0]!.text).toContain('You pay for sending the goods back.');

    const plain = new Mailer();
    await notifier({ mailer: plain, address: null }).authorized(returnCase());
    expect(plain.sent[0]!.text).not.toMatch(/Send the goods back to|pay(s)? for sending/);
  });
});
