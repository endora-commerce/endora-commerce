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
import {
  InvoiceNumberGenerator,
  createSettingsPatternResolver,
} from '../../../../packages/modules/invoices/dist/backend/services/invoice-number-generator.js';
import type { InvoicePaidHostPort } from '@endora-commerce/contracts';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
// A constant module with no entity behind it, so its source is safe to import beside `dist`.
import { INVOICES_AUDIT_KEYS } from '../../../../packages/modules/invoices/src/backend/services/invoice-audit-state.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { ADMIN_COOKIE, seedInvoiceableOrder, setSellerSettings } from './helpers.js';
import { invoicesTestCommandBus } from '../../helpers/invoices-command-bus.js';
import { ensureSalesChannelId } from '../../helpers/sales-channel-fixtures.js';

// Feature 078, D-95: `{channel}` is rendered from the `sales_channels`

// row, so this file's channel has to be one. The per-file code keeps this

// file's numbers distinct in the shared test database, which is what the

// fabricated id used to be for.

let CH: string;

/**
 * What `seedInvoiceableOrder` writes into the order an invoice is drawn from: the buyer, the
 * lines and the gross total (#470, `specs/conventions/audit-state.md` §6). None of it, and
 * neither the Organization nor the customer account, may reach the audit log.
 */
const SENTINELS = [
  TEST_ORGANIZATION_ID,
  TEST_CUSTOMER_ID,
  'Jan Kowalski',
  'Example Buyer',
  '1231231230',
  'ul. Testowa',
  'Example Server',
  'Example Labour Hours',
  6648.15,
];

function expectClassifiedKeys(row: AuditLogEntry | null): void {
  const keys = [...Object.keys(row?.stateBefore ?? {}), ...Object.keys(row?.stateAfter ?? {})];
  expect(keys.length).toBeGreaterThan(0);
  for (const key of keys) expect(INVOICES_AUDIT_KEYS.has(key), key).toBe(true);
}

describe('invoices — audit logging (FR-035)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
    CH = await ensureSalesChannelId(h.em(), 'inv-audit');
    await setSellerSettings(h);
    await h.settings.adminService.setValueForSubset(
      'invoices.numbering.invoice.pattern',
      ['inv-audit'],
      'FVAU {seq}/{YYYY}',
      null,
      { actorAdminUserId: '00000000-0000-0000-0000-000000000000' },
    );
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('records invoice.issued on issuance', async () => {
    const { orderId } = await seedInvoiceableOrder(h.em(), { salesChannelId: CH });
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/orders/${orderId}/invoices`,
      cookies: ADMIN_COOKIE,
      payload: { kind: 'invoice' },
    });
    const issued = (res.json() as { data: { id: string; grossTotal: string | number } }).data;
    const id = issued.id;
    const row = await h.em().findOne(AuditLogEntry, { action: 'invoice.issued', objectId: id });
    expect(row).not.toBeNull();
    // Names and structure, never values (#470, D-288): the invoice is the
    // Organization's, the audit log is read without its reach.
    expect(row?.stateAfter).not.toHaveProperty('grossTotal');
    expect(JSON.stringify(row?.stateAfter)).not.toContain(String(Number(issued.grossTotal)));
    expect(row?.stateAfter).toMatchObject({ kind: 'invoice', orderId });
    expectNoAuditValues([row!], SENTINELS);
    expectClassifiedKeys(row);
  });

  it('records invoice.corrected on a correction', async () => {
    const { orderId, itemIds } = await seedInvoiceableOrder(h.em(), { salesChannelId: CH });
    await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/orders/${orderId}/invoices`,
      cookies: ADMIN_COOKIE,
      payload: { kind: 'invoice' },
    });
    const provider = new CorrectiveInvoiceProvider(
      h.em,
      () => new InvoiceNumberGenerator(createSettingsPatternResolver(h.settings.settingsService)),
      invoicesTestCommandBus(h),
    );
    const result = await provider.createCorrection({
      orderId,
      lines: [{ orderItemId: itemIds[0], productName: 'X', quantity: 1, amount: 100 }],
      total: 100,
      currency: 'PLN',
    });
    // The order was invoiced above, so a correction is due (#135).
    if (!result.issued) throw new Error(`Expected a correction: ${result.reason}`);
    const row = await h.em().findOne(AuditLogEntry, { action: 'invoice.corrected', objectId: result.invoiceId });
    expect(row).not.toBeNull();
    // Names and structure, never values (#470): what was credited, by count and kind, not by amount.
    expect(row?.stateAfter).not.toHaveProperty('credited');
    expect(row?.stateAfter).not.toHaveProperty('charges');
    expect(row?.stateAfter).toMatchObject({ orderId, priceReductionLines: 0 });
    expectNoAuditValues([row!], SENTINELS);
    expectClassifiedKeys(row);
  });

  it('records a vendor\'s "paid" message for a correction, and leaves it unpaid (#3306)', async () => {
    const { orderId, itemIds } = await seedInvoiceableOrder(h.em(), { salesChannelId: CH });
    const issued = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/orders/${orderId}/invoices`,
      cookies: ADMIN_COOKIE,
      payload: { kind: 'invoice' },
    });
    const originalId = (issued.json() as { data: { id: string } }).data.id;
    const provider = new CorrectiveInvoiceProvider(
      h.em,
      () => new InvoiceNumberGenerator(createSettingsPatternResolver(h.settings.settingsService)),
      invoicesTestCommandBus(h),
    );
    const correction = await provider.createCorrection({
      orderId,
      lines: [{ orderItemId: itemIds[0], productName: 'X', quantity: 1, amount: 100 }],
      total: 100,
      currency: 'PLN',
    });
    if (!correction.issued) throw new Error(`Expected a correction: ${correction.reason}`);

    // The way the ledger's webhook reaches this module: its port, in a system scope.
    // Three messages, two of them at the same time: one entry.
    const report = () =>
      withSystemScope('test: a vendor reports a correction as paid', () =>
        h.container.resolve<InvoicePaidHostPort>('invoicePaidHostPort').recordPaidFromLedger(correction.invoiceId),
      );
    await Promise.all([report(), report()]);
    await report();

    const [stored] = await h
      .em()
      .execute<Array<{ paid_total: string }>>(`select paid_total from invoices where id = ?`, [correction.invoiceId]);
    expect(Number(stored?.paid_total)).toBe(0);
    const rows = await h
      .em()
      .find(AuditLogEntry, { action: 'invoice.vendor_paid_not_applied', objectId: correction.invoiceId });
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.stateBefore ?? null).toBeNull();
    expect(row.stateAfter).toMatchObject({ kind: 'correction', orderId, originalInvoiceId: originalId });
    expectNoAuditValues([row], SENTINELS);
    expectClassifiedKeys(row);
  });
});
