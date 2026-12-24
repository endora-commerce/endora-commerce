import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  adminDebitNoteListResponseSchema,
  debitNoteSchema,
  type DebitNotePort,
} from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { seedCrmOrganization, seedCrmSalesRep } from '../../helpers/seed-crm.js';
import { ADMIN_COOKIE, seedInvoiceableOrder, setSellerSettings } from '../../integration/invoices/helpers.js';

/**
 * Issue #2787 (PR 3) — the debit notes `invoices` issues for damages withheld
 * on returns, read by an administrator: a list newest first, by order or by
 * return case; the note as issued; its PDF. All three under `invoices:read`,
 * and only for an order within the administrator's reach. A note is not an
 * invoice: the invoice list never answers one.
 */
describe('GET /api/v1/admin/debit-notes (#2787, PR 3)', () => {
  let h: BackendServerHandle;
  let orderId: string;
  let itemIds: string[];
  let noteId: string;
  const returnCaseId = randomUUID();
  let rep: { cookies: { b2b_session: string }; undo: () => void };
  let governor: { cookies: { b2b_session: string }; undo: () => void };

  beforeAll(async () => {
    h = await setupBackendServer();
    await setSellerSettings(h);
    // A sales representative confined to another Organization, while a second governs the
    // order's own: a representative reaches every Organization nobody else governs, so the
    // note's order is out of reach only once someone else governs it.
    const orderOrganizationId = await seedCrmOrganization(h.em(), `dn-${randomUUID().slice(0, 6)}`);
    ({ orderId, itemIds } = await seedInvoiceableOrder(h.em(), { organizationId: orderOrganizationId }));
    governor = await seedCrmSalesRep(h.em(), [orderOrganizationId], ['invoices:read']);
    rep = await seedCrmSalesRep(h.em(), [await seedCrmOrganization(h.em(), `dn-${randomUUID().slice(0, 6)}`)], ['invoices:read']);
    const port = h.container.resolve<DebitNotePort>('debitNotePort');
    noteId = (
      await port.issueForReturn({
        returnCaseId,
        orderId,
        currency: 'PLN',
        rmaNumber: 'RMA-2787',
        settledOn: '2026-12-21',
        lines: [{ orderItemId: itemIds[0]!, productName: 'Example Server', amount: '20.00', reason: 'Scratched housing' }],
      })
    ).id;
  });

  afterAll(async () => {
    rep?.undo();
    governor?.undo();
    await teardownBackendServer(h);
  });

  const get = (url: string, cookies: Record<string, string> | null = ADMIN_COOKIE) =>
    h.app.inject({ method: 'GET', url, ...(cookies ? { cookies } : {}) });

  it('401 without a session, 403 without invoices:read', async () => {
    for (const url of ['/api/v1/admin/debit-notes', `/api/v1/admin/debit-notes/${noteId}`, `/api/v1/admin/debit-notes/${noteId}/pdf`]) {
      expect([401, 403]).toContain((await get(url, null)).statusCode);
      expect((await get(url, { b2b_admin_session: 'stub-restricted-admin-session' })).statusCode).toBe(403);
    }
  });

  it('lists the note by order and by return case, in the published shape', async () => {
    for (const filter of [`filter[orderId]=${orderId}`, `filter[returnCaseId]=${returnCaseId}`]) {
      const res = await get(`/api/v1/admin/debit-notes?${filter}`);
      expect(res.statusCode, res.body).toBe(200);
      const body = adminDebitNoteListResponseSchema.parse(res.json());
      expect(body.data).toEqual([
        expect.objectContaining({ id: noteId, orderId, returnCaseId, returnReference: 'RMA-2787', currency: 'PLN', total: 20 }),
      ]);
      expect(body.data[0]!.orderBusinessId).toMatch(/^ORD-/);
    }
    const other = await get(`/api/v1/admin/debit-notes?filter[orderId]=${randomUUID()}`);
    expect(adminDebitNoteListResponseSchema.parse(other.json()).data).toEqual([]);
  });

  it('answers the note as issued', async () => {
    const res = await get(`/api/v1/admin/debit-notes/${noteId}`);
    expect(res.statusCode, res.body).toBe(200);
    const note = debitNoteSchema.parse((res.json() as { data: unknown }).data);
    expect(note).toMatchObject({ id: noteId, orderId, returnCaseId, total: 20, invoiceId: null, correctionId: null });
    expect(note.seller.taxId).toBe('1234567890');
    expect(note.lines).toEqual([expect.objectContaining({ ordinal: 1, orderItemId: itemIds[0], amount: 20 })]);
  });

  it('streams the PDF', async () => {
    const res = await get(`/api/v1/admin/debit-notes/${noteId}/pdf`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('application/pdf');
    expect(res.rawPayload.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  });

  it('answers 404 for a note out of reach, and lists none', async () => {
    expect((await get(`/api/v1/admin/debit-notes/${noteId}`, rep.cookies)).statusCode).toBe(404);
    expect((await get(`/api/v1/admin/debit-notes/${noteId}/pdf`, rep.cookies)).statusCode).toBe(404);
    const list = await get(`/api/v1/admin/debit-notes?filter[orderId]=${orderId}`, rep.cookies);
    expect(list.statusCode, list.body).toBe(200);
    expect(adminDebitNoteListResponseSchema.parse(list.json()).data).toEqual([]);
    // The representative who governs the order's Organization reads it.
    expect((await get(`/api/v1/admin/debit-notes/${noteId}`, governor.cookies)).statusCode).toBe(200);
  });

  it('answers 404 for an unknown or malformed id', async () => {
    expect((await get(`/api/v1/admin/debit-notes/${randomUUID()}`)).statusCode).toBe(404);
    expect((await get('/api/v1/admin/debit-notes/not-a-uuid')).statusCode).toBe(404);
  });

  it('is never listed among the invoices', async () => {
    const res = await get(`/api/v1/admin/invoices?filter[orderId]=${orderId}`);
    expect(res.statusCode).toBe(200);
    expect((res.json() as { data: Array<{ id: string }> }).data.map((i) => i.id)).not.toContain(noteId);
  });
});
