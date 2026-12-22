import { randomUUID } from 'crypto';
import { grossFromNetHalfUp, type ExternalDocumentRef } from '@endora-commerce/contracts';
import type { EntityManager } from '@mikro-orm/postgresql';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import type { BackendServerHandle } from '../../helpers/test-server.js';
import { systemDefaultSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { Invoice, Order, OrderItem } from '../../helpers/package-entities.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';

export const CUSTOMER_COOKIE = { b2b_session: 'stub-customer-session' };
export const ADMIN_COOKIE = { b2b_admin_session: 'stub-admin-session' };

export interface SeededInvoiceOrder {
  orderId: string;
  salesChannelId: string;
  /** The seeded order items, in line order — the link an invoice line snapshots. */
  itemIds: [string, string];
}

/**
 * Seed a paid order owned by the test customer with two 23%-VAT lines
 * (net 900 + net 4505 = 5405 net, 6648.15 gross — matches the reference invoice).
 * `lineTaxRate` re-rates both product lines, so a genuinely zero-rated original
 * is expressible without a second seeder.
 */
export async function seedInvoiceableOrder(
  em: EntityManager,
  opts: {
    salesChannelId?: string;
    paymentStatus?: 'paid' | 'awaiting_payment';
    deliveryTotal?: number;
    discountTotal?: number;
    organizationId?: string;
    placedByCustomerAccountId?: string;
    lineTaxRate?: number;
    /**
     * Packaging unit name for the first line, e.g. `opak.`. Left unset the item
     * carries no packaging snapshot and issuance falls back to `szt.`.
     */
    packagingUnitName?: string;
  } = {},
): Promise<SeededInvoiceOrder> {
  // Feature 078, D-95: `{channel}` renders the `sales_channels` row, so an
  // order has to be seeded on a channel that exists. See
  // `systemDefaultSalesChannelId` for why this is not a fallback.
  const salesChannelId = opts.salesChannelId ?? (await systemDefaultSalesChannelId(em));
  const deliveryTotal = opts.deliveryTotal ?? 0;
  const discountTotal = opts.discountTotal ?? 0;
  const lineTaxRate = opts.lineTaxRate ?? 0.23;
  // Base products: net 5405, VAT 1243.15 at the default 23%. Order model adds
  // delivery and subtracts discount on the gross without extra VAT.
  const productNet = 5405;
  const productTax = Math.round((productNet * lineTaxRate + Number.EPSILON) * 100) / 100;
  const total = productNet + productTax + deliveryTotal - discountTotal;
  const order = em.create(Order, {
    organizationId: opts.organizationId ?? TEST_ORGANIZATION_ID,
    placedByCustomerAccountId: opts.placedByCustomerAccountId ?? TEST_CUSTOMER_ID,
    salesChannelId,
    status: 'paid',
    paymentStatus: opts.paymentStatus ?? 'paid',
    deliveryAddress: { recipientName: 'Example Buyer', street: 'ul. Testowa 1', city: 'Warszawa', postalCode: '00-002', country: 'PL' },
    billingAddress: {
      recipientName: 'Jan Kowalski',
      street: 'ul. Testowa 1',
      city: 'Warszawa',
      postalCode: '00-002',
      country: 'PL',
      companyName: 'Example Buyer Sp. z o.o.',
      taxId: '1231231230',
    },
    deliveryMethodId: randomUUID(),
    deliveryMethodSnapshot: { code: 'dm', name: 'Kurier', cost: 0 },
    paymentMethodId: randomUUID(),
    paymentMethodSnapshot: { code: 'pm', name: 'Przelew', kind: 'bank_transfer' },
    subtotal: productNet.toFixed(2),
    taxTotal: productTax.toFixed(2),
    deliveryTotal: deliveryTotal.toFixed(2),
    discountTotal: discountTotal.toFixed(2),
    total: total.toFixed(2),
    currency: 'PLN',
    placedAt: new Date(),
  });
  await em.persist(order).flush();

  const item1 = em.create(OrderItem, {
    orderId: order.id,
    productId: randomUUID(),
    productSnapshot: { sku: 'TM-1', name: 'Example Server', primaryAssetUrl: null },
    quantity: 1,
    unitPrice: '900.00',
    taxRate: lineTaxRate.toFixed(4),
    // Placement stores a line's gross here (issue #417); the invoice prices
    // the line from `unitPrice × quantity` and never reads it as a net.
    lineTotal: grossFromNetHalfUp('900.00', lineTaxRate, 'fraction'),
    ...(opts.packagingUnitName
      ? { packagingUnitSnapshot: { name: opts.packagingUnitName, baseQuantity: 1 } }
      : {}),
  });
  const item2 = em.create(OrderItem, {
    orderId: order.id,
    productId: randomUUID(),
    productSnapshot: { sku: 'TM-2', name: 'Example Labour Hours', primaryAssetUrl: null },
    // 53 × 85.00 = 4505.00 net — the reference invoice's 26.5 hours at 170.00,
    // in the whole quantities an order line holds.
    quantity: 53,
    unitPrice: '85.00',
    taxRate: lineTaxRate.toFixed(4),
    lineTotal: grossFromNetHalfUp('4505.00', lineTaxRate, 'fraction'),
  });
  await em.persist([item1, item2]).flush();

  return { orderId: order.id, salesChannelId, itemIds: [item1.id, item2.id] };
}

/** Configure the seller (own company) settings globally so issuance is allowed. */
export async function setSellerSettings(h: BackendServerHandle): Promise<void> {
  const audit = { actorAdminUserId: '00000000-0000-0000-0000-000000000000' };
  await h.settings.adminService.setValueForAllChannels('invoices.seller.tax_id', '1234567890', null, audit);
  await h.settings.adminService.setValueForAllChannels(
    'invoices.seller.company_data',
    {
      legalName: 'Example Seller Sp. z o.o.',
      addressLine1: 'ul. Przykładowa 2',
      postalCode: '00-001',
      city: 'Warszawa',
      country: 'PL',
      bankName: 'Example Bank S.A.',
      bankAccount: '00 1234 5678 0000 0000 0000 0000',
      swift: 'EXMPPLPW',
    },
    null,
    audit,
  );
}

/** Clear the seller settings so the missing-settings guard can be exercised. */
export async function clearSellerSettings(h: BackendServerHandle): Promise<void> {
  const audit = { actorAdminUserId: '00000000-0000-0000-0000-000000000000' };
  await h.settings.adminService.setValueForAllChannels('invoices.seller.tax_id', '', null, audit);
  await h.settings.adminService.setValueForAllChannels('invoices.seller.company_data', {}, null, audit);
}

/**
 * Issue #2819 — since 0.117.0 a settlement cannot opt out of its correction
 * after a VAT invoice the platform issued, so the shape an earlier release
 * left — a case settled after that invoice with no correction — is no longer
 * written through the API. A test of how such a case is treated now writes it
 * here: `settle` runs while the order's VAT invoices read as imported from an
 * ERP, the one case the opt-out stays for, and they are the platform's again
 * after it, whatever `settle` did.
 */
export async function settledPastTheMandatoryCorrection<T>(
  h: BackendServerHandle,
  orderId: string,
  settle: () => Promise<T>,
): Promise<T> {
  type Kept = { id: string; organizationId: string | null; externalDocumentRef: ExternalDocumentRef | null };
  const kept = await withSystemScope('test: an opt-out recorded before 0.117.0', async () => {
    const em = h.em().fork();
    const invoices = await em.find(Invoice, { orderId, kind: 'invoice', origin: 'platform' });
    const was: Kept[] = invoices.map((i) => ({ id: i.id, organizationId: i.organizationId ?? null, externalDocumentRef: i.externalDocumentRef ?? null }));
    for (const invoice of invoices) {
      // What an imported row carries (`invoices_origin_erp_import_org_chk`, `invoices_erp_import_identity_chk`).
      invoice.origin = 'erp_import';
      invoice.organizationId = TEST_ORGANIZATION_ID;
      invoice.externalDocumentRef = { system: 'test-legacy', externalId: invoice.id, documentKind: 'invoice' };
    }
    await em.flush();
    return was;
  });
  try {
    return await settle();
  } finally {
    await withSystemScope('test: the invoices are the platform\'s again', async () => {
      const em = h.em().fork();
      for (const was of kept) {
        const invoice = await em.findOneOrFail(Invoice, { id: was.id });
        invoice.origin = 'platform';
        invoice.organizationId = was.organizationId;
        invoice.externalDocumentRef = was.externalDocumentRef;
      }
      await em.flush();
    });
  }
}
