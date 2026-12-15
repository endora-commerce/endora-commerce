import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { QuoteRequestReadPort } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID } from '../../helpers/seed-catalog.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { topUpStock } from '../../helpers/seed-commerce.js';
import { basketLines } from '../../helpers/quote-consolidation.js';

/**
 * `specs/208-quote-line-editing/` T012 (US5; FR-020 – FR-025; contract
 * `quote-line-api.md` §1.2, §1.3; research R-2, R-3) — separators written by
 * the operator's `create_on_behalf` and `modify`.
 *
 * A separator lives in its own table, so nothing that reads the quote's lines
 * can count one: the FR-025 canary holds two quotes alike but for separators
 * and descriptions, and requires every line reader, amount, count, basket
 * seed and announced event shape to read the same for both.
 */
const CUSTOMER = { b2b_session: 'stub-customer-session' };
const ADMIN = { b2b_session: 'stub-admin-session' };
const P = SEED_PRODUCT_101_ID;
const Q = SEED_PRODUCT_102_ID;

type Separator = { id: string; title: string; groupId: string | null; lineIndex: number; ordinal: number };
type Reply = {
  id: string;
  version: number;
  currentRevisionNumber: number;
  itemGroups: Array<{ id: string; name: string }>;
  items: Array<{ id: string; productId: string; groupId: string | null; lineDescription?: string | null }>;
  separators?: Separator[];
};

describe('208 — separators through the operator’s writes [integration]', () => {
  let h: BackendServerHandle;

  const sql = <T extends object>(query: string, params: unknown[] = []) =>
    h.em().getConnection().execute<T[]>(query, params);
  const storedSeparators = (id: string) =>
    sql<{ id: string; title: string; group_id: string | null; line_index: number; ordinal: number }>(
      `select "id", "title", "group_id", "line_index", "ordinal" from "quote_request_separators"
        where "quote_request_id" = ? order by "group_id" nulls last, "line_index", "ordinal"`,
      [id],
    );

  const onBehalf = (payload: Record<string, unknown>) =>
    h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/quote-requests',
      cookies: ADMIN,
      payload: { organizationId: TEST_ORGANIZATION_ID, customerAccountId: TEST_CUSTOMER_ID, ...payload },
    });
  const onBehalfOk = async (payload: Record<string, unknown>) => {
    const res = await onBehalf(payload);
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: Reply }).data;
  };
  const modify = (id: string, version: number, payload: Record<string, unknown>) =>
    h.app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/quote-requests/${id}`,
      cookies: ADMIN,
      headers: { 'if-match': `"${version}"` },
      payload,
    });
  const modifyOk = async (id: string, version: number, payload: Record<string, unknown>) => {
    const res = await modify(id, version, payload);
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: Reply }).data;
  };
  const share = async (id: string) => {
    const res = await h.app.inject({ method: 'POST', url: `/api/v1/admin/quote-requests/${id}/share`, cookies: ADMIN });
    expect(res.statusCode, res.body).toBe(200);
  };
  const accept = async (id: string) => {
    const detail = await h.app.inject({ method: 'GET', url: `/api/v1/quote-requests/${id}`, cookies: CUSTOMER });
    expect(detail.statusCode, detail.body).toBe(200);
    const { currentRevisionNumber } = (detail.json() as { data: Reply }).data;
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/quote-requests/${id}/accept-revision`,
      cookies: CUSTOMER,
      payload: { expectedRevisionNumber: currentRevisionNumber },
    });
    expect(res.statusCode, res.body).toBe(200);
  };
  const lines = (pPrice = 10) => [
    { productId: P, quantity: 2, agreedUnitPrice: pPrice, groupKey: 'g' },
    { productId: Q, quantity: 1, agreedUnitPrice: 5, groupKey: 'g' },
    { productId: P, quantity: 4, agreedUnitPrice: pPrice, groupKey: null },
  ];
  beforeAll(async () => {
    h = await setupBackendServer();
    await topUpStock(h.em(), [P, Q]);
  }, 120_000);

  afterAll(async () => {
    if (h) await teardownBackendServer(h);
  });

  it('create_on_behalf stores separators against the body’s groups, and the reply lists them in display order', async () => {
    const created = await onBehalfOk({
      groups: [{ key: 'g', name: 'Hall' }],
      items: lines(),
      separators: [
        { title: 'After all', groupKey: null, lineIndex: 1 },
        { title: 'Top', groupKey: 'g', lineIndex: 0 },
        { title: 'Top 2', groupKey: 'g', lineIndex: 0 },
        { title: '  Middle  ', groupKey: 'g', lineIndex: 1 },
      ],
    });
    const hall = created.itemGroups[0]!.id;
    expect(created.separators?.map((s) => [s.title, s.groupId, s.lineIndex, s.ordinal])).toEqual([
      ['Top', hall, 0, 0],
      ['Top 2', hall, 0, 1],
      ['Middle', hall, 1, 0],
      ['After all', null, 1, 0],
    ]);
    expect(await storedSeparators(created.id)).toHaveLength(4);
  });

  it('the customer reply carries only the separators of sections holding a line, and the descriptions (FR-023)', async () => {
    const created = await onBehalfOk({
      groups: [
        { key: 'g', name: 'Hall' },
        { key: 'e', name: 'Empty hall' },
      ],
      items: [{ ...lines()[0]!, lineDescription: 'Oak, matt' }, ...lines().slice(1)],
      separators: [
        { title: 'S208-HIDDEN', groupKey: 'e', lineIndex: 0 },
        { title: 'Visible grouped', groupKey: 'g', lineIndex: 1 },
        { title: 'Visible ungrouped', groupKey: null, lineIndex: 0 },
      ],
    });
    await share(created.id);

    const customer = await h.app.inject({ method: 'GET', url: `/api/v1/quote-requests/${created.id}`, cookies: CUSTOMER });
    expect(customer.statusCode, customer.body).toBe(200);
    expect(customer.body).not.toContain('S208-HIDDEN');
    const reply = (customer.json() as { data: Reply }).data;
    expect(reply.separators?.map((s) => s.title)).toEqual(['Visible grouped', 'Visible ungrouped']);
    expect(reply.items.map((item) => item.lineDescription ?? null)).toEqual(['Oak, matt', null, null]);

    const admin = await h.app.inject({ method: 'GET', url: `/api/v1/admin/quote-requests/${created.id}`, cookies: ADMIN });
    expect(admin.statusCode, admin.body).toBe(200);
    expect(admin.body).toContain('S208-HIDDEN');
  });

  it('modify inserts, renames, moves within and between groups, and removes; an absent key keeps them', async () => {
    const created = await onBehalfOk({ groups: [{ key: 'g', name: 'Hall' }], items: lines() });
    const hall = created.itemGroups[0]!.id;
    const body = (reply: Reply) =>
      reply.items.map((item, index) => ({
        id: item.id,
        productId: item.productId,
        quantity: [2, 1, 4][index],
        agreedUnitPrice: [10, 5, 10][index],
        groupKey: item.groupId === null ? null : 'g',
      }));
    const groups = [{ key: 'g', id: hall, name: 'Hall' }];

    const inserted = await modifyOk(created.id, created.version, {
      groups,
      items: body(created),
      separators: [
        { title: 'A', groupKey: 'g', lineIndex: 0 },
        { title: 'B', groupKey: null, lineIndex: 0 },
      ],
    });
    const [a, b] = inserted.separators!;
    expect([a!.title, a!.groupId, b!.title, b!.groupId]).toEqual(['A', hall, 'B', null]);

    const moved = await modifyOk(created.id, inserted.version, {
      groups,
      items: body(inserted),
      separators: [
        { id: a!.id, title: 'A renamed', groupKey: 'g', lineIndex: 2 },
        { id: b!.id, title: 'B', groupKey: 'g', lineIndex: 1 },
      ],
    });
    expect(moved.separators!.map((s) => [s.id, s.title, s.groupId, s.lineIndex])).toEqual([
      [b!.id, 'B', hall, 1],
      [a!.id, 'A renamed', hall, 2],
    ]);

    const kept = await modifyOk(created.id, moved.version, { headerNote: 'only the note' });
    expect(kept.separators).toEqual(moved.separators);
    const keptOnLines = await modifyOk(created.id, kept.version, { groups, items: body(kept) });
    expect(keptOnLines.separators!.map((s) => [s.id, s.lineIndex])).toEqual([
      [b!.id, 1],
      [a!.id, 2],
    ]);

    const removed = await modifyOk(created.id, keptOnLines.version, {
      groups,
      items: body(keptOnLines),
      separators: [{ id: a!.id, title: 'A renamed', groupKey: null, lineIndex: 1 }],
    });
    expect(removed.separators!.map((s) => [s.id, s.groupId, s.lineIndex])).toEqual([[a!.id, null, 1]]);
    expect((await storedSeparators(created.id)).map((row) => row.id)).toEqual([a!.id]);
  });

  it('a group deleted by a body without separators sends its separators to the ungrouped end (F2)', async () => {
    const created = await onBehalfOk({
      groups: [{ key: 'g', name: 'Hall' }],
      items: lines(),
      separators: [
        { title: 'In hall', groupKey: 'g', lineIndex: 1 },
        { title: 'Ungrouped', groupKey: null, lineIndex: 0 },
      ],
    });
    const after = await modifyOk(created.id, created.version, {
      groups: [],
      items: created.items.map((item, index) => ({
        id: item.id,
        productId: item.productId,
        quantity: [2, 1, 4][index],
        agreedUnitPrice: [10, 5, 10][index],
        groupKey: null,
      })),
    });
    expect(after.separators!.map((s) => [s.title, s.groupId, s.lineIndex])).toEqual([
      ['Ungrouped', null, 2],
      ['In hall', null, 3],
    ]);
  });

  describe('refusals store nothing', () => {
    const expect400At = async (res: { statusCode: number; body: string; json(): unknown }, path: string) => {
      expect(res.statusCode, res.body).toBe(400);
      const { error } = res.json() as { error: { details?: Array<{ path: string }> } };
      expect((error.details ?? []).map((detail) => detail.path)).toContain(path);
    };

    it('a lineIndex past its section, an unknown groupKey, more than 100, and separators with no lines', async () => {
      await expect400At(
        await onBehalf({ items: [{ productId: P, quantity: 1, agreedUnitPrice: 1 }], separators: [{ title: 'x', groupKey: null, lineIndex: 2 }] }),
        'separators.0.lineIndex',
      );
      await expect400At(
        await onBehalf({ items: [{ productId: P, quantity: 1, agreedUnitPrice: 1 }], separators: [{ title: 'x', groupKey: 'nope', lineIndex: 0 }] }),
        'separators.0.groupKey',
      );
      const many = Array.from({ length: 101 }, () => ({ title: 'x', groupKey: null, lineIndex: 0 }));
      expect((await onBehalf({ items: [{ productId: P, quantity: 1, agreedUnitPrice: 1 }], separators: many })).statusCode).toBe(400);
      expect((await onBehalf({ items: [], separators: [{ title: 'x', groupKey: null, lineIndex: 0 }] })).statusCode).toBe(400);
      await expect400At(
        await onBehalf({ items: [{ productId: P, quantity: 1, agreedUnitPrice: 1 }], separators: [{ title: '   ', groupKey: null, lineIndex: 0 }] }),
        'separators.0.title',
      );
    });

    it('a separator id of another quote → 400 at separators.<i>.id, nothing stored (S4)', async () => {
      const other = await onBehalfOk({ items: [{ productId: P, quantity: 1, agreedUnitPrice: 1 }], separators: [{ title: 'Theirs', groupKey: null, lineIndex: 0 }] });
      const foreignId = other.separators![0]!.id;
      const mine = await onBehalfOk({ items: [{ productId: P, quantity: 1, agreedUnitPrice: 1 }] });
      const res = await modify(mine.id, mine.version, {
        items: [{ id: mine.items[0]!.id, productId: P, quantity: 1, agreedUnitPrice: 1 }],
        separators: [{ id: foreignId, title: 'Stolen', groupKey: null, lineIndex: 0 }],
      });
      await expect400At(res, 'separators.0.id');
      expect(await storedSeparators(mine.id)).toEqual([]);
      expect((await storedSeparators(other.id)).map((row) => row.title)).toEqual(['Theirs']);
      const [row] = await sql<{ version: number }>(`select "version" from "quote_requests" where "id" = ?`, [mine.id]);
      expect(row!.version).toBe(mine.version);
    });
  });

  it('a revision with no separators records [] rather than null (F12)', async () => {
    const created = await onBehalfOk({ items: [{ productId: P, quantity: 1, agreedUnitPrice: 1 }] });
    const rows = await sql<{ separators_snapshot: unknown }>(
      `select "separators_snapshot" from "quote_request_revisions" where "quote_request_id" = ?`,
      [created.id],
    );
    expect(rows.map((row) => row.separators_snapshot)).toEqual([[]]);
  });

  it('the audit entries count separators and described lines, never a title or a description', async () => {
    const created = await onBehalfOk({
      items: [{ productId: P, quantity: 1, agreedUnitPrice: 1, lineDescription: 'S208-AUDIT-DESC' }],
      separators: [{ title: 'S208-AUDIT-TITLE', groupKey: null, lineIndex: 0 }],
    });
    await modifyOk(created.id, created.version, {
      items: [{ id: created.items[0]!.id, productId: P, quantity: 2, agreedUnitPrice: 1 }],
    });
    const audits = await sql<{ action: string; state_before: unknown; state_after: Record<string, unknown> }>(
      `select "action", "state_before", "state_after" from "audit_log_entries" where "object_id" = ? order by "acted_at", "id"`,
      [created.id],
    );
    expect(JSON.stringify(audits)).not.toContain('S208-AUDIT');
    const create = audits.find((row) => row.action === 'quote_request.create_on_behalf')!;
    expect(create.state_after).toMatchObject({ separatorCount: 1, lineDescriptionCount: 1 });
    const edit = audits.find((row) => row.action === 'quote_request.modify')!;
    expect(edit.state_before).toMatchObject({ separatorCount: 1, lineDescriptionCount: 1 });
    expect(edit.state_after).toMatchObject({ separatorCount: 1, lineDescriptionCount: 1 });
  });

  it('FR-025 canary — a quote with separators and descriptions reads like its twin without, everywhere lines are read', async () => {
    const emit = vi.spyOn(h.eventBus, 'emit');
    const port = h.container.resolve<QuoteRequestReadPort>('quoteRequestReadPort');
    const shapes: Record<string, string[][]> = { plain: [], marked: [] };

    async function walk(kind: 'plain' | 'marked') {
      emit.mockClear();
      const created = await onBehalfOk({
        groups: [{ key: 'g', name: 'Hall' }],
        items: lines().map((line) => (kind === 'marked' ? { ...line, lineDescription: 'S208-CANARY' } : line)),
        ...(kind === 'marked'
          ? {
              separators: [
                { title: 'S208-CANARY', groupKey: 'g', lineIndex: 0 },
                { title: 'S208-CANARY', groupKey: null, lineIndex: 1 },
              ],
            }
          : {}),
      });
      const edited = await modifyOk(created.id, created.version, {
        groups: [{ key: 'g', id: created.itemGroups[0]!.id, name: 'Hall' }],
        items: created.items.map((item, index) => ({
          id: item.id,
          productId: item.productId,
          quantity: [2, 1, 4][index],
          agreedUnitPrice: [10, 5, 10][index],
          groupKey: item.groupId === null ? null : 'g',
        })),
      });
      void edited;
      await share(created.id);
      // Event payloads are dispatched after commit; their key sets, by name.
      shapes[kind] = emit.mock.calls
        .filter(([name]) => String(name).startsWith('rfq.'))
        .map(([name, payload]) => [String(name), ...Object.keys(payload as object).sort()]);

      const items = (await port.listItems(created.id)).map(({ id: _id, quoteRequestId: _quoteRequestId, group, ...rest }) => ({
        ...rest,
        group: group ? group.name : null,
      }));
      const amount = await port.amountOf(created.id);
      const customerList = await h.app.inject({ method: 'GET', url: '/api/v1/quote-requests', cookies: CUSTOMER });
      const adminList = await h.app.inject({ method: 'GET', url: '/api/v1/admin/quote-requests', cookies: ADMIN });
      type Row = { id: string; lineCount: number; totalAtAgreedPrice: number | null; amount?: unknown };
      const mine = (customerList.json() as { data: Row[] }).data.find((row) => row.id === created.id)!;
      const theirs = (adminList.json() as { data: Row[] }).data.find((row) => row.id === created.id)!;
      expect(mine, 'on the customer list').toBeDefined();
      expect(theirs, 'on the admin list').toBeDefined();

      await accept(created.id);
      const converted = await h.app.inject({
        method: 'POST',
        url: `/api/v1/quote-requests/${created.id}/convert-to-order`,
        cookies: CUSTOMER,
        payload: {},
      });
      expect(converted.statusCode, converted.body).toBe(200);
      const basket = (await basketLines(h, (converted.json() as { data: { cartId: string } }).data.cartId)).map((line) => [
        line.productId,
        line.quantity,
        line.unitPrice,
      ]);
      return {
        items,
        amount,
        customerList: [mine.lineCount, mine.totalAtAgreedPrice],
        adminList: [theirs.lineCount, theirs.totalAtAgreedPrice, theirs.amount],
        basket,
      };
    }

    try {
      const plain = await walk('plain');
      const marked = await walk('marked');
      expect(marked).toEqual(plain);
      expect(plain.basket).toEqual([
        [P, 2, '10.0000'],
        [Q, 1, '5.0000'],
        [P, 4, '10.0000'],
      ]);
      expect(plain.customerList[0]).toBe(3);
      expect(shapes['marked']).toEqual(shapes['plain']);
      expect(shapes['plain']!.length).toBeGreaterThan(0);
      expect(JSON.stringify(emit.mock.calls)).not.toContain('S208-CANARY');
    } finally {
      emit.mockRestore();
    }
  });
});
