import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EmailMailerSendInput } from '@endora-commerce/contracts';
import { runCommandOutboxDrainTick, PostgresOutboxStore } from '@endora-commerce/platform/composition';
import { ModuleDisabledError, SalesChannel } from '@endora-commerce/platform/kernel';
import { InMemoryMailer } from '../../../../packages/modules/email/src/backend/services/mailer.js';
import { Invoice, Order } from '../../helpers/package-entities.js';
import { withModuleOff } from '../../helpers/off-state.js';
import {
  seedCartForStubCustomer,
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
} from '../../helpers/seed-commerce.js';
import { systemDefaultSalesChannel } from '../../helpers/sales-channel-fixtures.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { ADMIN_COOKIE, clearSellerSettings, CUSTOMER_COOKIE, setSellerSettings } from './helpers.js';

/**
 * Issue #3448 — the shop issues the proforma of an order placed with a bank transfer, where the
 * sales channel's setting asks for it. Placed over the API, so the setting, the outbox and the
 * confirmation e-mail are the ones a shop runs.
 */
describe('invoices — the proforma of a placed order, issued by the shop (#3448)', () => {
  const mailer = new InMemoryMailer();
  let h: BackendServerHandle;
  const ACCOUNT = '00 1234 5678 0000 0000 0000 0000';
  const audit = { actorAdminUserId: '00000000-0000-0000-0000-000000000000' };
  const set = (key: string, value: unknown) => h.settings.adminService.setValueForAllChannels(key, value, null, audit);
  const automatic = (on: boolean) => set('invoices.proforma.issue_on_order', on);

  beforeAll(async () => {
    h = await setupBackendServer({ organizationsMailer: mailer });
  });
  afterAll(async () => {
    await automatic(false);
    await set('invoices.email.send_on_issue', false);
    await clearSellerSettings(h);
    await teardownBackendServer(h);
  });
  beforeEach(async () => {
    await setSellerSettings(h);
    await set('invoices.email.send_on_issue', false);
    await automatic(true);
    await seedCartForStubCustomer(h.em());
    mailer.sent.length = 0;
  });

  const log = { warn: () => undefined, error: () => undefined, info: () => undefined };
  const drain = () =>
    runCommandOutboxDrainTick({
      store: new PostgresOutboxStore(() => h.orm.em.fork()),
      handlers: h.commandHookRegistry,
      log,
    } as never);
  const rowOf = async (orderId: string) =>
    (
      await h.em().fork().getConnection().execute<Array<{ id: string; status: string; attempts: number }>>(
        `select id, status, attempts from command_outbox where object_id = ? and hook_id = 'proforma-on-order'`,
        [orderId],
      )
    )[0];
  const again = (orderId: string) =>
    h.em().fork().getConnection().execute(
      `update command_outbox set status = 'pending', available_at = now() - interval '1 minute', delivered_at = null, locked_until = null
        where object_id = ? and hook_id = 'proforma-on-order'`,
      [orderId],
    );
  const documentsOf = (orderId: string) =>
    withSystemScope('test: read the documents', () => h.em().fork().find(Invoice, { orderId }));
  const mails = (kind: string): EmailMailerSendInput[] => mailer.sent.filter((m) => m.meta?.['kind'] === kind);

  async function place(): Promise<{ id: string; confirmation: EmailMailerSendInput }> {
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
    await expect.poll(() => mails('order_confirmation').length, { timeout: 5000 }).toBeGreaterThan(0);
    return { id: (res.json() as { data: { id: string } }).data.id, confirmation: mails('order_confirmation')[0]! };
  }
  const transferDetails = async (id: string) =>
    ((await h.app.inject({ method: 'GET', url: `/api/v1/orders/${id}/transfer-details`, cookies: CUSTOMER_COOKIE })).json() as {
      data: { kind: string; number?: string } | null;
    }).data;

  it('is off until the shop turns it on', async () => {
    const definition = (await import('../../../../packages/modules/invoices/dist/manifest.js')).invoicesSettingsManifest
      .settings.find((s: { code: string }) => s.code === 'invoices.proforma.issue_on_order')!;
    expect(definition.defaultValue).toBe(false);
    await automatic(false);
    const { id, confirmation } = await place();
    await drain();
    expect(await documentsOf(id)).toEqual([]);
    expect(confirmation.text).toContain(ACCOUNT);
  });

  it('is named by the confirmation e-mail and the page after checkout, and a repeat issues nothing', async () => {
    const { id, confirmation } = await place();
    const [proforma, ...rest] = await documentsOf(id);
    expect(rest).toEqual([]);
    expect(proforma).toMatchObject({ kind: 'proforma', status: 'ready', issuedBy: 'system' });
    expect(confirmation.text).toContain(proforma!.number);
    expect(await transferDetails(id)).toEqual({ kind: 'proforma', number: proforma!.number });

    await drain();
    await again(id);
    await drain();
    expect(await rowOf(id)).toMatchObject({ status: 'delivered' });
    expect((await documentsOf(id)).map((d) => d.id)).toEqual([proforma!.id]);
    expect(mails('proforma_issued')).toEqual([]);
  });

  it('is e-mailed as a proforma when the shop e-mails documents on issue', async () => {
    await set('invoices.email.send_on_issue', true);
    const { id } = await place();
    await drain();
    await again(id);
    await drain();
    const [proforma] = await documentsOf(id);
    expect(mails('proforma_issued')).toHaveLength(1);
    expect(proforma!.emailedAt).toBeInstanceOf(Date);
    expect(mails('proforma_issued')[0]!.subject).toContain(proforma!.number);
    expect(mails('invoice_issued')).toEqual([]);
  });

  it('sends no second e-mail once an operator has sent it, and sends it again only after a failed send', async () => {
    const { id } = await place();
    const [proforma] = await documentsOf(id);
    const { emailDispatcher } = (h.container.resolve('invoices') as {
      handle: { emailDispatcher: { dispatch(id: string): Promise<unknown> } };
    }).handle;
    await set('invoices.email.send_on_issue', true);
    const send = vi.spyOn(mailer, 'send').mockRejectedValueOnce(new Error('smtp down'));
    await drain();
    send.mockRestore();
    expect(await rowOf(id)).toMatchObject({ status: 'pending' });
    expect((await documentsOf(id))[0]!.emailedAt ?? null).toBeNull();

    await withSystemScope('test: the operator sends it', () => emailDispatcher.dispatch(proforma!.id));
    await again(id);
    await drain();
    expect(await rowOf(id)).toMatchObject({ status: 'delivered' });
    expect(mails('proforma_issued')).toHaveLength(1);
  });

  it('a failure leaves the order placed with the account in its e-mail, and the outbox tries again', async () => {
    const service = (h.container.resolve('invoices') as { handle: { invoiceService: { issue: () => Promise<unknown> } } })
      .handle.invoiceService;
    const issue = vi.spyOn(service, 'issue').mockRejectedValue(new Error('not now'));
    let placed: Awaited<ReturnType<typeof place>>;
    try {
      placed = await place();
      expect(placed.confirmation.text).toContain(ACCOUNT);
      expect(await transferDetails(placed.id)).toMatchObject({ kind: 'account' });
      await drain();
      expect(await rowOf(placed.id)).toMatchObject({ status: 'pending', attempts: 1 });
      expect(await documentsOf(placed.id)).toEqual([]);
    } finally {
      issue.mockRestore();
    }
    // The confirmation e-mail had no proforma to name, so its own e-mail tells the buyer.
    await set('invoices.email.send_on_issue', true);
    await again(placed.id);
    await drain();
    expect(mails('proforma_issued')).toHaveLength(1);
    const [proforma] = await documentsOf(placed.id);
    expect(proforma).toMatchObject({ kind: 'proforma', status: 'ready' });
    expect(await transferDetails(placed.id)).toEqual({ kind: 'proforma', number: proforma!.number });
  });

  it('issues one when the checkout and the outbox ask at once', async () => {
    await automatic(false);
    const { id } = await place();
    await automatic(true);
    const { proformaOnOrder } = (h.container.resolve('invoices') as {
      handle: { proformaOnOrder: { issue(order: { id: string; salesChannelId: string }): Promise<void> } };
    }).handle;
    const order = await withSystemScope('test: read the order', () => h.em().fork().findOneOrFail(Order, { id }));
    const target = { id, salesChannelId: order.salesChannelId };
    await Promise.all([proformaOnOrder.issue(target), proformaOnOrder.issue(target), proformaOnOrder.issue(target)]);
    expect(await documentsOf(id)).toHaveLength(1);
  });

  it.each([
    ['cancelled', { status: 'cancelled' }],
    ['paid', { paymentStatus: 'paid' }],
  ])('neither issues nor e-mails one for an order that is %s by then', async (_name, change) => {
    await set('invoices.email.send_on_issue', true);
    const issued = await place();
    await automatic(false);
    mailer.sent.length = 0;
    await seedCartForStubCustomer(h.em());
    const without = await place();
    await automatic(true);
    for (const { id } of [issued, without]) {
      await withSystemScope('test: the order changes', () => h.em().fork().nativeUpdate(Order, { id }, change as never));
    }
    await drain();
    for (const { id } of [issued, without]) expect((await rowOf(id))!.status).toBe('delivered');
    expect((await documentsOf(issued.id)).map((d) => d.emailedAt ?? null)).toEqual([null]);
    expect(await documentsOf(without.id)).toEqual([]);
    // The drain may also send for an order another test placed.
    const about = mails('proforma_issued').map((m) => m.meta?.['orderId']);
    expect(about).not.toContain(issued.id);
    expect(about).not.toContain(without.id);
  });

  it('sends the e-mail once the module is back, when it goes off just before the send', async () => {
    await set('invoices.email.send_on_issue', true);
    const { id } = await place();
    const { emailDispatcher } = (h.container.resolve('invoices') as {
      handle: { emailDispatcher: { dispatch(id: string): Promise<unknown> } };
    }).handle;
    const dispatch = vi.spyOn(emailDispatcher, 'dispatch').mockRejectedValueOnce(new ModuleDisabledError('invoices'));
    await drain();
    dispatch.mockRestore();
    expect((await documentsOf(id)).map((d) => d.emailedAt ?? null)).toEqual([null]);
    await again(id);
    await drain();
    expect(await rowOf(id)).toMatchObject({ status: 'delivered' });
    expect(mails('proforma_issued').filter((m) => m.meta?.['orderId'] === id)).toHaveLength(1);
  });

  it('issues and e-mails one when the confirmation e-mail and the outbox handler run at once', async () => {
    await automatic(false);
    const { id } = await place();
    await automatic(true);
    await set('invoices.email.send_on_issue', true);
    type Target = { id: string; salesChannelId: string };
    const { proformaOnOrder } = (h.container.resolve('invoices') as {
      handle: { proformaOnOrder: { issue(order: Target): Promise<void>; afterPlacement(order: Target): Promise<void> } };
    }).handle;
    const order = await withSystemScope('test: read the order', () => h.em().fork().findOneOrFail(Order, { id }));
    const target = { id, salesChannelId: order.salesChannelId };
    await Promise.all([proformaOnOrder.issue(target), proformaOnOrder.afterPlacement(target)]);
    expect(await documentsOf(id)).toHaveLength(1);
    expect(mails('proforma_issued').filter((m) => m.meta?.['orderId'] === id)).toHaveLength(1);
  });

  const COMPANY = {
    legalName: 'Example Seller Sp. z o.o.',
    addressLine1: 'ul. Przykładowa 2',
    postalCode: '00-001',
    city: 'Warszawa',
    country: 'PL',
  };
  it.each([
    ['the VAT number', { taxId: '', company: { ...COMPANY, bankAccount: ACCOUNT } }, ['tax_id'], 'account'],
    ['a valid VAT number', { taxId: '1'.repeat(33), company: { ...COMPANY, bankAccount: ACCOUNT } }, ['tax_id'], 'account'],
    ['the bank account', { taxId: '1234567890', company: COMPANY }, ['bank_account'], 'sent_by_shop'],
    ['everything', { taxId: '', company: {} }, ['tax_id', 'company_data', 'bank_account'], 'sent_by_shop'],
  ])('without %s it issues none, tries no more and tells the operator', async (_name, seller, missing, kind) => {
    await set('invoices.email.send_on_issue', true);
    await set('invoices.seller.tax_id', seller.taxId);
    await set('invoices.seller.company_data', seller.company);
    const { id } = await place();
    await drain();
    expect(await rowOf(id)).toMatchObject({ status: 'delivered', attempts: 1 });
    expect(await documentsOf(id)).toEqual([]);
    expect(await transferDetails(id)).toMatchObject({ kind });
    const onOrder = async () =>
      (await h.app.inject({ method: 'GET', url: `/api/v1/admin/orders/${id}/proforma-on-order`, cookies: ADMIN_COOKIE })).json();
    const besideSetting = async () => {
      const { groups } = (await h.app.inject({ method: 'GET', url: '/api/v1/admin/settings', cookies: ADMIN_COOKIE })).json() as {
        groups: Array<{ settings: Array<{ code: string; notice?: { code: string; params?: { channel: string } } }> }>;
      };
      return groups.flatMap((g) => g.settings).find((s) => s.code === 'invoices.proforma.issue_on_order')!.notice;
    };
    expect(await onOrder()).toEqual({ data: { missing } });
    // The first active channel is named: every channel here shares the seller's data.
    const [channel] = await h.em().fork().find(SalesChannel, { active: true }, { orderBy: { code: 'asc' } });
    expect(await besideSetting()).toMatchObject({ code: `${missing[0]}_missing`, params: { channel: Object.values(channel!.name)[0] } });
    await automatic(false);
    expect(await onOrder()).toEqual({ data: null });
    expect(await besideSetting()).toBeUndefined();
    await automatic(true);
    await setSellerSettings(h);
    expect(await onOrder()).toEqual({ data: null });
  });

  it('issues none for an order with nothing to pay', async () => {
    await automatic(false);
    const { id } = await place();
    await withSystemScope('test: a discount paid for it all', () => h.em().fork().nativeUpdate(Order, { id }, { total: '0.00' }));
    await automatic(true);
    await drain();
    expect((await rowOf(id))!.status).toBe('delivered');
    expect(await documentsOf(id)).toEqual([]);
  });

  it('is not issued for an unpaid order with another payment method', async () => {
    await automatic(false);
    const { id } = await place();
    await h.em().fork().getConnection().execute(
      `update orders set payment_method_snapshot = jsonb_set(payment_method_snapshot, '{kind}', '"cash_on_delivery"') where id = ?`,
      [id],
    );
    await automatic(true);
    await drain();
    expect((await rowOf(id))!.status).toBe('delivered');
    expect(await documentsOf(id)).toEqual([]);
  });

  it('leaves alone an order an operator documented first, and sends nothing for it', async () => {
    await automatic(false);
    await set('invoices.email.send_on_issue', false);
    const { id } = await place();
    const issued = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/orders/${id}/invoices`,
      cookies: ADMIN_COOKIE,
      payload: { kind: 'proforma' },
    });
    expect(issued.statusCode, issued.body).toBe(201);
    await automatic(true);
    await set('invoices.email.send_on_issue', true);
    await drain();
    expect(await documentsOf(id)).toHaveLength(1);
    expect(mails('proforma_issued')).toEqual([]);
  });

  it('follows the setting of the order’s own sales channel', async () => {
    const { code } = await systemDefaultSalesChannel(h.em());
    await h.settings.adminService.setValueForSubset('invoices.proforma.issue_on_order', [code], false, null, audit);
    try {
      const { id } = await place();
      await drain();
      expect(await documentsOf(id)).toEqual([]);
    } finally {
      await h.settings.adminService.resetValuesForSubset('invoices.proforma.issue_on_order', [code], audit);
    }
  });

  it('issues nothing while the module is off', async () => {
    await withModuleOff('invoices', 'deactivated', async () => {
      const { id, confirmation } = await place();
      expect(confirmation.text).toContain('The shop will send you the details of the transfer.');
      expect(await documentsOf(id)).toEqual([]);
    });
  });
});
