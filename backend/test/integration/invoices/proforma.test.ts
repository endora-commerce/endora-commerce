import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES, type InvoiceDetail } from '@endora-commerce/contracts';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { Invoice, InvoiceLine, Order } from '../../helpers/package-entities.js';
import { ScriptedLedgerFixtureClient } from '../../helpers/ledger-fixture-client.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { prepareLedgerFixtureVatCopy } from '../invoice_ledger/fixture-vendor.js';
import { ADMIN_COOKIE, seedInvoiceableOrder, setSellerSettings } from './helpers.js';
import { CUSTOMER_COOKIE } from '../returns/helpers.js';

/**
 * Issue #3448 — an operator can issue a proforma for an order placed in the shop. Until 0.118.0
 * checkout stored an empty `pending` one with every order, which nothing completed and which
 * refused the real one.
 */
describe('invoices — the proforma of an order (#3448)', () => {
  let h: BackendServerHandle;
  let channel: string;
  const CODE = 'inv-proforma';
  const audit = { actorAdminUserId: '00000000-0000-0000-0000-000000000000' };
  const set = (key: string, value: unknown) =>
    h.settings.adminService.setValueForSubset(key, [CODE], value, null, audit);

  beforeAll(async () => {
    process.env['SETTINGS_SECRET_ENCRYPTION_KEY'] ??= randomBytes(32).toString('base64');
    h = await setupBackendServer({
      deployment: 'example',
      moduleOverrides: { ledgerFixtureHttp: new ScriptedLedgerFixtureClient() },
    });
    channel = await prepareLedgerFixtureVatCopy(h, CODE, 'FVPF {seq}/{YYYY}');
    await setSellerSettings(h);
    await set('invoices.numbering.proforma.pattern', 'PF {seq}/{YYYY}');
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  type Answer = { statusCode: number; body: string; json(): unknown };
  const request = (orderId: string, kind: 'invoice' | 'proforma' = 'proforma'): Promise<Answer> =>
    h.app.inject({ method: 'POST', url: `/api/v1/admin/orders/${orderId}/invoices`, cookies: ADMIN_COOKIE, payload: { kind } });
  async function issue(orderId: string, kind: 'invoice' | 'proforma' = 'proforma'): Promise<InvoiceDetail> {
    const res = await request(orderId, kind);
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: InvoiceDetail }).data;
  }
  const errorOf = (res: Answer) =>
    (res.json() as { error: { code: string; message: string; details?: Record<string, unknown> } }).error;
  const seq = (number: string): number => Number(/ (\d+)\//.exec(number)![1]);
  const proformasOf = (orderId: string) =>
    withSystemScope('test: read the proformas', () => h.em().fork().find(Invoice, { orderId, kind: 'proforma' }));

  /** The order's documents, and its automatic invoices that wait for a return. */
  const documentsOf = (orderId: string) =>
    withSystemScope('test: read the documents', () => {
      const em = h.em().fork();
      return Promise.all([em.find(Invoice, { orderId }), em.getConnection().execute('select 1 from invoice_deferred_issues where order_id = ?', [orderId])]);
    });

  /** An order as checkout left it until 0.118.0, with its empty proforma. */
  async function placedBefore(): Promise<{ orderId: string; rowId: string }> {
    const { orderId } = await seedInvoiceableOrder(h.em(), { salesChannelId: channel });
    const em = h.em().fork();
    const row = em.create(Invoice, {
      orderId,
      kind: 'proforma',
      number: `2026-12-01/${orderId.slice(0, 8)}`,
      currency: 'PLN',
      total: '10.00',
      status: 'pending',
    });
    await em.persist(row).flush();
    return { orderId, rowId: row.id };
  }

  it('is issued for an order, and the buyer lists and downloads it', async () => {
    const { orderId } = await seedInvoiceableOrder(h.em(), { salesChannelId: channel });
    const proforma = await issue(orderId);
    expect(proforma).toMatchObject({ kind: 'proforma', status: 'ready' });
    expect(proforma.number).toMatch(/^PF \d+\//);

    const buyer = (url: string) => h.app.inject({ method: 'GET', url, cookies: CUSTOMER_COOKIE });
    const listed = (await buyer(`/api/v1/orders/${orderId}/invoices`)).json() as { data: Array<{ id: string; downloadHref: string }> };
    expect(listed.data.map((d) => d.id)).toEqual([proforma.id]);
    const pdf = await buyer(listed.data[0]!.downloadHref);
    expect(pdf.statusCode).toBe(200);
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('takes over the empty one an order placed before the upgrade has', async () => {
    const { orderId, rowId } = await placedBefore();
    const proforma = await issue(orderId);
    expect(proforma.id).toBe(rowId);
    expect(proforma).toMatchObject({ status: 'ready', primaryLanguage: 'pl-PL' });
    expect(proforma.number).toMatch(/^PF \d+\//);
    expect(proforma.lines.length).toBeGreaterThan(0);
    expect(proforma.grossTotal).not.toBe(10);
    const [row, ...others] = await proformasOf(orderId);
    expect(others).toEqual([]);
    expect(row!.issuedLabels?.primary['pdf.title.proforma']).toBe('Faktura proforma');
    // Dated the day it was issued, not the day the order was placed.
    expect(row!.issuedAt.getTime()).toBeGreaterThan(Date.now() - 60_000);
    // The audit entry says which row was taken over.
    const entry = await h.em().fork().findOne(AuditLogEntry, { action: 'invoice.issued', objectId: rowId });
    expect(entry!.stateBefore).toEqual({ number: `2026-12-01/${orderId.slice(0, 8)}`, kind: 'proforma', orderId });
    expect(entry!.stateAfter).toMatchObject({ number: proforma.number });
  });

  it('leaves the empty one out of the admin list until it is issued', async () => {
    const { orderId, rowId } = await placedBefore();
    const list = async () =>
      (
        (
          await h.app.inject({ method: 'GET', url: `/api/v1/admin/invoices?filter[orderId]=${orderId}`, cookies: ADMIN_COOKIE })
        ).json() as { data: Array<{ id: string }> }
      ).data.map((d) => d.id);
    expect(await list()).toEqual([]);
    const invoice = await issue(orderId, 'invoice');
    expect(await list()).toEqual([invoice.id]);
    await issue(orderId);
    expect((await list()).sort()).toEqual([invoice.id, rowId].sort());
  });

  it.each([
    ['placed before the upgrade', async () => (await placedBefore()).orderId],
    ['with no proforma yet', async () => (await seedInvoiceableOrder(h.em(), { salesChannelId: channel })).orderId],
  ])('two operators at once issue one, and one number is drawn: an order %s', async (_name, seed) => {
    const before = seq((await issue((await seedInvoiceableOrder(h.em(), { salesChannelId: channel })).orderId)).number);
    const orderId = await seed();
    const answers = await Promise.all([request(orderId), request(orderId)]);
    expect(answers.map((a) => a.statusCode).sort()).toEqual([201, 409]);

    const [row, ...others] = await proformasOf(orderId);
    expect(others).toEqual([]);
    expect(seq(row!.number)).toBe(before + 1);
    const refused = errorOf(answers.find((a) => a.statusCode === 409)!);
    expect(refused.code).toBe(ERROR_CODES.PROFORMA_ALREADY_ISSUED);
    expect(refused.message).toContain(row!.number);

    const next = await issue((await seedInvoiceableOrder(h.em(), { salesChannelId: channel })).orderId);
    expect(seq(next.number)).toBe(before + 2);
  });

  it('is refused for a cancelled order, with its own message', async () => {
    const { orderId } = await placedBefore();
    await withSystemScope('test: cancel the order', () => h.em().fork().nativeUpdate(Order, { id: orderId }, { status: 'cancelled' }));
    const res = await request(orderId);
    expect(res.statusCode).toBe(409);
    expect(errorOf(res).code).toBe(ERROR_CODES.PROFORMA_ORDER_CANCELLED);
    expect((await proformasOf(orderId)).map((p) => p.status)).toEqual(['pending']);
  });

  it('is issued for an order that has its VAT invoice', async () => {
    const { orderId } = await placedBefore();
    await issue(orderId, 'invoice');
    expect((await issue(orderId)).status).toBe('ready');
  });

  it('says whether issuing sends an e-mail', async () => {
    const { orderId } = await seedInvoiceableOrder(h.em(), { salesChannelId: channel });
    const ask = async (id: string) =>
      h.app.inject({ method: 'GET', url: `/api/v1/admin/orders/${id}/invoices/email-on-issue`, cookies: ADMIN_COOKIE });
    for (const enabled of [true, false]) {
      await set('invoices.email.send_on_issue', enabled);
      expect((await ask(orderId)).json()).toEqual({ data: { enabled } });
    }
    expect((await ask('00000000-0000-4000-8000-00000000dead')).statusCode).toBe(404);
    expect((await ask('not-an-id')).statusCode).toBe(404);
  });

  describe('where a vendor numbers the invoices', () => {
    beforeAll(async () => {
      const routing = await h.app.inject({
        method: 'PUT',
        url: '/api/v1/admin/invoice-ledger/routing',
        cookies: ADMIN_COOKIE,
        payload: { numberingMode: 'vendor', confirm: true },
      });
      expect(routing.statusCode, routing.body).toBe(200);
    });

    it('has the shop’s own number at once, and leaves no gap in the VAT invoices', async () => {
      const order = async () => (await seedInvoiceableOrder(h.em(), { salesChannelId: channel })).orderId;
      const first = await issue(await order(), 'invoice');
      const proforma = await issue(await order());
      const second = await issue(await order(), 'invoice');
      expect(proforma.status).toBe('ready');
      expect(proforma.number).toMatch(/^PF \d+\//);
      // The VAT invoices wait for the vendor, each with the next number of their own sequence.
      expect([first.status, second.status]).toEqual(['pending', 'pending']);
      expect(seq(second.number)).toBe(seq(first.number) + 1);
    });

    it('a cancelled order without a document is refused before anything is written', async () => {
      const { orderId } = await seedInvoiceableOrder(h.em(), { salesChannelId: channel });
      const before = seq((await issue((await seedInvoiceableOrder(h.em(), { salesChannelId: channel })).orderId)).number);
      await withSystemScope('test: cancel the order', () => h.em().fork().nativeUpdate(Order, { id: orderId }, { status: 'cancelled' }));
      const res = await request(orderId);
      expect(res.statusCode).toBe(409);
      expect(errorOf(res).code).toBe(ERROR_CODES.PROFORMA_ORDER_CANCELLED);
      expect(await documentsOf(orderId)).toEqual([[], []]);
      // No number was drawn for it.
      expect(seq((await issue((await seedInvoiceableOrder(h.em(), { salesChannelId: channel })).orderId)).number)).toBe(before + 1);
    });

    it('one that waited for the vendor before the upgrade keeps the number it drew', async () => {
      const { orderId } = await seedInvoiceableOrder(h.em(), { salesChannelId: channel });
      const waiting = await issue(orderId);
      await withSystemScope('test: as before the upgrade', () =>
        h.em().fork().nativeUpdate(Invoice, { id: waiting.id }, { status: 'pending' }),
      );
      const proforma = await issue(orderId);
      expect(proforma).toMatchObject({ id: waiting.id, number: waiting.number, status: 'ready' });
      const lines = await withSystemScope('test: read the lines', () => h.em().fork().count(InvoiceLine, { invoiceId: waiting.id }));
      expect(lines).toBe(waiting.lines.length);
    });
  });
});
