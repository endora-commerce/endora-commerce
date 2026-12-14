import { Invoice, InvoiceLine } from '../../helpers/package-entities.js';
import { randomUUID } from 'crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * **The `invoices` services below are imported from the package's `dist`, not from
 * its `src`, and it is the only spelling that works here** (feature 080, T040b,
 * batch four; D-160.6.1).
 *
 * Each of them value-imports one of this module's entity classes — a decorated
 * `@Entity()` file — so importing the *service* from source evaluates the *entity*
 * from source, a second time, beside the copy the ORM registered out of `dist`.
 * For most packages that duplication is silent. For this one it is a hard refusal
 * at ORM init: `KsefSubmission` is `@TransitivelyScoped` through `Invoice`, and
 * `assertTransitiveParentsResolve` resolves a chain by **class name**, so two
 * `Invoice` classes are an ambiguity it refuses rather than guesses at —
 * `UnresolvableTenantParentError`, in `setupBackendServer`, taking every test file
 * in the process with it.
 *
 * `dist` is the same module instance the composed platform holds, so the provider
 * this file constructs operates on the entity classes the ORM knows. That is the
 * assertion these tests were always making; before the move it was true for free.
 */
import { CorrectiveInvoiceProvider } from '../../../../packages/modules/invoices/dist/backend/services/corrective-invoice.js';
import { invoicesTestCommandBus } from '../../helpers/invoices-command-bus.js';

import {
  InvoiceNumberGenerator,
  createSettingsPatternResolver,
} from '../../../../packages/modules/invoices/dist/backend/services/invoice-number-generator.js';

import type {
  CorrectiveInvoiceInput,
  CorrectiveInvoiceIssued,
} from '@endora-commerce/contracts';
import { ADMIN_COOKIE, seedInvoiceableOrder, setSellerSettings } from './helpers.js';

import { ensureSalesChannelId } from '../../helpers/sales-channel-fixtures.js';


// Feature 078, D-95: `{channel}` is rendered from the `sales_channels`

// row, so this file's channel has to be one. The per-file code keeps this

// file's numbers distinct in the shared test database, which is what the

// fabricated id used to be for.

let CH: string;

describe('invoices — corrective invoice from a return (US3)', () => {
  let h: BackendServerHandle;
  let provider: CorrectiveInvoiceProvider;

  beforeAll(async () => {
    h = await setupBackendServer();
    CH = await ensureSalesChannelId(h.em(), 'inv-corrective');
    await setSellerSettings(h);
    await h.settings.adminService.setValueForSubset(
      'invoices.numbering.invoice.pattern',
      ['inv-corrective'],
      'FVCOR {seq}/{YYYY}',
      null,
      { actorAdminUserId: '00000000-0000-0000-0000-000000000000' },
    );
    await h.settings.adminService.setValueForSubset(
      'invoices.numbering.correction.pattern',
      ['inv-corrective'],
      'KOR-T {seq}/{YYYY}',
      null,
      { actorAdminUserId: '00000000-0000-0000-0000-000000000000' },
    );
    provider = new CorrectiveInvoiceProvider(
      h.em,
      () => new InvoiceNumberGenerator(createSettingsPatternResolver(h.settings.settingsService)),
      invoicesTestCommandBus(h),
    );
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  /**
   * Narrows the port result to the issued case. `not due` is a legitimate
   * answer (an order that was never invoiced, #135), so the tests that expect a
   * document say so here instead of asserting on a possibly-absent id.
   */
  async function issuedCorrection(
    input: CorrectiveInvoiceInput,
  ): Promise<CorrectiveInvoiceIssued> {
    const result = await provider.createCorrection(input);
    if (!result.issued) throw new Error(`Expected a correction, got no document: ${result.reason}`);
    return result;
  }

  async function issueBaseInvoice(
    opts: { lineTaxRate?: number; packagingUnitName?: string } = {},
  ): Promise<{ orderId: string; itemIds: [string, string] }> {
    const { orderId, itemIds } = await seedInvoiceableOrder(h.em(), {
      salesChannelId: CH,
      ...(opts.lineTaxRate != null ? { lineTaxRate: opts.lineTaxRate } : {}),
      ...(opts.packagingUnitName ? { packagingUnitName: opts.packagingUnitName } : {}),
    });
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/orders/${orderId}/invoices`,
      cookies: ADMIN_COOKIE,
      payload: { kind: 'invoice' },
    });
    expect(res.statusCode).toBe(201);
    return { orderId, itemIds };
  }

  it('creates a correction referencing the original, with a correction-sequence number', async () => {
    const { orderId, itemIds } = await issueBaseInvoice();
    const result = await issuedCorrection({
      orderId,
      lines: [
        { orderItemId: itemIds[0], productName: 'Example Server', quantity: 1, amount: 1107 },
      ],
      total: 1107,
      currency: 'PLN',
    });
    expect(result.number).toMatch(/^KOR-T \d+\/\d{4}$/);
    const em = h.em();
    const corr = await em.findOneOrFail(Invoice, { id: result.invoiceId });
    expect(corr.kind).toBe('correction');
    expect(corr.originalInvoiceId).toBeTruthy();
    const original = await em.findOneOrFail(Invoice, { id: corr.originalInvoiceId! });
    expect(original.kind).toBe('invoice');
    const lines = await em.find(InvoiceLine, { invoiceId: corr.id });
    expect(lines).toHaveLength(1);
    // The credited amount is the gross paid for the returned quantity.
    expect(Number(lines[0]!.grossValue)).toBe(1107);
  });

  it('caps the credited total at the original invoice gross', async () => {
    const { orderId, itemIds } = await issueBaseInvoice();
    const result = await issuedCorrection({
      orderId,
      lines: [{ orderItemId: itemIds[0], productName: 'Everything', quantity: 1, amount: 999999 }],
      total: 999999,
      currency: 'PLN',
    });
    const corr = await h.em().findOneOrFail(Invoice, { id: result.invoiceId });
    expect(Number(corr.total)).toBe(6648.15); // original gross, not 999999
  });

  it('does not count a cancelled correction against the cap (#417, review of PR #423)', async () => {
    const { orderId, itemIds } = await issueBaseInvoice();
    const first = await issuedCorrection({
      orderId,
      lines: [{ orderItemId: itemIds[0], productName: 'Everything', quantity: 1, amount: 999999 }],
      total: 999999,
      currency: 'PLN',
    });
    const em = h.em().fork();
    const cancelled = await em.findOneOrFail(Invoice, { id: first.invoiceId });
    cancelled.status = 'cancelled';
    await em.flush();
    const second = await issuedCorrection({
      orderId,
      lines: [{ orderItemId: itemIds[0], productName: 'Everything', quantity: 1, amount: 1107 }],
      total: 1107,
      currency: 'PLN',
    });
    const corr = await h.em().fork().findOneOrFail(Invoice, { id: second.invoiceId });
    // Counted, the cancelled 6648.15 would leave nothing to credit.
    expect([corr.total, corr.netTotal, corr.taxTotal]).toEqual(['1107.00', '900.00', '207.00']);
  });

  /**
   * Issue #131 — the correction mirrors the VAT rate of the line it corrects
   * (product ruling 2026-08-16), not the rate in force on the correction date
   * and not a constant.
   */
  it("carries the corrected line's non-zero VAT rate", async () => {
    const { orderId, itemIds } = await issueBaseInvoice();
    const result = await issuedCorrection({
      orderId,
      lines: [
        { orderItemId: itemIds[0], productName: 'Example Server', quantity: 1, amount: 1107 },
      ],
      total: 1107,
      currency: 'PLN',
    });
    const em = h.em();
    const lines = await em.find(InvoiceLine, { invoiceId: result.invoiceId });
    expect(lines).toHaveLength(1);
    expect(Number(lines[0]!.taxRate)).toBe(0.23);
    expect(Number(lines[0]!.grossValue)).toBe(1107);
    expect(Number(lines[0]!.netValue)).toBe(900);
    expect(Number(lines[0]!.unitNetPrice)).toBe(900);
    expect(lines[0]!.orderItemId).toBe(itemIds[0]);

    // The document's own totals follow the lines: net + tax = gross.
    const corr = await em.findOneOrFail(Invoice, { id: result.invoiceId });
    expect(Number(corr.netTotal)).toBe(900);
    expect(Number(corr.taxTotal)).toBe(207);
    expect(Number(corr.total)).toBe(1107);
  });

  /**
   * The companion to the test above: a zero rate that is genuinely the
   * original's rate must survive, so a later "treat zero as absent" reading
   * cannot collapse the two cases silently.
   */
  it('still corrects a genuinely zero-rated line at zero', async () => {
    const { orderId, itemIds } = await issueBaseInvoice({ lineTaxRate: 0 });
    const result = await issuedCorrection({
      orderId,
      lines: [
        { orderItemId: itemIds[0], productName: 'Example Server', quantity: 1, amount: 900 },
      ],
      total: 900,
      currency: 'PLN',
    });
    const em = h.em();
    const lines = await em.find(InvoiceLine, { invoiceId: result.invoiceId });
    expect(lines).toHaveLength(1);
    expect(Number(lines[0]!.taxRate)).toBe(0);
    expect(Number(lines[0]!.netValue)).toBe(900);
    expect(Number(lines[0]!.grossValue)).toBe(900);

    const corr = await em.findOneOrFail(Invoice, { id: result.invoiceId });
    expect(Number(corr.netTotal)).toBe(900);
    expect(Number(corr.taxTotal)).toBe(0);
  });

  it('refuses a corrective line with no counterpart on the original invoice', async () => {
    const { orderId } = await issueBaseInvoice();
    await expect(
      provider.createCorrection({
        orderId,
        lines: [{ orderItemId: randomUUID(), productName: 'Never invoiced', quantity: 1, amount: 100 }],
        total: 100,
        currency: 'PLN',
      }),
    ).rejects.toMatchObject({ statusCode: 422 });
  });

  /**
   * Issue #135 (product ruling 2026-08-17) — a never-invoiced order has no VAT
   * document to correct, so no document is produced. What used to come out here
   * was a UUID where a correction number belongs, an empty seller/buyer
   * snapshot, `originalInvoiceId = null` and zero VAT: the shape of a
   * correction with nothing corrected.
   */
  it('issues no document for an order that was never invoiced, and says why', async () => {
    const { orderId, itemIds } = await seedInvoiceableOrder(h.em(), { salesChannelId: CH });
    const result = await provider.createCorrection({
      orderId,
      lines: [{ orderItemId: itemIds[0], productName: 'Serwer', quantity: 1, amount: 1107 }],
      total: 1107,
      currency: 'PLN',
    });
    expect(result).toEqual({ issued: false, reason: 'order_not_invoiced' });

    // Nothing was written: no correction row for that order at all.
    const corrections = await h.em().find(Invoice, { orderId, kind: 'correction' });
    expect(corrections).toHaveLength(0);
  });

  /**
   * Issue #136.1 — the corrected line keeps the unit it was invoiced in. The
   * original copies `packagingUnitSnapshot.name`, so a position sold in
   * `opak.` was being credited in `szt.` by a hard-coded default.
   */
  it("mirrors the corrected line's unit of measure", async () => {
    const { orderId, itemIds } = await issueBaseInvoice({ packagingUnitName: 'opak.' });
    const result = await issuedCorrection({
      orderId,
      lines: [
        { orderItemId: itemIds[0], productName: 'Example Server', quantity: 1, amount: 1107 },
      ],
      total: 1107,
      currency: 'PLN',
    });
    const em = h.em();
    const original = await em.findOneOrFail(Invoice, { orderId, kind: 'invoice' });
    const originalLine = await em.findOneOrFail(InvoiceLine, {
      invoiceId: original.id,
      orderItemId: itemIds[0],
    });
    expect(originalLine.unit).toBe('opak.');

    const lines = await em.find(InvoiceLine, { invoiceId: result.invoiceId });
    expect(lines[0]!.unit).toBe('opak.');
  });

  /**
   * Issue #136.4 — the correction reports the sale date of the sale it
   * corrects, not the day the correction was drawn up. The issue date stays the
   * correction's own.
   */
  it("inherits the original invoice's sale date, keeping its own issue date", async () => {
    const { orderId, itemIds } = await issueBaseInvoice();
    const em = h.em();
    const original = await em.findOneOrFail(Invoice, { orderId, kind: 'invoice' });
    // Back-date the sale so "inherited" and "today" cannot be the same value.
    original.saleDate = '2026-01-15';
    await em.flush();

    const result = await issuedCorrection({
      orderId,
      lines: [
        { orderItemId: itemIds[0], productName: 'Example Server', quantity: 1, amount: 1107 },
      ],
      total: 1107,
      currency: 'PLN',
    });
    const corr = await h.em().findOneOrFail(Invoice, { id: result.invoiceId });
    expect(corr.saleDate).toBe('2026-01-15');
    expect(corr.issuedAt.toISOString().slice(0, 10)).toBe(new Date().toISOString().slice(0, 10));
  });

  /**
   * Issue #136.2 — the credited total is capped against the original gross, and
   * two amounts in different currencies do not compare. No path produces a
   * cross-currency credit today; this is what keeps it that way.
   */
  it('refuses a correction in a currency other than the original invoice\'s', async () => {
    const { orderId, itemIds } = await issueBaseInvoice();
    await expect(
      provider.createCorrection({
        orderId,
        lines: [{ orderItemId: itemIds[0], productName: 'Serwer', quantity: 1, amount: 250 }],
        total: 250,
        currency: 'EUR',
      }),
    ).rejects.toMatchObject({
      statusCode: 422,
      code: 'INVOICE_CORRECTION_CURRENCY_MISMATCH',
      details: { invoiceCurrency: 'PLN', requestedCurrency: 'EUR' },
    });

    // The refusal is at the seam: no document, and no correction number drawn.
    const corrections = await h.em().find(Invoice, { orderId, kind: 'correction' });
    expect(corrections).toHaveLength(0);
  });
});
