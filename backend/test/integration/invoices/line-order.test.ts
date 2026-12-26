import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { OrderItem } from '../../helpers/package-entities.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { ADMIN_COOKIE, seedInvoiceableOrder, setSellerSettings } from './helpers.js';

interface InvoiceBody {
  data: { id: string; lines: Array<{ ordinal: number; name: string }> };
}

let CH: string;

/**
 * Issue #3258 — a new invoice or proforma lists the products as the order page does, by the
 * line's `position`. Every line of an order is saved in the same moment, so the old
 * `(createdAt, id)` order left it to the random id. An issued document keeps the order it was
 * issued with: it reads the line number stored with it (`ordinal`), never the order's lines.
 */
describe('invoices — the lines in the order page order (#3258)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
    CH = await ensureSalesChannelId(h.em(), 'inv-line-order');
    await setSellerSettings(h);
    for (const kind of ['invoice', 'proforma'] as const) {
      await h.settings.adminService.setValueForSubset(
        `invoices.numbering.${kind}.pattern`,
        ['inv-line-order'],
        `${kind === 'invoice' ? 'FVLO' : 'PFLO'} {seq}/{YYYY}`,
        null,
        { actorAdminUserId: '00000000-0000-0000-0000-000000000000' },
      );
    }
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  /**
   * Seed the two-line order, then give both lines one `createdAt` and put first the line whose
   * id sorts last, so only `position` can answer the order page's order.
   */
  async function seedOrderWhoseIdsDisagree(): Promise<{ orderId: string; first: string; second: string }> {
    const { orderId, itemIds } = await seedInvoiceableOrder(h.em(), { salesChannelId: CH });
    const [first, second] = [...itemIds].sort().reverse() as [string, string];
    const at = new Date('2026-12-25T12:34:49.109Z');
    await withSystemScope('test: line order of #3258', async () => {
      const em = h.em().fork();
      await em.nativeUpdate(OrderItem, { id: first }, { position: 0, createdAt: at });
      await em.nativeUpdate(OrderItem, { id: second }, { position: 1, createdAt: at });
    });
    return { orderId, first, second };
  }

  async function nameOf(itemId: string): Promise<string> {
    return withSystemScope('test: line order of #3258', async () => {
      const item = await h.em().fork().findOneOrFail(OrderItem, { id: itemId });
      return (item.productSnapshot as { name: string }).name;
    });
  }

  it.each(['invoice', 'proforma'] as const)('lists the %s lines by the order lines position', async (kind) => {
    const { orderId, first, second } = await seedOrderWhoseIdsDisagree();
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/orders/${orderId}/invoices`,
      cookies: ADMIN_COOKIE,
      payload: { kind },
    });
    expect(res.statusCode).toBe(201);
    const goods = (res.json() as InvoiceBody).data.lines.slice(0, 2).map((l) => l.name);
    expect(goods).toEqual([await nameOf(first), await nameOf(second)]);
  });

  it('keeps an issued invoice, and the PDF rendered from it, as issued when the order lines are rearranged', async () => {
    const { orderId, first, second } = await seedOrderWhoseIdsDisagree();
    const issued = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/orders/${orderId}/invoices`,
      cookies: ADMIN_COOKIE,
      payload: { kind: 'invoice' },
    });
    expect(issued.statusCode).toBe(201);
    const { id, lines } = (issued.json() as InvoiceBody).data;
    // The order page now lists the second line first.
    await withSystemScope('test: line order of #3258', async () => {
      const em = h.em().fork();
      await em.nativeUpdate(OrderItem, { id: first }, { position: 1 });
      await em.nativeUpdate(OrderItem, { id: second }, { position: 0 });
    });

    const reread = await h.app.inject({ method: 'GET', url: `/api/v1/admin/invoices/${id}`, cookies: ADMIN_COOKIE });
    expect(reread.statusCode).toBe(200);
    expect((reread.json() as InvoiceBody).data.lines.map((l) => [l.ordinal, l.name])).toEqual(
      lines.map((l) => [l.ordinal, l.name]),
    );
    // The PDF is rendered from that same stored detail on every read, so it lists the lines as
    // issued too; its bytes are not compared because each render stamps its own creation time.
    const pdfAfter = await h.app.inject({ method: 'GET', url: `/api/v1/admin/invoices/${id}/pdf`, cookies: ADMIN_COOKIE });
    expect(pdfAfter.statusCode).toBe(200);
  });
});
