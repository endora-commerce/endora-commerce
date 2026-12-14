import type { FastifyReply, FastifyRequest } from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { HttpError } from '@endora-commerce/platform/http';
import {
  PRODUCT_FEED_REFUSAL_CODES,
  createProductFeedRefusal,
  createProductFeedViewer,
  type ProductFeedRefusalCode,
  type ProductFeedVisibilityNarrower,
} from './product-visibility-refusal.js';

/**
 * `specs/202-product-visibility-rules/` T139 (FR-087, P2, TM-22) — the pre-handler that refuses a
 * restricted administrator five product feed actions on six routes. It runs after
 * `requireAdmin(product_feeds:write)` and before any params, body, feed or run is read, so this
 * test hands it a request that carries nothing but the resolved administrator.
 */

const ADMIN_ID = '00000000-0000-4000-8000-000000202f01';

const SENTENCES: Record<ProductFeedRefusalCode, string> = {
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
};

const CODES = Object.keys(SENTENCES) as ProductFeedRefusalCode[];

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
  it('declares exactly the five codes', () => {
    expect([...PRODUCT_FEED_REFUSAL_CODES].sort()).toEqual([...CODES].sort());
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

  it('accepts only the five codes (type level)', () => {
    const { refuseRestricted } = build(false);
    // @ts-expect-error — a sixth code is not a product feed refusal.
    expect(() => refuseRestricted('product_visibility_restricted_product_feed_generate')).not.toThrow();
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
    const viewer = createProductFeedViewer({ restriction: { isRestricted, narrowerFor }, resolveAdminUserId });
    const request = { adminUserId: ADMIN_ID } as unknown as FastifyRequest;
    return { viewer, isRestricted, narrowerFor, resolveAdminUserId, request };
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

  it('feedViewFor answers the link and the counts from one read', async () => {
    const restricted = viewerWith({ restricted: true });
    await expect(restricted.viewer.feedViewFor(restricted.request)).resolves.toEqual({ link: 'masked', counts: 'withheld' });
    expect(restricted.isRestricted).toHaveBeenCalledTimes(1);
    const unrestricted = viewerWith({ restricted: false });
    await expect(unrestricted.viewer.feedViewFor(unrestricted.request)).resolves.toEqual({ link: 'live', counts: 'shown' });
    expect(unrestricted.isRestricted).toHaveBeenCalledTimes(1);
  });

  it('a reader that rejects ⇒ countsViewFor and feedViewFor reject with that error, not caught (TM-22)', async () => {
    const failure = new Error('scope read failed');
    const { viewer, request } = viewerWith({ restricted: failure });
    await expect(viewer.countsViewFor(request)).rejects.toBe(failure);
    await expect(viewer.feedViewFor(request)).rejects.toBe(failure);
  });
});
