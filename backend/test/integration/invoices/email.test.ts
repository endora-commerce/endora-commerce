import { Invoice } from '../../helpers/package-entities.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type {
  DocumentRenderPort,
  OrganizationPermissionPort,
  TransactionalEmailSendInput,
  TransactionalEmailSender,
  TransactionalSendOutcome,
} from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

// Feature 075, Phase C — `invoices` reads orders over `orders`' published port,
// so a hand-built service in a test takes the same implementation the container
// registers under `orderReadPort`.
import { OrderReadService } from '../../../../packages/modules/orders/dist/backend/services/order-read-port.js';
import { OrderStatusGraphService } from '../../../../packages/modules/orders/dist/backend/services/order-status-graph-service.js';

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
import { InvoiceEmailDispatcher } from '../../../../packages/modules/invoices/dist/backend/services/invoice-email-dispatch.js';

import { InvoiceService } from '../../../../packages/modules/invoices/dist/backend/services/invoice-service.js';
import { invoicesTestCommandBus } from '../../helpers/invoices-command-bus.js';


import {
  InvoiceNumberGenerator,
  createSettingsPatternResolver,
} from '../../../../packages/modules/invoices/dist/backend/services/invoice-number-generator.js';

import { SellerSettingsResolver } from '../../../../packages/modules/invoices/dist/backend/services/seller-settings.js';

import { ADMIN_COOKIE, seedInvoiceableOrder, setSellerSettings } from './helpers.js';

import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';

import { ensureSalesChannelId } from '../../helpers/sales-channel-fixtures.js';


// Feature 078, D-95: `{channel}` is rendered from the `sales_channels`

// row, so this file's channel has to be one. The per-file code keeps this

// file's numbers distinct in the shared test database, which is what the

// fabricated id used to be for.

let CH: string;

class CapturingSender implements TransactionalEmailSender {
  readonly sent: TransactionalEmailSendInput[] = [];
  async send(input: TransactionalEmailSendInput): Promise<TransactionalSendOutcome> {
    this.sent.push(input);
    return { status: 'sent' };
  }
}

describe('invoices — invoice email dispatch (US5)', () => {
  let h: BackendServerHandle;
  let sender: CapturingSender;
  let dispatcher: InvoiceEmailDispatcher;

  beforeAll(async () => {
    h = await setupBackendServer();
    CH = await ensureSalesChannelId(h.em(), 'inv-email');
    await setSellerSettings(h);
    const audit = { actorAdminUserId: '00000000-0000-0000-0000-000000000000' };
    await h.settings.adminService.setValueForSubset(
      'invoices.numbering.invoice.pattern',
      ['inv-email'],
      'FVEM {seq}/{YYYY}',
      null,
audit);
    await h.settings.adminService.setValueForAllChannels('invoices.storefront_base_url', 'https://shop.example.com', null, audit);

    sender = new CapturingSender();
    const orderReadPort = new OrderReadService(h.em, h.container.resolve<OrganizationPermissionPort>('organizationPermissionPort'), () => new OrderStatusGraphService(h.em));
    const invoiceService = new InvoiceService(
      h.em,
      orderReadPort,
      new InvoiceNumberGenerator(createSettingsPatternResolver(h.settings.settingsService)),
      new SellerSettingsResolver(h.settings.settingsService),
      invoicesTestCommandBus(h),
    );
    dispatcher = new InvoiceEmailDispatcher({
      orderReadPort,
      invoiceService,
      // `specs/152-compare-pdf-template/` — the real document-template engine,
      // the same one the download renders through (owner answer N1).
      documents: h.container.resolve<DocumentRenderPort>('documentRenderer'),
      renderDebitNote: async () => Buffer.alloc(0),
      settingsService: h.settings.settingsService,
      getSender: () => sender,
      resolveRecipientEmail: async () => 'buyer@example.com',
      resolveLanguage: async () => 'en-US',
    });
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  async function issue(kind: 'invoice' | 'proforma' = 'invoice'): Promise<string> {
    const { orderId } = await seedInvoiceableOrder(h.em(), { salesChannelId: CH });
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/orders/${orderId}/invoices`,
      cookies: ADMIN_COOKIE,
      payload: { kind },
    });
    return (res.json() as { data: { id: string } }).data.id;
  }

  it('attachment mode sends one email with a PDF attachment', async () => {
    const id = await issue();
    const result = await withSystemScope('test', () =>
      dispatcher.dispatch(id, { mode: 'attachment' }),
    );
    expect(result).toEqual({ sent: true });
    const last = sender.sent.at(-1)!;
    expect(last.code).toBe('invoice_issued');
    expect(last.to).toBe('buyer@example.com');
    expect(last.attachments).toHaveLength(1);
    expect(Buffer.from(last.attachments![0]!.content).subarray(0, 5).toString('utf8')).toBe('%PDF-');
  });

  it('link mode sends no attachment but supplies a download URL variable', async () => {
    const id = await issue();
    const result = await withSystemScope('test', () => dispatcher.dispatch(id, { mode: 'link' }));
    expect(result).toEqual({ sent: true });
    const last = sender.sent.at(-1)!;
    expect(last.attachments).toBeUndefined();
    const vars = last.variables as { invoice: { downloadUrl: string } };
    // Feature 167 (OR-14) — the storefront order page, not an unserved PDF path.
    expect(vars.invoice.downloadUrl).toMatch(/^https:\/\/shop\.example\.com\/(?:[a-z]{2,3}\/)?orders\/[0-9a-f-]+$/);
  });

  it('uses an idempotent messageId per invoice by default', async () => {
    const id = await issue();
    await withSystemScope('test', () => dispatcher.dispatch(id));
    const last = sender.sent.at(-1)!;
    expect(last.messageId).toBe(`invoice_issued:${id}`);
  });

  it('sends a proforma with its own template, never the invoice one', async () => {
    const id = await issue('proforma');
    const result = await withSystemScope('test', () => dispatcher.dispatch(id, { mode: 'attachment' }));
    expect(result).toEqual({ sent: true });
    const last = sender.sent.at(-1)!;
    expect(last.code).toBe('proforma_issued');
    expect(last.messageId).toBe(`proforma_issued:${id}`);
    expect(last.meta).toMatchObject({ kind: 'proforma_issued' });
    expect(last.attachments![0]!.filename).toMatch(/^proforma-.+\.pdf$/);
    expect(last.variables).not.toHaveProperty('invoice');
    const { proforma } = last.variables as { proforma: { number: string; orderUrl: string } };
    expect(proforma.number).not.toBe('');
    expect(proforma.orderUrl).toMatch(/^https:\/\/shop\.example\.com\/(?:[a-z]{2,3}\/)?orders\/[0-9a-f-]+$/);
  });

  it('writes the proforma e-mail in English and Polish, and never calls it the invoice', async () => {
    const { PROFORMA_ISSUED_DEFAULT } = await import(
      '../../../../packages/modules/invoices/dist/backend/email-templates/proforma-issued.default.js'
    );
    const { languages } = PROFORMA_ISSUED_DEFAULT.defaultContent as { languages: Record<string, unknown> };
    for (const language of ['en-US', 'pl-PL']) {
      const text = JSON.stringify(languages[language]);
      expect(text).toContain('{{var proforma.number}}');
      expect(text).not.toContain('{{var invoice.');
      expect(PROFORMA_ISSUED_DEFAULT.defaultSubject[language]).toContain('{{var proforma.number}}');
    }
  });

  it('a failed email does not invalidate the issued invoice, and says so', async () => {
    const id = await issue();
    const logged: Array<{ message: string; context: Record<string, unknown> }> = [];
    const throwingDispatcher = new InvoiceEmailDispatcher({
      orderReadPort: new OrderReadService(h.em, h.container.resolve<OrganizationPermissionPort>('organizationPermissionPort'), () => new OrderStatusGraphService(h.em)),
      invoiceService: new InvoiceService(
        h.em,
        new OrderReadService(h.em, h.container.resolve<OrganizationPermissionPort>('organizationPermissionPort'), () => new OrderStatusGraphService(h.em)),
        new InvoiceNumberGenerator(createSettingsPatternResolver(h.settings.settingsService)),
        new SellerSettingsResolver(h.settings.settingsService),
        invoicesTestCommandBus(h),
      ),
      // `specs/152-compare-pdf-template/` — the real document-template engine,
      // the same one the download renders through (owner answer N1).
      documents: h.container.resolve<DocumentRenderPort>('documentRenderer'),
      renderDebitNote: async () => Buffer.alloc(0),
      settingsService: h.settings.settingsService,
      getSender: () => ({
        async send() {
          throw new Error('smtp down');
        },
      }),
      resolveRecipientEmail: async () => 'buyer@example.com',
      resolveLanguage: async () => 'en-US',
      log: (message, context) => logged.push({ message, context }),
    });
    const result = await withSystemScope('test', () => throwingDispatcher.dispatch(id));
    // Contained (FR-029) — but named, and written to the log. Issue #103: this
    // used to be a bare `false` with nothing anywhere recording it.
    expect(result).toEqual({ sent: false, reason: 'failed' });
    expect(logged).toHaveLength(1);
    expect(logged[0]!.context).toMatchObject({ invoiceId: id, reason: 'failed' });
    const inv = await h.em().findOneOrFail(Invoice, { id });
    expect(inv.status).toBe('ready'); // still valid
  });
});
