import type { FastifyReply, FastifyRequest } from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { HttpError } from '@endora-commerce/platform/http';
import { updateProductFeedRequestSchema } from '@endora-commerce/contracts';
import {
  PRODUCT_FEED_REFUSAL_CODES,
  PRODUCT_FEED_SELECTION_FIELDS,
  changedSelectionFields,
  createProductFeedRefusal,
  createProductFeedSelectionRefusal,
  createProductFeedViewer,
  type ProductFeedActionRefusalCode,
  type ProductFeedRefusalCode,
  type ProductFeedVisibilityNarrower,
  type StoredFeedSelection,
} from './product-visibility-refusal.js';

/**
 * `specs/202-product-visibility-rules/` T139 (FR-087, P2, TM-22) — the pre-handler that refuses a
 * restricted administrator five product feed actions on six routes. It runs after
 * `requireAdmin(product_feeds:write)` and before any params, body, feed or run is read, so this
 * test hands it a request that carries nothing but the resolved administrator.
 */

const ADMIN_ID = '00000000-0000-4000-8000-000000202f01';

const SENTENCES: Record<ProductFeedActionRefusalCode, string> = {
  product_visibility_restricted_product_feed_create:
    'Your role has limited product visibility, so it cannot create product feeds. Ask an administrator with full product visibility.',
  product_visibility_restricted_product_feed_token_rotate:
    "Your role has limited product visibility, so it cannot replace a product feed's link. Ask an administrator with full product visibility.",
  product_visibility_restricted_product_feed_download:
    'Your role has limited product visibility, so it cannot download product feed files. Ask an administrator with full product visibility.',
  product_visibility_restricted_product_feed_duplicate:
    'Your role has limited product visibility, so it cannot duplicate product feeds. Ask an administrator with full product visibility.',
  product_visibility_restricted_product_feed_delivery_update:
    "Your role has limited product visibility, so it cannot save a product feed's delivery settings. Ask an administrator with full product visibility.",
  // T172 (D32, FR-110).
  product_visibility_restricted_product_feed_generate:
    'Your role has limited product visibility, so it cannot generate product feeds. Ask an administrator with full product visibility.',
};

/** T172 (D32, FR-110) — the seventh code, refused by its own pre-handler (it compares with the feed). */
const SELECTION_UPDATE_SENTENCE =
  'Your role has limited product visibility, so it cannot change which products or prices a product feed holds. Ask an administrator with full product visibility.';

const CODES = Object.keys(SENTENCES) as ProductFeedActionRefusalCode[];

function build(answer: boolean | Error) {
  const isRestricted = vi.fn(async (adminUserId: string) => {
    void adminUserId;
    if (answer instanceof Error) throw answer;
    return answer;
  });
  const resolveAdminUserId = vi.fn((request: FastifyRequest) => (request as unknown as { adminUserId: string }).adminUserId);
  const log = { warn: vi.fn() };
  const refuseRestricted = createProductFeedRefusal({ restriction: { isRestricted }, resolveAdminUserId, log });
  // Nothing on the request but the actor: a pre-handler that read params, body or a query would
  // throw or answer differently here.
  const request = { adminUserId: ADMIN_ID } as unknown as FastifyRequest;
  const reply = {} as FastifyReply;
  return { refuseRestricted, isRestricted, resolveAdminUserId, log, request, reply };
}

describe('product feed refusal pre-handler (spec 202 FR-087, TM-22)', () => {
  it('declares exactly the seven codes (D27, D32)', () => {
    const all: ProductFeedRefusalCode[] = [...CODES, 'product_visibility_restricted_product_feed_selection_update'];
    expect([...PRODUCT_FEED_REFUSAL_CODES].sort()).toEqual(all.sort());
  });

  it.each(CODES)('restricted ⇒ %s rejects 403 FORBIDDEN with exactly { reason, code } and the FR-087 sentence', async (code) => {
    const { refuseRestricted, log, request, reply } = build(true);
    const error = await refuseRestricted(code)(request, reply).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(HttpError);
    const http = error as HttpError;
    expect(http.statusCode).toBe(403);
    expect(http.code).toBe('FORBIDDEN');
    expect(http.details).toEqual({ reason: 'product_visibility_restricted', code });
    expect(http.message).toBe(SENTENCES[code]);

    expect(log.warn).toHaveBeenCalledTimes(1);
    const [fields, message] = log.warn.mock.calls[0]! as [Record<string, unknown>, string];
    expect(fields['adminUserId']).toBe(ADMIN_ID);
    expect(typeof fields['action']).toBe('string');
    expect(fields['reason']).toBe('product_visibility_restricted');
    // The administrator and the action, and nothing that names a feed, a run or a category.
    expect(Object.keys(fields).sort()).toEqual(['action', 'adminUserId', 'reason']);
    expect(typeof message).toBe('string');
    expect(message).not.toMatch(/category/i);
  });

  it('names a different action for each code', async () => {
    const actions = new Set<unknown>();
    for (const code of CODES) {
      const { refuseRestricted, log, request, reply } = build(true);
      await expect(refuseRestricted(code)(request, reply)).rejects.toBeInstanceOf(HttpError);
      actions.add((log.warn.mock.calls[0]![0] as Record<string, unknown>)['action']);
    }
    expect(actions.size).toBe(CODES.length);
  });

  it.each(CODES)('unrestricted ⇒ %s resolves and logs nothing', async (code) => {
    const { refuseRestricted, isRestricted, log, request, reply } = build(false);
    await expect(refuseRestricted(code)(request, reply)).resolves.toBeUndefined();
    expect(log.warn).not.toHaveBeenCalled();
    expect(isRestricted).toHaveBeenCalledWith(ADMIN_ID);
  });

  it('asks the reader once per request, with the resolved administrator, never cached (FR-060)', async () => {
    const { refuseRestricted, isRestricted, resolveAdminUserId, request, reply } = build(false);
    const guard = refuseRestricted('product_visibility_restricted_product_feed_create');
    await guard(request, reply);
    expect(isRestricted).toHaveBeenCalledTimes(1);
    expect(resolveAdminUserId).toHaveBeenCalledTimes(1);
    expect(resolveAdminUserId).toHaveBeenCalledWith(request);

    // The role is mapped between the two requests: the second one is judged afresh.
    isRestricted.mockImplementation(async () => true);
    await expect(guard(request, reply)).rejects.toBeInstanceOf(HttpError);
    expect(isRestricted).toHaveBeenCalledTimes(2);
    expect(isRestricted).toHaveBeenNthCalledWith(2, ADMIN_ID);
  });

  it('a reader that rejects ⇒ the pre-handler rejects with that error, not caught (TM-22, TM-3 (4))', async () => {
    const failure = new Error('scope read failed');
    const { refuseRestricted, log, request, reply } = build(failure);
    for (const code of CODES) {
      await expect(refuseRestricted(code)(request, reply)).rejects.toBe(failure);
    }
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('accepts only the six unconditional codes (type level)', () => {
    const { refuseRestricted } = build(false);
    // @ts-expect-error — the selection update compares with the feed: it has a pre-handler of its own.
    expect(() => refuseRestricted('product_visibility_restricted_product_feed_selection_update')).not.toThrow();
    // @ts-expect-error — an unknown code is not a product feed refusal.
    expect(() => refuseRestricted('product_visibility_restricted_product_feed_delete')).not.toThrow();
    // @ts-expect-error — nor is the API key one.
    expect(() => refuseRestricted('product_visibility_restricted_api_key_create')).not.toThrow();
  });
});

/**
 * T150 / T151 / T152 (FR-105 – FR-107, FR-060, TM-22) — the per-request viewer: which token view the
 * acting administrator gets, and the narrower their previews and run issues are read through. It asks
 * the restriction once per call, with the resolved administrator, never caches, and never catches.
 */
describe('product feed viewer (spec 202 FR-105 – FR-107)', () => {
  const NARROWER: ProductFeedVisibilityNarrower = {
    visible: async () => ({ productIds: new Set<string>(), variantIds: new Set<string>() }),
  };

  function viewerWith(answer: { restricted: boolean | Error; narrower?: ProductFeedVisibilityNarrower | null | Error }) {
    const isRestricted = vi.fn(async (adminUserId: string) => {
      void adminUserId;
      if (answer.restricted instanceof Error) throw answer.restricted;
      return answer.restricted;
    });
    const narrowerFor = vi.fn(async (adminUserId: string) => {
      void adminUserId;
      if (answer.narrower instanceof Error) throw answer.narrower;
      return answer.narrower ?? null;
    });
    const resolveAdminUserId = vi.fn((request: FastifyRequest) => (request as unknown as { adminUserId: string }).adminUserId);
    const warn = vi.fn();
    const viewer = createProductFeedViewer({ restriction: { isRestricted, narrowerFor }, resolveAdminUserId, log: { warn } });
    const request = { adminUserId: ADMIN_ID } as unknown as FastifyRequest;
    return { viewer, isRestricted, narrowerFor, resolveAdminUserId, request, warn };
  }

  it("restricted ⇒ linkViewFor answers 'masked'", async () => {
    const { viewer, request, isRestricted } = viewerWith({ restricted: true });
    await expect(viewer.linkViewFor(request)).resolves.toBe('masked');
    expect(isRestricted).toHaveBeenCalledWith(ADMIN_ID);
  });

  it("unrestricted ⇒ linkViewFor answers 'live'", async () => {
    const { viewer, request } = viewerWith({ restricted: false });
    await expect(viewer.linkViewFor(request)).resolves.toBe('live');
  });

  it('asks once per call with the resolved administrator, never cached between calls (FR-060)', async () => {
    const { viewer, request, isRestricted, resolveAdminUserId } = viewerWith({ restricted: false });
    await expect(viewer.linkViewFor(request)).resolves.toBe('live');
    expect(isRestricted).toHaveBeenCalledTimes(1);
    expect(resolveAdminUserId).toHaveBeenCalledWith(request);
    isRestricted.mockImplementation(async () => true);
    await expect(viewer.linkViewFor(request)).resolves.toBe('masked');
    expect(isRestricted).toHaveBeenCalledTimes(2);
    expect(isRestricted).toHaveBeenNthCalledWith(2, ADMIN_ID);
  });

  it('a reader that rejects ⇒ linkViewFor rejects with that error, not caught (TM-22)', async () => {
    const failure = new Error('scope read failed');
    const { viewer, request } = viewerWith({ restricted: failure });
    await expect(viewer.linkViewFor(request)).rejects.toBe(failure);
  });

  it('narrowerFor answers the restriction’s narrower for the resolved administrator, once per call', async () => {
    const { viewer, request, narrowerFor, isRestricted } = viewerWith({ restricted: true, narrower: NARROWER });
    await expect(viewer.narrowerFor(request)).resolves.toBe(NARROWER);
    expect(narrowerFor).toHaveBeenCalledTimes(1);
    expect(narrowerFor).toHaveBeenCalledWith(ADMIN_ID);
    expect(isRestricted).not.toHaveBeenCalled();
    await viewer.narrowerFor(request);
    expect(narrowerFor).toHaveBeenCalledTimes(2);
  });

  it('narrowerFor answers null when the scope narrows nothing', async () => {
    const { viewer, request } = viewerWith({ restricted: false, narrower: null });
    await expect(viewer.narrowerFor(request)).resolves.toBeNull();
  });

  it('a narrower read that rejects ⇒ narrowerFor rejects with that error, not caught (TM-22)', async () => {
    const failure = new Error('scope read failed');
    const { viewer, request } = viewerWith({ restricted: true, narrower: failure });
    await expect(viewer.narrowerFor(request)).rejects.toBe(failure);
  });

  // Spec 202 T162 (FR-109, D31) — the recorded counts.
  it("countsViewFor: restricted ⇒ 'withheld', unrestricted ⇒ 'shown', one read per call", async () => {
    const restricted = viewerWith({ restricted: true });
    await expect(restricted.viewer.countsViewFor(restricted.request)).resolves.toBe('withheld');
    expect(restricted.isRestricted).toHaveBeenCalledTimes(1);
    expect(restricted.isRestricted).toHaveBeenCalledWith(ADMIN_ID);
    const unrestricted = viewerWith({ restricted: false });
    await expect(unrestricted.viewer.countsViewFor(unrestricted.request)).resolves.toBe('shown');
  });

  it('feedViewFor answers the link, the counts and the in-write selection guard from one read', async () => {
    const restricted = viewerWith({ restricted: true });
    await expect(restricted.viewer.feedViewFor(restricted.request)).resolves.toEqual({
      link: 'masked',
      counts: 'withheld',
      selectionWrite: { refuseChange: expect.any(Function) },
    });
    expect(restricted.isRestricted).toHaveBeenCalledTimes(1);
    const unrestricted = viewerWith({ restricted: false });
    await expect(unrestricted.viewer.feedViewFor(unrestricted.request)).resolves.toEqual({
      link: 'live',
      counts: 'shown',
      selectionWrite: null,
    });
    expect(unrestricted.isRestricted).toHaveBeenCalledTimes(1);
  });

  it('T190 (D32): the restricted guard refuses a change against the row it is handed, as the acting administrator', async () => {
    const { viewer, request, warn } = viewerWith({ restricted: true });
    const { selectionWrite } = await viewer.feedViewFor(request);
    const stored = { ...STORED, currencyCode: 'EUR' };
    expect(() => selectionWrite!.refuseChange({ name: 'Renamed', currencyCode: 'eur' }, stored)).not.toThrow();
    expect(warn).not.toHaveBeenCalled();
    let thrown: unknown;
    try {
      selectionWrite!.refuseChange({ currencyCode: 'PLN' }, stored);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(HttpError);
    expect(thrown).toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
    expect((thrown as HttpError).details).toEqual({
      reason: 'product_visibility_restricted',
      code: 'product_visibility_restricted_product_feed_selection_update',
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toEqual({
      adminUserId: ADMIN_ID,
      action: 'product_feed.selection_update',
      reason: 'product_visibility_restricted',
    });
  });

  it('a reader that rejects ⇒ countsViewFor and feedViewFor reject with that error, not caught (TM-22)', async () => {
    const failure = new Error('scope read failed');
    const { viewer, request } = viewerWith({ restricted: failure });
    await expect(viewer.countsViewFor(request)).rejects.toBe(failure);
    await expect(viewer.feedViewFor(request)).rejects.toBe(failure);
  });
});

/**
 * T172 (D32, FR-110) — which `PATCH` fields change what a feed's file selects or prices, and when a
 * body changes one. Compared with the stored feed after the write's own normalisation, so the Admin
 * UI's settings form, which re-sends the rule and the price fields, still saves a rename.
 */
const STORED: StoredFeedSelection = {
  selectionRule: { kind: 'all' },
  salesChannelId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  priceListId: null,
  currencyCode: 'PLN',
  pricePresentation: 'gross',
  taxCountry: 'PL',
  languageCode: 'pl',
  feedTemplateId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
};

describe('the selection fields of a feed edit (spec 202 D32, FR-110)', () => {
  it('names exactly the eight fields, and classifies every key of the update body', () => {
    expect([...PRODUCT_FEED_SELECTION_FIELDS].sort()).toEqual(
      [
        'currencyCode',
        'feedTemplateId',
        'languageCode',
        'priceListId',
        'pricePresentation',
        'salesChannelId',
        'selectionRule',
        'taxCountry',
      ].sort(),
    );
    // A new key of the update body fails here until it is classified: a selection field, or one of
    // those that change neither which products nor which prices the file holds.
    const allowed = ['name', 'slug', 'schedule', 'enabled', 'earlyRunOnChange'];
    expect(Object.keys(updateProductFeedRequestSchema.shape).sort()).toEqual(
      [...PRODUCT_FEED_SELECTION_FIELDS, ...allowed].sort(),
    );
  });

  it('a body without a selection field changes nothing', () => {
    expect(changedSelectionFields({}, STORED)).toEqual([]);
    expect(changedSelectionFields({ name: 'x', slug: 'y', schedule: null, enabled: false }, STORED)).toEqual([]);
  });

  it('a body re-sending the stored values changes nothing, after the write normalisation', () => {
    expect(
      changedSelectionFields(
        {
          selectionRule: { kind: 'all' },
          salesChannelId: STORED.salesChannelId.toUpperCase(),
          priceListId: null,
          currencyCode: 'pln',
          pricePresentation: 'gross',
          taxCountry: 'pl',
          languageCode: 'pl',
          feedTemplateId: STORED.feedTemplateId,
          name: 'Renamed',
        },
        STORED,
      ),
    ).toEqual([]);
    // An empty tax country is stored as none.
    expect(changedSelectionFields({ taxCountry: '' }, { ...STORED, taxCountry: null })).toEqual([]);
    expect(changedSelectionFields({ taxCountry: null }, { ...STORED, taxCountry: null })).toEqual([]);
  });

  it('compares the rule as parsed, whatever the key order', () => {
    const stored = {
      ...STORED,
      selectionRule: {
        kind: 'group',
        op: 'AND',
        children: [{ kind: 'condition', field: { kind: 'builtin', key: 'brand' }, op: 'eq', values: ['A'] }],
      },
    } as StoredFeedSelection;
    const reordered = {
      children: [{ values: ['A'], op: 'eq', field: { key: 'brand', kind: 'builtin' }, kind: 'condition' }],
      op: 'AND',
      kind: 'group',
    };
    const parsed = updateProductFeedRequestSchema.safeParse({ selectionRule: stored.selectionRule });
    // The fixture is a valid rule; otherwise the test proves nothing.
    expect(parsed.success).toBe(true);
    expect(changedSelectionFields({ selectionRule: reordered }, stored)).toEqual([]);
    expect(
      changedSelectionFields(
        { selectionRule: { ...stored.selectionRule, children: [{ kind: 'condition', field: { kind: 'builtin', key: 'brand' }, op: 'eq', values: ['B'] }] } },
        stored,
      ),
    ).toEqual(['selectionRule']);
  });

  it.each<[string, unknown]>([
    ['selectionRule', { kind: 'condition', field: { kind: 'builtin', key: 'brand' }, op: 'eq', values: ['B'] }],
    ['salesChannelId', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'],
    ['priceListId', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'],
    ['currencyCode', 'EUR'],
    ['pricePresentation', 'net'],
    ['taxCountry', 'DE'],
    ['languageCode', 'en'],
    ['feedTemplateId', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'],
  ])('a different %s is a change', (field, value) => {
    expect(changedSelectionFields({ [field]: value, name: 'Renamed' }, STORED)).toEqual([field]);
  });

  it('a pinned price book cleared is a change; a value that does not parse is a change', () => {
    expect(changedSelectionFields({ priceListId: null }, { ...STORED, priceListId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' })).toEqual([
      'priceListId',
    ]);
    expect(changedSelectionFields({ selectionRule: 'everything' }, STORED)).toEqual(['selectionRule']);
    expect(changedSelectionFields({ currencyCode: 42 }, STORED)).toEqual(['currencyCode']);
    expect(changedSelectionFields({ taxCountry: '' }, STORED)).toEqual(['taxCountry']);
  });

  it('a body that is not an object carries no selection field', () => {
    expect(changedSelectionFields(null, STORED)).toEqual([]);
    expect(changedSelectionFields([], STORED)).toEqual([]);
    expect(changedSelectionFields('selectionRule', STORED)).toEqual([]);
  });
});

describe('the selection update refusal pre-handler (spec 202 D32, FR-110, TM-22)', () => {
  const FEED_ID = '11111111-1111-4111-8111-111111111111';

  function buildSelection(answer: boolean | Error, stored: StoredFeedSelection | null | Error = STORED) {
    const calls: string[] = [];
    const isRestricted = vi.fn(async (adminUserId: string) => {
      calls.push(`isRestricted:${adminUserId}`);
      if (answer instanceof Error) throw answer;
      return answer;
    });
    const storedSelection = vi.fn(async (feedId: string) => {
      calls.push(`storedSelection:${feedId}`);
      if (stored instanceof Error) throw stored;
      return stored;
    });
    const log = { warn: vi.fn() };
    const guard = createProductFeedSelectionRefusal({
      restriction: { isRestricted },
      resolveAdminUserId: (request) => (request as unknown as { adminUserId: string }).adminUserId,
      log,
      storedSelection,
    });
    const requestWith = (body: unknown, id: string = FEED_ID) =>
      ({ adminUserId: ADMIN_ID, params: { id }, body }) as unknown as FastifyRequest;
    return { guard, isRestricted, storedSelection, log, calls, requestWith };
  }
  const reply = {} as FastifyReply;

  it('unrestricted ⇒ passes after the restriction read and reads no feed (SC-003)', async () => {
    const { guard, storedSelection, log, calls, requestWith } = buildSelection(false);
    await expect(guard(requestWith({ selectionRule: { kind: 'condition', field: { kind: 'builtin', key: 'brand' }, op: 'eq', values: ['B'] } }), reply)).resolves.toBeUndefined();
    expect(calls).toEqual([`isRestricted:${ADMIN_ID}`]);
    expect(storedSelection).not.toHaveBeenCalled();
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('restricted, no selection field in the body ⇒ passes and reads no feed', async () => {
    const { guard, storedSelection, requestWith } = buildSelection(true);
    for (const body of [{ name: 'Renamed' }, { schedule: null, enabled: false, slug: 'x' }, {}, null, { name: 42 }]) {
      await expect(guard(requestWith(body), reply)).resolves.toBeUndefined();
    }
    expect(storedSelection).not.toHaveBeenCalled();
  });

  it('restricted, the stored values re-sent ⇒ passes after one read of the feed', async () => {
    const { guard, calls, log, requestWith } = buildSelection(true);
    await expect(
      guard(requestWith({ name: 'Renamed', selectionRule: { kind: 'all' }, pricePresentation: 'gross', taxCountry: 'PL' }), reply),
    ).resolves.toBeUndefined();
    expect(calls).toEqual([`isRestricted:${ADMIN_ID}`, `storedSelection:${FEED_ID}`]);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('restricted, a missing feed or a malformed id ⇒ passes: the route answers as today', async () => {
    const missing = buildSelection(true, null);
    await expect(missing.guard(missing.requestWith({ currencyCode: 'EUR' }), reply)).resolves.toBeUndefined();
    const malformed = buildSelection(true);
    await expect(malformed.guard(malformed.requestWith({ currencyCode: 'EUR' }, 'not-a-uuid'), reply)).resolves.toBeUndefined();
    expect(malformed.storedSelection).not.toHaveBeenCalled();
  });

  it('restricted, a changed selection field ⇒ 403 FORBIDDEN with exactly { reason, code }, the sentence and one warn', async () => {
    const { guard, log, requestWith } = buildSelection(true);
    const error = await guard(requestWith({ name: 'Renamed', priceListId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' }), reply).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(HttpError);
    const http = error as HttpError;
    expect(http.statusCode).toBe(403);
    expect(http.code).toBe('FORBIDDEN');
    expect(http.details).toEqual({
      reason: 'product_visibility_restricted',
      code: 'product_visibility_restricted_product_feed_selection_update',
    });
    expect(http.message).toBe(SELECTION_UPDATE_SENTENCE);
    expect(log.warn).toHaveBeenCalledTimes(1);
    const [fields, message] = log.warn.mock.calls[0]! as [Record<string, unknown>, string];
    // The administrator, the action and the reason; nothing of the feed or the body.
    expect(fields).toEqual({ adminUserId: ADMIN_ID, action: 'product_feed.selection_update', reason: 'product_visibility_restricted' });
    expect(message).not.toMatch(/category|priceListId|dddddddd/i);
  });

  it('a failing restriction read or a failing feed read rejects with that error, not caught (TM-22)', async () => {
    const failure = new Error('scope read failed');
    const restriction = buildSelection(failure);
    await expect(restriction.guard(restriction.requestWith({ currencyCode: 'EUR' }), reply)).rejects.toBe(failure);
    expect(restriction.storedSelection).not.toHaveBeenCalled();
    const feedRead = buildSelection(true, failure);
    await expect(feedRead.guard(feedRead.requestWith({ currencyCode: 'EUR' }), reply)).rejects.toBe(failure);
    expect(feedRead.log.warn).not.toHaveBeenCalled();
  });

  it('judges every request afresh (FR-060)', async () => {
    const { guard, isRestricted, requestWith } = buildSelection(false);
    await guard(requestWith({ currencyCode: 'EUR' }), reply);
    isRestricted.mockImplementation(async () => true);
    await expect(guard(requestWith({ currencyCode: 'EUR' }), reply)).rejects.toBeInstanceOf(HttpError);
    expect(isRestricted).toHaveBeenCalledTimes(2);
  });
});
