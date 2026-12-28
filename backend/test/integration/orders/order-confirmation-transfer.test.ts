import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EmailMailerSendInput } from '@endora-commerce/contracts';
import { InMemoryMailer } from '../../../../packages/modules/email/src/backend/services/mailer.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import {
  seedCartForStubCustomer,
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
} from '../../helpers/seed-commerce.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { clearSellerSettings, CUSTOMER_COOKIE, setSellerSettings } from '../invoices/helpers.js';

/**
 * Issue #3302 — the confirmation e-mail of an order paid by bank transfer says how to pay, as the
 * page after checkout does. Placed over the API, so the port from `invoices`, the operator's
 * switch on it and the e-mail template are the ones a shop runs.
 */
describe('order confirmation — how to pay by bank transfer (issue #3302)', () => {
  const mailer = new InMemoryMailer();
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer({ organizationsMailer: mailer });
    await h.em().getConnection().execute(`update organizations set order_confirmation_emails = ? where id = ?`, [
      JSON.stringify(['accounts@example.com']),
      TEST_ORGANIZATION_ID,
    ]);
  });
  afterAll(async () => {
    await clearSellerSettings(h);
    await teardownBackendServer(h);
  });
  beforeEach(async () => {
    mailer.sent.length = 0;
    await seedCartForStubCustomer(h.em());
  });

  /** Places the order and answers its number and every copy of its confirmation. */
  async function place(): Promise<{ businessId: string; copies: EmailMailerSendInput[] }> {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/orders',
      cookies: CUSTOMER_COOKIE,
      payload: {
        deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
        billingAddressId: SEED_ADDRESS_BILLING_ID,
        deliveryMethodId: SEED_DELIVERY_METHOD_ID,
        paymentMethodId: SEED_PAYMENT_METHOD_ID,
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    const { businessId } = (res.json() as { data: { businessId: string } }).data;
    const copies = (): EmailMailerSendInput[] => mailer.sent.filter((m) => m.meta?.['kind'] === 'order_confirmation');
    await expect.poll(() => copies().length, { timeout: 5000 }).toBe(2);
    return { businessId, copies: copies() };
  }

  it('gives the account of the invoice settings and the order’s number, in every copy', async () => {
    await setSellerSettings(h);
    const { businessId, copies } = await place();
    expect(copies.map((m) => m.to)).toContain('accounts@example.com');
    for (const mail of copies) {
      expect(mail.text).toContain('Account number: 00 1234 5678 0000 0000 0000 0000');
      expect(mail.text).toContain(`Transfer title: ${businessId}`);
      expect(mail.html).toContain('00 1234 5678 0000 0000 0000 0000');
      expect(mail.text).not.toContain('Example Seller');
    }
  });

  it('says that the shop sends the details when no account is filled in, and names no proforma', async () => {
    await clearSellerSettings(h);
    for (const mail of (await place()).copies) {
      expect(mail.text).toContain('The shop will send you the details of the transfer.');
      expect(mail.text).not.toContain('proforma');
    }
  });

  it('says the same with the invoices module off, and gives no account', async () => {
    await setSellerSettings(h);
    await withModuleOff('invoices', 'deactivated', async () => {
      for (const mail of (await place()).copies) {
        expect(mail.text).toContain('The shop will send you the details of the transfer.');
        expect(mail.text).not.toContain('00 1234 5678');
      }
    });
  });
});
