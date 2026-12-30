import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EmailMailerSendInput, OrderReturnContextPort, WithdrawalFunctionReadPort } from '@endora-commerce/contracts';
import { InMemoryMailer } from '../../../../packages/modules/email/src/backend/services/mailer.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import {
  seedCartForStubCustomer,
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
} from '../../helpers/seed-commerce.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { CUSTOMER_COOKIE } from '../invoices/helpers.js';

/**
 * Issue #905 — an order records whether a consumer placed it, and the confirmation e-mail of a
 * consumer's order links to the form that withdraws from it (Directive 2011/83 art. 11a).
 */
describe('order placement — what it knows of a consumer (#905)', () => {
  const mailer = new InMemoryMailer();
  let h: BackendServerHandle;
  let taxId: string | null;

  const sql = (statement: string, params: unknown[] = []) => h.em().getConnection().execute(statement, params);

  const returnable = (value: boolean) => sql(`update products set returnable = ? where id = ?`, [value, SEED_PRODUCT_101_ID]);

  beforeAll(async () => {
    h = await setupBackendServer({ organizationsMailer: mailer });
    [{ tax_id: taxId }] = (await sql(`select tax_id from organizations where id = ?`, [TEST_ORGANIZATION_ID])) as [
      { tax_id: string | null },
    ];
  });
  afterAll(async () => {
    await company();
    await returnable(false);
    await teardownBackendServer(h);
  });
  beforeEach(async () => {
    mailer.sent.length = 0;
    await seedCartForStubCustomer(h.em());
    // Nobody withdraws from what cannot be returned, and a product cannot until somebody says so.
    await returnable(true);
  });

  const company = () => sql(`update organizations set is_personal = false, tax_id = ? where id = ?`, [taxId, TEST_ORGANIZATION_ID]);
  const personal = () => sql(`update organizations set is_personal = true, tax_id = null where id = ?`, [TEST_ORGANIZATION_ID]);

  async function place(extra: Record<string, unknown> = {}): Promise<{ id: string; mail: EmailMailerSendInput }> {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/orders',
      cookies: CUSTOMER_COOKIE,
      payload: {
        deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
        billingAddressId: SEED_ADDRESS_BILLING_ID,
        deliveryMethodId: SEED_DELIVERY_METHOD_ID,
        paymentMethodId: SEED_PAYMENT_METHOD_ID,
        ...extra,
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    const { id } = (res.json() as { data: { id: string } }).data;
    const mails = (): EmailMailerSendInput[] => mailer.sent.filter((m) => m.meta?.['kind'] === 'order_confirmation');
    await expect.poll(() => mails().length, { timeout: 5000 }).toBeGreaterThan(0);
    return { id, mail: mails()[0]! };
  }
  const buyer = async (id: string) =>
    (await h.container.resolve<OrderReturnContextPort>('orderReturnContextPort').getReturnContext(id))!.buyerAtPlacement;

  it('links to the form of that order for a consumer, in the text and the HTML part', async () => {
    await personal();
    const { id, mail } = await place();
    expect(await buyer(id)).toEqual({ personalAccount: true, taxIdGiven: false, taxId: null });
    expect(mail.text).toMatch(new RegExp(`Withdraw from contract here: \\S+/orders/${id}/withdraw`));
    expect(mail.html).toContain(`/orders/${id}/withdraw"`);
  });

  it('keeps the link when a personal account gave a tax ID, and records that it did', async () => {
    await personal();
    const { id, mail } = await place({ billingCompanyName: 'Jan Kowalski', billingTaxId: '5260001246' });
    expect(await buyer(id)).toEqual({ personalAccount: true, taxIdGiven: true, taxId: '5260001246' });
    expect(mail.text).toContain(`/orders/${id}/withdraw`);
  });

  it('leaves it out for a company', async () => {
    await company();
    const { id, mail } = await place();
    expect(await buyer(id)).toMatchObject({ personalAccount: false });
    expect(`${mail.text} ${mail.html}`).not.toMatch(/withdraw/i);
  });

  it('leaves it out when no product of the order can be returned, and keeps it when one can', async () => {
    await personal();
    const { id } = await place();
    const form = h.container.resolve<WithdrawalFunctionReadPort>('withdrawalFunctionReadPort');
    await sql(`update order_items set returnable_at_purchase = false where order_id = ?`, [id]);
    expect(await form.addressForOrder(id, 'en-US')).toBeNull();
    await sql(`update order_items set returnable_at_purchase = true where id = (select min(id::text)::uuid from order_items where order_id = ?)`, [id]);
    expect(await form.addressForOrder(id, 'en-US')).toContain(`/orders/${id}/withdraw`);
  });

  it('leaves it out with the returns module off, and still sends the e-mail', async () => {
    await personal();
    await withModuleOff('returns', 'deactivated', async () => {
      const { mail } = await place();
      expect(`${mail.text} ${mail.html}`).not.toMatch(/withdraw/i);
    });
  });

  it('leaves it out when its address cannot be read, and says so in the log with the order', async () => {
    await personal();
    const form = h.container.resolve<WithdrawalFunctionReadPort>('withdrawalFunctionReadPort');
    const read = vi.spyOn(form, 'addressForOrder').mockRejectedValue(new Error('no answer'));
    const { log } = h.container.resolve<() => { log: { warn: (...entry: unknown[]) => void } }>('orderServiceAccessor')();
    const warn = vi.spyOn(log, 'warn');
    try {
      const { id, mail } = await place();
      expect(`${mail.text} ${mail.html}`).not.toMatch(/withdraw/i);
      expect(warn).toHaveBeenCalledWith(expect.objectContaining({ orderId: id }), expect.stringContaining('without the link'));
    } finally {
      read.mockRestore();
      warn.mockRestore();
    }
  });

  it('answers nothing for an order placed before it was recorded', async () => {
    await personal();
    const { id } = await place();
    await sql(`update orders set placed_by_personal_account = null, placed_with_tax_id = null where id = ?`, [id]);
    expect(await buyer(id)).toBeNull();
  });
});
