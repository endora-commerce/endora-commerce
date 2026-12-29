import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EmailMailerSendInput } from '@endora-commerce/contracts';
import { InMemoryMailer } from '../../../../packages/modules/email/src/backend/services/mailer.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import {
  seedCartForStubCustomer,
  topUpStock,
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
} from '../../helpers/seed-commerce.js';
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { CUSTOMER_COOKIE } from '../invoices/helpers.js';

/**
 * Issue #3670 — a company's order of more than 100 lines: the e-mail shows the first 100, says how
 * many more there are and links to the order. An order of a personal account shows every line.
 */
describe('order confirmation of a long order (#3670)', () => {
  const mailer = new InMemoryMailer();
  let h: BackendServerHandle;
  let taxId: string | null;

  const sql = <T = unknown>(statement: string, params: unknown[] = []) =>
    h.em().getConnection().execute(statement, params) as Promise<T[]>;
  const personal = (is: boolean) =>
    sql(`update organizations set is_personal = ?, tax_id = ? where id = ?`, [is, is ? null : taxId, TEST_ORGANIZATION_ID]);

  beforeAll(async () => {
    h = await setupBackendServer({ organizationsMailer: mailer });
    taxId = (await sql<{ tax_id: string | null }>(`select tax_id from organizations where id = ?`, [TEST_ORGANIZATION_ID]))[0]!.tax_id;
  });
  afterAll(async () => {
    await personal(false);
    await teardownBackendServer(h);
  });

  /** Places the seeded one-line cart with its line repeated until there are `lines`. */
  async function place(lines: number, returnable = true): Promise<{ id: string; mail: EmailMailerSendInput }> {
    mailer.sent.length = 0;
    await seedCartForStubCustomer(h.em());
    const [seeded] = await sql<{ id: string; cart_id: string; product_id: string }>(
      `select i.id, i.cart_id, i.product_id from cart_items i join carts c on c.id = i.cart_id
        where c.organization_id = ? and c.status = 'active' order by i.created_at desc limit 1`,
      [TEST_ORGANIZATION_ID],
    );
    const { id: lineId, cart_id: cartId, product_id: productId } = seeded!;
    await topUpStock(h.em(), [productId]);
    // A product cannot be returned until the shop says so, and the button stands only where one can be.
    await sql(`update products set returnable = ? where id = ?`, [returnable, productId]);
    await sql(`update cart_items set quantity = 1 where id = ?`, [lineId]);
    const columns = (
      await sql<{ column_name: string }>(
        `select column_name from information_schema.columns where table_name = 'cart_items' and column_name <> 'id'`,
      )
    )
      .map((row) => `"${row.column_name}"`)
      .join(', ');
    await sql(
      `insert into cart_items (id, ${columns}) select gen_random_uuid(), ${columns} from cart_items, generate_series(1, ?) where id = ?`,
      [lines - 1, lineId],
    );
    expect(await sql(`select 1 from cart_items where cart_id = ?`, [cartId])).toHaveLength(lines);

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
    const { id } = (res.json() as { data: { id: string } }).data;
    expect(await sql(`select 1 from order_items where order_id = ?`, [id])).toHaveLength(lines);
    const mails = (): EmailMailerSendInput[] => mailer.sent.filter((m) => m.meta?.['kind'] === 'order_confirmation');
    await expect.poll(() => mails().length, { timeout: 15_000 }).toBeGreaterThan(0);
    return { id, mail: mails()[0]! };
  }
  const htmlRows = (mail: EmailMailerSendInput): number =>
    (mail.html ?? '').match(/<tr><td style="padding:8px;border-bottom:1px solid #f3f4f6/g)?.length ?? 0;

  it('shows a company the first 100 lines, one more line, the link and the totals', async () => {
    await personal(false);
    const { id, mail } = await place(101);
    expect(htmlRows(mail)).toBe(100);
    expect(mail.html).toMatch(new RegExp(`There is 1 more line\\. <a href="http[^"]+/orders/${id}"`));
    expect(mail.text).toMatch(new RegExp(`There is 1 more line\\. See the whole order: http\\S+/orders/${id}\\b`));
    expect(mail.html!.indexOf('Total gross')).toBeGreaterThan(mail.html!.indexOf('more line'));
  });

  it('shows every line of an order placed on a personal account', async () => {
    await personal(true);
    const { id, mail } = await place(101);
    expect(htmlRows(mail)).toBe(101);
    // The button to withdraw stands once, above the lines.
    const parts = mail.html!.split(`/orders/${id}/withdraw"`);
    expect(parts).toHaveLength(2);
    expect(htmlRows({ ...mail, html: parts[0]! })).toBe(0);
    expect(`${mail.html} ${mail.text}`).not.toMatch(/more line|whole order/);
  });

  it('has neither the link nor an empty button when no line of it can be returned', async () => {
    await personal(true);
    const { id, mail } = await place(101, false);
    expect(htmlRows(mail)).toBe(101);
    expect(mail.html).toContain('Total gross');
    expect(`${mail.html} ${mail.text}`).not.toContain(`/orders/${id}/withdraw`);
    expect(`${mail.html} ${mail.text}`).not.toMatch(/withdraw from contract|href=""/i);
  });
});
