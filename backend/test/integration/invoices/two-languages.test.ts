import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DebitNote, InvoiceDetail } from '@endora-commerce/contracts';
import { Order, OrderItem, Product } from '../../helpers/package-entities.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { ensureSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { ADMIN_COOKIE, setSellerSettings } from './helpers.js';
import { invoiceRenderInput } from '../../../../packages/modules/invoices/src/backend/document/render-invoice.js';
import { CUSTOMER_COOKIE, anyReasonId, resetReturnGraph } from '../returns/helpers.js';
import { SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';

/**
 * Issue #2556 — an order placed in English is invoiced in Polish with English beside it. A line's
 * `name` and `unit`, which an e-invoice and an accounting export read, are the primary language's,
 * on the correction as well; the document keeps its names and languages whatever happens to the
 * order, the product or the setting later.
 */
describe('invoices — two languages (#2556)', () => {
  let h: BackendServerHandle;
  let channel: string;
  const audit = { actorAdminUserId: '00000000-0000-0000-0000-000000000000' };

  beforeAll(async () => {
    h = await setupBackendServer();
    channel = await ensureSalesChannelId(h.em(), 'inv-two-lang');
    await resetReturnGraph(h.em());
    await setSellerSettings(h);
    for (const [key, pattern] of [
      ['invoices.numbering.invoice.pattern', 'FV2L {seq}/{YYYY}'],
      ['invoices.numbering.proforma.pattern', 'PF2L {seq}/{YYYY}'],
      ['invoices.numbering.correction.pattern', 'KOR2L {seq}/{YYYY}'],
      ['invoices.numbering.debit_note.pattern', 'NK2L {seq}/{YYYY}'],
    ] as const) {
      await h.settings.adminService.setValueForSubset(key, ['inv-two-lang'], pattern, null, audit);
    }
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  interface Seed {
    language?: string | null;
    /** `false`: an order placed before the names were kept for every language. */
    kept?: boolean;
    /** 6.15 off the line, gross: 5.00 net (issue #926). */
    discounted?: boolean;
  }

  /** A paid order of one product line, 3 × 10.00 net at 23 %, with a delivery of 10.00. */
  async function seedOrder(over: Seed = {}): Promise<{ orderId: string; itemId: string; productId: string }> {
    const kept = over.kept ?? true;
    const em = h.em().fork();
    const stamp = randomUUID().slice(0, 8);
    const product = em.create(Product, {
      sku: `TWO-${stamp}`,
      slug: `two-${stamp}`,
      type: 'simple',
      status: 'active',
      name: 'Name of today',
      description: '',
      visibility: 'public',
      attributeValues: {},
    });
    await em.persist(product).flush();
    return withSystemScope('invoices test: seed an order', async () => {
      const order = em.create(Order, {
        organizationId: TEST_ORGANIZATION_ID,
        placedByCustomerAccountId: TEST_CUSTOMER_ID,
        salesChannelId: channel,
        language: over.language === undefined ? 'en-US' : over.language,
        status: 'completed',
        paymentStatus: 'paid',
        vatMethod: over.discounted ? 'per_rate_discount' : 'per_rate',
        deliveryAddress: { recipientName: 'A', street: 'S', city: 'C', postalCode: '00-000', country: 'PL' },
        billingAddress: {
          recipientName: 'Buyer',
          street: 'S 1',
          city: 'Warszawa',
          postalCode: '00-002',
          country: 'PL',
          companyName: 'Example Buyer',
          taxId: '1231231230',
        },
        deliveryMethodId: randomUUID(),
        deliveryMethodSnapshot: { code: 'dm', name: 'DM', cost: 10 },
        paymentMethodId: randomUUID(),
        paymentMethodSnapshot: {
          code: 'pm',
          name: 'Bank transfer',
          kind: 'bank_transfer',
          ...(kept ? { names: { 'pl-PL': 'Primary transfer', 'en-US': 'Bank transfer' } } : {}),
        },
        subtotal: '30.00',
        taxTotal: over.discounted ? '5.75' : '6.90',
        deliveryTotal: '10.00',
        discountTotal: over.discounted ? '6.15' : '0.00',
        total: over.discounted ? '40.75' : '46.90',
        currency: 'PLN',
        placedAt: new Date(),
      });
      await em.persist(order).flush();
      const line = em.create(OrderItem, {
        orderId: order.id,
        productId: product.id,
        productSnapshot: { sku: product.sku, name: 'Cordless drill', primaryAssetUrl: null },
        ...(kept ? { productNames: { 'pl-PL': 'Primary drill', 'en-US': 'Cordless drill' } } : {}),
        quantity: 3,
        position: 0,
        unitPrice: '10.00',
        taxRate: '0.2300',
        lineTotal: '36.90',
        ...(over.discounted ? { discountAmount: '6.15', discountNet: '5.00' } : {}),
      });
      await em.persist(line).flush();
      return { orderId: order.id, itemId: line.id, productId: product.id };
    });
  }

  async function issue(orderId: string, kind = 'invoice'): Promise<InvoiceDetail> {
    const res = await h.app.inject({ method: 'POST', url: `/api/v1/admin/orders/${orderId}/invoices`, cookies: ADMIN_COOKIE, payload: { kind } });
    expect(res.statusCode, res.body).toBe(201);
    return detailOf((res.json() as { data: { id: string } }).data.id);
  }

  async function detailOf(id: string): Promise<InvoiceDetail> {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/invoices/${id}`, cookies: ADMIN_COOKIE });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: InvoiceDetail }).data;
  }

  /** Return one unit and refund it; the correction the settlement issued. */
  async function correct(orderId: string, orderItemId: string, damages?: { reason: string }): Promise<InvoiceDetail> {
    const post = async (url: string, payload: Record<string, unknown> | undefined, cookies: Record<string, string>) => {
      const res = await h.app.inject({ method: 'POST', url, cookies, ...(payload ? { payload } : {}) });
      expect(res.statusCode, res.body).toBeLessThan(300);
      return (res.json() as { data: Record<string, unknown> }).data;
    };
    const filed = await post(
      '/api/v1/returns',
      { orderId, kind: 'return', lines: [{ orderItemId, quantity: 1, reasonId: await anyReasonId(h.em()) }] },
      CUSTOMER_COOKIE,
    );
    const at = `/api/v1/admin/returns/${filed['id'] as string}`;
    await post(`${at}/authorize`, undefined, ADMIN_COOKIE);
    await post(`${at}/transition`, { to: 'received' }, ADMIN_COOKIE);
    const items = filed['items'] as Array<{ id: string; defaultRefundAmount: number }>;
    const settled = await post(
      `${at}/settlement`,
      {
        resolutionType: 'refund',
        lines: items.map((it) => ({
          returnCaseItemId: it.id,
          approvedRefundAmount: it.defaultRefundAmount - (damages ? 2 : 0),
          ...(damages ? { deductionKind: 'damages', deductionReason: damages.reason } : {}),
        })),
        refundPaymentMethodId: SEED_PAYMENT_METHOD_ID,
      },
      ADMIN_COOKIE,
    );
    return detailOf(settled['correctiveInvoiceId'] as string);
  }

  const sql = (statement: string, params: unknown[]) =>
    withSystemScope('test: change the row', () => h.em().fork().getConnection().execute(statement, params));
  const pdfOf = async (id: string) => {
    const pdf = await h.app.inject({ method: 'GET', url: `/api/v1/admin/invoices/${id}/pdf`, cookies: ADMIN_COOKIE });
    expect(pdf.statusCode).toBe(200);
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
  };

  it.each(['invoice', 'proforma'])('an English order’s %s has the primary names first and the order’s beside them', async (kind) => {
    const { orderId, itemId } = await seedOrder();
    const invoice = await issue(orderId, kind);
    expect(invoice).toMatchObject({
      primaryLanguage: 'pl-PL',
      secondaryLanguage: 'en-US',
      paymentMethod: 'Primary transfer',
      secondaryPaymentMethod: 'Bank transfer',
    });
    expect(invoice.lines[0]).toMatchObject({
      orderItemId: itemId,
      name: 'Primary drill',
      secondaryName: 'Cordless drill',
      unit: 'szt.',
      secondaryUnit: 'pcs',
    });
    expect(invoice.lines[1]).toMatchObject({ name: 'Dostawa', secondaryName: 'Delivery', secondaryUnit: 'svc' });
    await pdfOf(invoice.id);
  });

  it('a correction takes its names and languages from the invoice, never from the order', async () => {
    const { orderId, itemId } = await seedOrder();
    const invoice = await issue(orderId);
    await sql(`update "orders" set "language" = 'pl-PL' where "id" = ?`, [orderId]);
    await sql(
      `update "order_items" set "product_names" = '{"pl-PL":"Changed"}'::jsonb, "product_snapshot" = jsonb_set("product_snapshot", '{name}', '"Changed"') where "id" = ?`,
      [itemId],
    );
    await h.settings.adminService.setValueForSubset('invoices.primary_language', ['inv-two-lang'], 'en-US', null, audit);
    try {
      const correction = await correct(orderId, itemId);
      expect(correction).toMatchObject({ kind: 'correction', primaryLanguage: 'pl-PL', secondaryLanguage: 'en-US' });
      const [line] = correction.lines;
      expect(line!.name).toMatch(/^Zwrot towaru .*: Primary drill$/);
      expect(line!.secondaryName).toMatch(/^Returned goods .*: Cordless drill$/);
      expect([line!.unit, line!.secondaryUnit]).toEqual(['szt.', 'pcs']);
      expect(correction.correctionReason).toMatch(/^Zwrot towaru /);
      expect(correction.secondaryCorrectionReason).toMatch(/^Returned goods /);
      expect(await detailOf(invoice.id)).toMatchObject({ primaryLanguage: 'pl-PL', lines: invoice.lines });
      await pdfOf(correction.id);
    } finally {
      await h.settings.adminService.setValueForSubset('invoices.primary_language', ['inv-two-lang'], 'pl-PL', null, audit);
    }
  });

  it('a line that kept no names prints the order’s own, never the product’s name of today', async () => {
    const { orderId } = await seedOrder({ kept: false });
    const invoice = await issue(orderId);
    expect(invoice.lines[0]).toMatchObject({ name: 'Cordless drill', secondaryName: null, unit: 'szt.', secondaryUnit: 'pcs' });
    expect(invoice).toMatchObject({ secondaryLanguage: 'en-US', paymentMethod: 'Bank transfer', secondaryPaymentMethod: null });
    expect(JSON.stringify(invoice)).not.toContain('Name of today');
  });

  it('a Polish order is invoiced in Polish only', async () => {
    const { orderId } = await seedOrder({ language: 'pl-PL' });
    const invoice = await issue(orderId);
    expect(invoice).toMatchObject({ primaryLanguage: 'pl-PL', secondaryLanguage: null, secondaryPaymentMethod: null });
    for (const line of invoice.lines) expect([line.secondaryName, line.secondaryUnit]).toEqual([null, null]);
  });

  it('an order without a language gets the one its messages are written in, kept on the invoice', async () => {
    const { orderId } = await seedOrder({ language: null });
    const invoice = await issue(orderId);
    expect(invoice.secondaryLanguage).toMatch(/^en/);
  });

  it('a debit note is in the languages, and names the product, of the invoice it refers to (#3389)', async () => {
    const { orderId, itemId } = await seedOrder();
    await issue(orderId);
    await sql(`update "orders" set "language" = 'pl-PL' where "id" = ?`, [orderId]);
    await sql(`update "order_items" set "product_names" = '{"pl-PL":"Changed"}'::jsonb where "id" = ?`, [itemId]);
    await correct(orderId, itemId, { reason: 'Scratched' });
    const get = (url: string) => h.app.inject({ method: 'GET', url, cookies: ADMIN_COOKIE });
    const [listed] = ((await get(`/api/v1/admin/debit-notes?filter[orderId]=${orderId}`)).json() as { data: Array<{ id: string }> }).data;
    const note = ((await get(`/api/v1/admin/debit-notes/${listed!.id}`)).json() as { data: DebitNote }).data;
    expect(note).toMatchObject({ primaryLanguage: 'pl-PL', secondaryLanguage: 'en-US', total: 2 });
    expect(note.lines[0]!.name).toMatch(/^Odszkodowanie \(Scratched\) — zwrot .*: Primary drill$/);
    expect(note.lines[0]!.secondaryName).toMatch(/^Damages \(Scratched\), return .*: Cordless drill$/);
    const [stored] = (await sql(`select "issued_labels" as "labels" from "debit_notes" where "id" = ?`, [note.id])) as Array<{
      labels: { primary: Record<string, string>; secondary: Record<string, string> };
    }>;
    expect(stored!.labels.primary['pdf.label.seller']).toBe('Sprzedawca');
    expect(stored!.labels.secondary['debitNote.setOff']).toBe('Settled by set-off against the refund (return {rma} of {date})');
    const pdf = await get(`/api/v1/admin/debit-notes/${note.id}/pdf`);
    expect(pdf.statusCode).toBe(200);
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('a correction of an invoice issued before the two languages stays in Polish only', async () => {
    const { orderId, itemId } = await seedOrder();
    const invoice = await issue(orderId);
    await sql(`update "invoices" set "primary_language" = null, "secondary_language" = null, "secondary_payment_method" = null where "id" = ?`, [invoice.id]);
    await sql(`update "invoice_lines" set "name" = 'Cordless drill', "secondary_name" = null, "secondary_unit" = null where "invoice_id" = ? and "ordinal" = 1`, [invoice.id]);
    const correction = await correct(orderId, itemId);
    expect(correction).toMatchObject({ primaryLanguage: null, secondaryLanguage: null, secondaryCorrectionReason: null });
    expect(correction.lines[0]!.name).toMatch(/^Zwrot towaru .*: Cordless drill$/);
    expect(correction.lines[0]!.secondaryName).toBeNull();
  });

  describe('an issued document keeps its labels', () => {
    const connection = () => h.em().fork().getConnection();
    const refreshLanguages = () => (h.container.resolve('translationLanguages') as { refresh(): Promise<boolean> }).refresh();
    async function germanActive(active: boolean): Promise<void> {
      await connection().execute(
        `insert into "languages" ("code", "label", "is_default", "is_active", "sort_order", "created_at", "updated_at")
         values ('de-DE', 'Deutsch', false, ?, 2, now(), now()) on conflict ("code") do update set "is_active" = excluded."is_active"`,
        [active],
      );
      await refreshLanguages();
    }
    const clearOverrides = () => connection().execute(`delete from "translation_overrides" where "namespace" = 'invoices'`);
    async function override(language: string, key: string, text: string): Promise<void> {
      const res = await h.app.inject({
        method: 'PUT',
        url: '/api/v1/admin/i18n/translations/override',
        cookies: ADMIN_COOKIE,
        payload: { surface: 'platform', namespace: 'invoices', key, language, salesChannelId: null, forms: { other: text } },
      });
      expect(res.statusCode, res.body).toBe(200);
    }
    function textsOf(node: unknown): string[] {
      if (typeof node === 'string') return [node];
      if (Array.isArray(node)) return node.flatMap(textsOf);
      return node && typeof node === 'object' ? Object.values(node).flatMap(textsOf) : [];
    }
    /** What a download of the PDF prints now. */
    async function printed(id: string): Promise<string[]> {
      const renderer = h.container.resolve('documentRenderer') as {
        buildDefinition(input: unknown): Promise<{ definition: { content: unknown } }>;
      };
      return textsOf((await renderer.buildDefinition(invoiceRenderInput(await detailOf(id)))).definition.content);
    }

    afterAll(async () => {
      await clearOverrides();
      await connection().execute(`delete from "languages" where "code" = 'de-DE'`);
      await refreshLanguages();
    });

    it('when German labels are added, the Polish ones change, and German is switched off', async () => {
      const early = await seedOrder({ language: 'de-DE' });
      const invoice = await issue(early.orderId);
      const before = await printed(invoice.id);
      expect(before.some((t) => t.startsWith('Data wystawienia / Issue date: '))).toBe(true);

      await germanActive(true);
      await override('de', 'pdf.label.issuedAt', 'Ausstellungsdatum');
      await override('pl', 'pdf.label.saleDate', 'Dzień sprzedaży');
      expect(await printed(invoice.id)).toEqual(before);

      const later = await issue((await seedOrder({ language: 'de-DE' })).orderId, 'proforma');
      const german = await printed(later.id);
      expect(german.some((t) => t.startsWith('Data wystawienia / Ausstellungsdatum: '))).toBe(true);
      expect(german.some((t) => t.startsWith('Dzień sprzedaży / '))).toBe(true);

      // A correction is issued today, in the languages of its invoice.
      const correction = await correct(early.orderId, early.itemId);
      const corrected = await printed(correction.id);
      expect(corrected.some((t) => t.startsWith('Data wystawienia / Ausstellungsdatum: '))).toBe(true);

      await germanActive(false);
      await clearOverrides();
      await refreshLanguages();
      expect(await printed(later.id)).toEqual(german);
      expect(await printed(correction.id)).toEqual(corrected);
      expect(await printed(invoice.id)).toEqual(before);

      const [size] = await connection().execute<{ bytes: number }[]>(
        `select pg_column_size("issued_labels") as bytes from "invoices" where "id" = ?`,
        [later.id],
      );
      expect(Number(size!.bytes)).toBeLessThan(4096);
    });

    it('the net discount’s column among them, in both languages (#926)', async () => {
      const { orderId, itemId } = await seedOrder({ discounted: true });
      const invoice = await issue(orderId);
      expect(invoice.lines[0]).toMatchObject({ discountNet: 5, netValue: 25, secondaryName: 'Cordless drill' });
      expect(invoice.lines.map((l) => l.lineKind)).not.toContain('discount');
      const before = await printed(invoice.id);
      expect(before.join(' ')).toMatch(/Rabat netto\s+Net discount/);
      await override('pl', 'pdf.column.discountNet', 'Upust');
      expect(await printed(invoice.id)).toEqual(before);
      expect((await correct(orderId, itemId)).total).toBe(10.25);
    });

    it('and one without them reads the labels of today', async () => {
      const { orderId } = await seedOrder();
      const invoice = await issue(orderId);
      await sql(`update "invoices" set "issued_labels" = null where "id" = ?`, [invoice.id]);
      await override('pl', 'pdf.label.saleDate', 'Dzień sprzedaży');
      expect((await printed(invoice.id)).some((t) => t.startsWith('Dzień sprzedaży / Sale date: '))).toBe(true);
    });
  });
});
