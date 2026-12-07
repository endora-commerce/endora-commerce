import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERP_SALE_DOCUMENT_WRITE_PORT,
  ERROR_CODES,
  type ErpSaleDocumentWritePort,
} from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { CUSTOMER_COOKIES, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { systemDefaultSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import {
  assignOrganizationRole,
  predefinedRoleIdOf,
  seedCustomOrganizationRole,
} from '../../helpers/seed-organization-roles.js';
import { removeCrmAssets, seedCrmAsset } from '../../helpers/seed-crm.js';
import { InvoiceExternalAttachment, Order } from '../../helpers/package-entities.js';

/**
 * The Organization's ERP-imported sale documents follow the rule an order's
 * invoices follow (`specs/170-organization-roles/` FR-049): a buyer whose role
 * holds `orders.view_organization` (the *Administrator* implicitly) reads every
 * document of the Organization; any other member reads only the documents of
 * orders they placed. A document outside the member's reach is answered as an
 * order invoice outside it is — `404 NOT_FOUND` — on the list (by its absence)
 * and on the attachment download.
 *
 * Accounts are this file's own, in `TEST_ORGANIZATION_ID`: `plain` (Member),
 * `viewer` (a custom role holding only `orders.view_organization`), and the stub
 * customer (Administrator), who placed the colleague order.
 */

async function seedOrder(em: EntityManager, placedByCustomerAccountId: string, salesChannelId: string): Promise<string> {
  const order = em.create(Order, {
    organizationId: TEST_ORGANIZATION_ID,
    placedByCustomerAccountId,
    salesChannelId,
    status: 'processing',
    paymentStatus: 'deferred',
    deliveryAddress: { recipientName: 'C', street: 'S', city: 'C', postalCode: '00-000', country: 'PL' },
    billingAddress: { recipientName: 'C', street: 'S', city: 'C', postalCode: '00-000', country: 'PL' },
    deliveryMethodId: randomUUID(),
    deliveryMethodSnapshot: { code: 'dm', name: 'DM', cost: 0 },
    paymentMethodId: randomUUID(),
    paymentMethodSnapshot: { code: 'bank_transfer', name: 'BT', kind: 'bank_transfer' },
    subtotal: '100.00',
    taxTotal: '0.00',
    deliveryTotal: '0.00',
    total: '100.00',
    currency: 'PLN',
    placedAt: new Date(),
  });
  await em.persist(order).flush();
  return order.id;
}

interface Listed {
  data: Array<{ id: string; orderId: string | null; attachments: Array<{ id: string; downloadHref: string }> }>;
}

describe('invoices — ERP sale documents follow the order-invoice organization permission [contract]', () => {
  let h: BackendServerHandle;
  const cookies: string[] = [];
  const assetIds: string[] = [];
  const administrator = { b2b_session: 'stub-customer-session' };
  let plain: Record<string, string>;
  let viewer: Record<string, string>;
  const orders = { plain: '', colleague: '' };
  /** document id → its one attachment's download path */
  const docs = { organizationWide: '', plainOrder: '', colleagueOrder: '' };
  const downloads: Record<keyof typeof docs, string> = { organizationWide: '', plainOrder: '', colleagueOrder: '' };

  async function member(roleId: string, label: string): Promise<{ id: string; cookies: Record<string, string> }> {
    const id = randomUUID();
    await h.em().getConnection().execute(
      `insert into "customer_accounts"
         ("id","organization_id","email","password_hash","first_name","last_name","created_at","updated_at")
       values (?, ?, ?, 'x', 'Sale', ?, now(), now())`,
      [id, TEST_ORGANIZATION_ID, `${label}-${id.slice(0, 8)}@sale-doc-scope.example`, label],
    );
    await assignOrganizationRole(h.em(), id, roleId);
    const cookie = `stub-sale-doc-${label}-${id.slice(0, 8)}`;
    CUSTOMER_COOKIES[cookie] = { customerAccountId: id, organizationId: TEST_ORGANIZATION_ID };
    cookies.push(cookie);
    return { id, cookies: { b2b_session: cookie } };
  }

  async function importDocument(key: keyof typeof docs, orderId: string | null): Promise<void> {
    const port = h.container.resolve<ErpSaleDocumentWritePort>(ERP_SALE_DOCUMENT_WRITE_PORT);
    const { invoiceId } = await port.upsertImportedDocument({
      organizationId: TEST_ORGANIZATION_ID,
      orderId,
      externalDocumentRef: {
        system: 'erp_member_scope',
        externalId: `member-scope-${key}-${randomUUID()}`,
        documentKind: 'invoice',
      },
      kind: 'invoice',
      number: `FV/SCOPE/${key}`,
      currency: 'PLN',
      issuedAt: '2026-11-02T10:00:00.000Z',
      grossTotal: '100.00',
      attachments: [{ externalAttachmentId: `att-${key}`, fileName: `${key}.pdf`, contentType: 'application/pdf' }],
    });
    // The bytes are already stored, so a permitted download answers with the
    // asset's address and a refused one cannot be mistaken for "not fetched yet".
    const asset = await seedCrmAsset(h.em());
    assetIds.push(asset.id);
    const attachment = await h.em().findOneOrFail(InvoiceExternalAttachment, { invoiceId });
    await h
      .em()
      .getConnection()
      .execute(`update "invoice_external_attachments" set "asset_id" = ? where "id" = ?`, [asset.id, attachment.id]);
    docs[key] = invoiceId;
    downloads[key] = `/api/v1/account/organization/invoices/${invoiceId}/attachments/${attachment.id}`;
  }

  async function listed(as: Record<string, string>): Promise<string[]> {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/account/organization/invoices', cookies: as });
    expect(res.statusCode, res.body).toBe(200);
    const ours = new Set(Object.values(docs));
    return (res.json() as Listed).data
      .map((row) => row.id)
      .filter((id) => ours.has(id))
      .sort();
  }

  function errorCodeOf(body: string): string | undefined {
    return (JSON.parse(body) as { error?: { code?: string } }).error?.code;
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    const plainMember = await member(await predefinedRoleIdOf(em, TEST_ORGANIZATION_ID, 'member'), 'plain');
    const viewerMember = await member(
      await seedCustomOrganizationRole(em, {
        organizationId: TEST_ORGANIZATION_ID,
        permissions: ['orders.view_organization'],
      }),
      'viewer',
    );
    plain = plainMember.cookies;
    viewer = viewerMember.cookies;

    const channel = await systemDefaultSalesChannelId(em);
    orders.plain = await seedOrder(em, plainMember.id, channel);
    orders.colleague = await seedOrder(em, TEST_CUSTOMER_ID, channel);

    await importDocument('organizationWide', null);
    await importDocument('plainOrder', orders.plain);
    await importDocument('colleagueOrder', orders.colleague);
  });

  afterAll(async () => {
    for (const cookie of cookies) delete CUSTOMER_COOKIES[cookie];
    await removeCrmAssets(h.em(), assetIds);
    await teardownBackendServer(h);
  });

  it('a member without the permission lists only the documents of orders they placed', async () => {
    expect(await listed(plain)).toEqual([docs.plainOrder]);
  });

  it('a holder of the permission, and the Administrator, list every document of the Organization', async () => {
    const all = [docs.organizationWide, docs.plainOrder, docs.colleagueOrder].sort();
    expect(await listed(viewer)).toEqual(all);
    expect(await listed(administrator)).toEqual(all);
  });

  it('a member without the permission is refused a colleague-order document as the colleague order invoices are', async () => {
    const orderInvoices = await h.app.inject({
      method: 'GET',
      url: `/api/v1/orders/${orders.colleague}/invoices`,
      cookies: plain,
    });
    expect(orderInvoices.statusCode).toBe(404);
    expect(errorCodeOf(orderInvoices.body)).toBe(ERROR_CODES.NOT_FOUND);

    for (const path of [downloads.colleagueOrder, downloads.organizationWide]) {
      const res = await h.app.inject({ method: 'GET', url: path, cookies: plain });
      expect(res.statusCode, path).toBe(orderInvoices.statusCode);
      expect(errorCodeOf(res.body), path).toBe(errorCodeOf(orderInvoices.body));
    }
  });

  it('a member without the permission still downloads the document of an order they placed', async () => {
    const res = await h.app.inject({ method: 'GET', url: downloads.plainOrder, cookies: plain });
    expect(res.statusCode, res.body).toBe(302);
  });

  it('a holder of the permission downloads every document of the Organization', async () => {
    for (const path of Object.values(downloads)) {
      const res = await h.app.inject({ method: 'GET', url: path, cookies: viewer });
      expect(res.statusCode, `${path} ${res.body}`).toBe(302);
    }
  });
});
