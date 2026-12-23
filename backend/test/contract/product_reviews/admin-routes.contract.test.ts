import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  productReviewAdminDetailSchema,
  productReviewAdminListResponseSchema,
  productReviewAdminRowSchema,
  productReviewAdminSummariesResponseSchema,
  productReviewBulkModerateResponseSchema,
} from '@endora-commerce/contracts';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID } from '../../helpers/seed-catalog.js';
import { seedCrmAdmin, seedCrmOrganization, seedCrmSalesRep } from '../../helpers/seed-crm.js';
import {
  PR_ADMIN,
  PR_CHANNEL_A,
  PR_CHANNEL_B,
  channelIdOf,
  clearProductReviews,
  deletePurchases,
  insertPurchase,
  insertReport,
  insertReview,
  readRows,
} from '../../helpers/seed-product-reviews.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';

/**
 * `specs/215-product-reviews/` T048 (and T051a's redaction cases) — the admin API
 * (contracts/admin-api.md; FR-020 – FR-028, FR-094). What two writers at once decide is
 * `backend/test/integration/product_reviews/review-moderation.test.ts`'s; product visibility is
 * `admin-visibility.test.ts`'s; the off state is `off-state.test.ts`'s.
 */

const BASE = '/api/v1/admin/product-reviews';
const NOTHING = '00000000-0000-4000-8000-0000000215f1';
/** One review per account and product: each review gets an author of its own in the test organisation. */
const author = () => ({ customerAccountId: randomUUID(), organizationId: TEST_ORGANIZATION_ID });
const READ = ['product_reviews:read'];
const MODERATE = ['product_reviews:read', 'product_reviews:moderate'];

type Cookies = Record<string, string>;

describe('product_reviews — admin routes (admin-api.md)', () => {
  let h: BackendServerHandle;
  let channelA: string;
  let channelB: string;
  let reader: { cookies: Cookies; undo: () => void };
  let moderator: { cookies: Cookies; adminUserId: string; undo: () => void };
  let nobody: { cookies: Cookies; undo: () => void };
  const orders: string[] = [];

  beforeAll(async () => {
    h = await setupBackendServer();
    channelA = await channelIdOf(h, PR_CHANNEL_A);
    channelB = await channelIdOf(h, PR_CHANNEL_B);
    reader = await seedCrmAdmin(h.em().fork(), 'pr-reader', READ);
    moderator = await seedCrmAdmin(h.em().fork(), 'pr-moderator', MODERATE);
    nobody = await seedCrmAdmin(h.em().fork(), 'pr-nobody', ['orders:read']);
  }, 120_000);

  afterEach(async () => {
    await clearProductReviews(h);
    await deletePurchases(h, orders.splice(0));
  });

  afterAll(async () => {
    reader?.undo();
    moderator?.undo();
    nobody?.undo();
    if (h) await clearProductReviews(h);
    await teardownBackendServer(h);
  });

  const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, cookies: Cookies = moderator.cookies, payload?: unknown) =>
    h.app.inject({ method, url: `${BASE}${url}`, cookies, ...(payload === undefined ? {} : { payload: payload as object }) });
  const errorOf = (res: { json(): unknown }) => (res.json() as { error: { code: string } }).error.code;
  const dataOf = (res: { json(): unknown }) => (res.json() as { data: unknown }).data;
  const review = (overrides: Record<string, unknown> = {}, productId = SEED_PRODUCT_101_ID) =>
    insertReview(h, { productId, salesChannelId: channelA, author: author(), overrides: { status: 'pending', version: 1, ...overrides } });
  /** One review of a bulk request, at the version the operator read. */
  const read = (id: string, expectedVersion = 1) => ({ id, expectedVersion });
  const rowOf = async (id: string) => (await readRows(h, `select * from "product_reviews" where "id" = ?`, [id]))[0];

  describe('gates: asked before anything is validated', () => {
    const writes = (id: string) => [
      { method: 'POST' as const, url: `/${id}/approve`, payload: { expectedVersion: 'x' } },
      { method: 'POST' as const, url: `/${id}/reject`, payload: {} },
      { method: 'PUT' as const, url: `/${id}/content`, payload: { rating: 5 } },
      { method: 'POST' as const, url: '/bulk-moderate', payload: { ids: 'x' } },
      { method: 'PUT' as const, url: `/${id}/reply`, payload: {} },
      { method: 'DELETE' as const, url: `/${id}/reply` },
      { method: 'POST' as const, url: `/${id}/reports/dismiss` },
      { method: 'DELETE' as const, url: `/${id}` },
    ];
    const reads = (id: string) => [
      { method: 'GET' as const, url: '?status=pending&rating=1' },
      { method: 'GET' as const, url: `/${id}` },
      { method: 'GET' as const, url: '/summaries' },
    ];

    it('answers 401 without a session', async () => {
      for (const probe of [...reads(NOTHING), ...writes(NOTHING)]) {
        const res = await call(probe.method, probe.url, {}, 'payload' in probe ? probe.payload : undefined);
        expect(res.statusCode, `${probe.method} ${probe.url}`).toBe(401);
      }
    });

    it('answers 403 without product_reviews:read on the reads, and without :moderate on the writes', async () => {
      for (const probe of reads(NOTHING)) {
        const res = await call(probe.method, probe.url, nobody.cookies);
        expect(res.statusCode, `${probe.method} ${probe.url}`).toBe(403);
      }
      const id = await review();
      for (const probe of writes(id)) {
        const res = await call(probe.method, probe.url, reader.cookies, 'payload' in probe ? probe.payload : undefined);
        expect(res.statusCode, `${probe.method} ${probe.url}`).toBe(403);
      }
      expect(await rowOf(id)).toMatchObject({ status: 'pending', version: 1 });
    });
  });

  describe('the list (FR-020, review S7)', () => {
    it('serves the pending queue oldest first, with the age of its oldest review', async () => {
      const older = await review({ created_at: new Date('2026-12-01T10:00:00Z'), status_changed_at: new Date('2026-12-01T10:00:00Z') });
      const newer = await review({ created_at: new Date('2026-12-10T10:00:00Z'), status_changed_at: new Date('2026-12-10T10:00:00Z') }, SEED_PRODUCT_102_ID);
      await review({ status: 'approved' });
      const res = await call('GET', '', reader.cookies);
      expect(res.statusCode, res.body).toBe(200);
      const page = productReviewAdminListResponseSchema.parse(dataOf(res));
      expect(page.reviews.map((row) => row.id)).toEqual([older, newer]);
      expect(page).toMatchObject({ page: 1, pageSize: 25, total: 2, pageCount: 1, oldestPendingAt: '2026-12-01T10:00:00.000Z' });
      expect(page.reviews[0]).toMatchObject({ productId: SEED_PRODUCT_101_ID, productName: expect.any(String), productSku: expect.any(String), salesChannelId: channelA, status: 'pending', customerAccountId: expect.any(String) });
    });

    it('refuses a rating filter and a rating sort on the pending queue, and offers them elsewhere', async () => {
      for (const url of ['?rating=1', '?status=pending&rating=5', '?sort=rating_asc', '?status=pending&sort=rating_desc']) {
        const res = await call('GET', url, reader.cookies);
        expect(res.statusCode, url).toBe(400);
        expect(errorOf(res)).toBe('VALIDATION_FAILED');
      }
      const low = await review({ status: 'approved', rating: 1 });
      await review({ status: 'approved', rating: 5 }, SEED_PRODUCT_102_ID);
      const res = await call('GET', '?status=approved&rating=1', reader.cookies);
      expect(productReviewAdminListResponseSchema.parse(dataOf(res)).reviews.map((row) => row.id)).toEqual([low]);
      const sorted = await call('GET', '?status=all&sort=rating_asc', reader.cookies);
      expect(productReviewAdminListResponseSchema.parse(dataOf(sorted)).reviews.map((row) => row.rating)).toEqual([1, 5]);
    });

    it('filters by channel, reports, redaction, source, verification, product and text', async () => {
      const reported = await review({ open_report_count: 1, title: 'Wobbly legs' });
      const onB = await insertReview(h, { productId: SEED_PRODUCT_102_ID, salesChannelId: channelB, author: author(), overrides: { status: 'pending', redacted_at: new Date(), redacted_by_admin_user_id: randomUUID(), redaction_reason: 'personal_data' } });
      const imported = await review({ source: 'import', customer_account_id: null, organization_id: null, external_source: 'old', external_id: 'x1', verified: true, verification_basis: 'source' }, SEED_PRODUCT_102_ID);
      const ids = async (query: string) => productReviewAdminListResponseSchema.parse(dataOf(await call('GET', `?status=all&${query}`, reader.cookies))).reviews.map((row) => row.id).sort();
      expect(await ids(`salesChannelId=${channelB}`)).toEqual([onB]);
      expect(await ids('reported=true')).toEqual([reported]);
      expect(await ids('redacted=true')).toEqual([onB]);
      expect(await ids('source=import')).toEqual([imported]);
      expect(await ids('verification=source')).toEqual([imported]);
      expect(await ids(`productId=${SEED_PRODUCT_101_ID}`)).toEqual([reported]);
      expect(await ids('q=wobbly')).toEqual([reported]);
      expect(await ids('q=50%25')).toEqual([]);
    });

    it('pages', async () => {
      for (let i = 0; i < 3; i += 1) await review({ created_at: new Date(Date.UTC(2026, 11, 1 + i)) });
      const page = productReviewAdminListResponseSchema.parse(dataOf(await call('GET', '?pageSize=2&page=2', reader.cookies)));
      expect(page).toMatchObject({ page: 2, pageSize: 2, total: 3, pageCount: 2 });
      expect(page.reviews).toHaveLength(1);
    });
  });

  describe('the detail', () => {
    it('adds the reports by reason, never the reporter', async () => {
      const id = await review({ open_report_count: 2 });
      await insertReport(h, id, { customerAccountId: randomUUID(), organizationId: randomUUID() }, { reason: 'offensive' });
      await insertReport(h, id, { customerAccountId: randomUUID(), organizationId: randomUUID() }, { reason: 'spam', status: 'dismissed', resolved_at: new Date() });
      const res = await call('GET', `/${id}`, reader.cookies);
      expect(res.statusCode, res.body).toBe(200);
      const detail = productReviewAdminDetailSchema.parse(dataOf(res));
      expect(detail.reports.map((report) => [report.reason, report.status]).sort()).toEqual([['offensive', 'open'], ['spam', 'dismissed']]);
    });

    it('answers 404 PRODUCT_REVIEW_NOT_FOUND for a missing id and for one that is not an id', async () => {
      for (const id of [NOTHING, 'not-an-id']) {
        const res = await call('GET', `/${id}`, reader.cookies);
        expect(res.statusCode).toBe(404);
        expect(errorOf(res)).toBe('PRODUCT_REVIEW_NOT_FOUND');
      }
    });
  });

  describe('approve and reject (FR-021 – FR-023)', () => {
    it('approves, stamps the operator, moves the version and recounts the summary', async () => {
      const id = await review();
      const res = await call('POST', `/${id}/approve`, moderator.cookies, { expectedVersion: 1 });
      expect(res.statusCode, res.body).toBe(200);
      expect(productReviewAdminRowSchema.parse(dataOf(res))).toMatchObject({ status: 'approved', version: 2, moderatedByAdminUserId: moderator.adminUserId });
      const [summary] = await readRows(h, `select "review_count" from "product_review_rating_summaries" where "product_id" = ? and "sales_channel_id" = ?`, [SEED_PRODUCT_101_ID, channelA]);
      expect(summary).toMatchObject({ review_count: 1 });
    });

    it('answers a stale version 409, and approving an approved review is the row as it is', async () => {
      const id = await review({ version: 3 });
      const stale = await call('POST', `/${id}/approve`, moderator.cookies, { expectedVersion: 2 });
      expect(stale.statusCode).toBe(409);
      expect(errorOf(stale)).toBe('VERSION_CONFLICT');
      const approved = await review({ status: 'approved', version: 5 }, SEED_PRODUCT_102_ID);
      const again = await call('POST', `/${approved}/approve`, moderator.cookies, { expectedVersion: 1 });
      expect(again.statusCode).toBe(200);
      expect(productReviewAdminRowSchema.parse(dataOf(again)).version).toBe(5);
    });

    it('rejects with a reason, closes the open reports, and refuses `other` without a note', async () => {
      const id = await review({ status: 'approved', open_report_count: 1 });
      await insertReport(h, id, { customerAccountId: randomUUID(), organizationId: randomUUID() });
      const noNote = await call('POST', `/${id}/reject`, moderator.cookies, { expectedVersion: 1, reason: 'other' });
      expect(noNote.statusCode).toBe(422);
      expect(errorOf(noNote)).toBe('PRODUCT_REVIEW_REJECTION_NOTE_REQUIRED');
      const res = await call('POST', `/${id}/reject`, moderator.cookies, { expectedVersion: 1, reason: 'other', internalNote: 'S215-NOTE duplicate' });
      expect(res.statusCode, res.body).toBe(200);
      expect(productReviewAdminRowSchema.parse(dataOf(res))).toMatchObject({ status: 'rejected', rejectionReason: 'other', internalNote: 'S215-NOTE duplicate', openReportCount: 0 });
      expect(await readRows(h, `select "status" from "product_review_reports" where "product_review_id" = ?`, [id])).toEqual([{ status: 'closed' }]);
      const twice = await call('POST', `/${id}/reject`, moderator.cookies, { expectedVersion: 2, reason: 'spam' });
      expect(twice.statusCode).toBe(422);
      expect(errorOf(twice)).toBe('PRODUCT_REVIEW_INVALID_TRANSITION');
      const entries = await h.auditLogService.query({ action: 'product_review.reject' });
      expectNoAuditValues(entries.filter((entry) => entry.objectId === id) as never, ['S215-NOTE']);
    });

    it('a reason that names the rating does not exist', async () => {
      const id = await review();
      const res = await call('POST', `/${id}/reject`, moderator.cookies, { expectedVersion: 1, reason: 'low_rating' });
      expect(res.statusCode).toBe(400);
    });
  });

  describe('bulk-moderate (FR-022)', () => {
    it('does not publish a text the operator has not read: a review edited since is that id\'s VERSION_CONFLICT', async () => {
      const edited = await review();
      const unchanged = await review({}, SEED_PRODUCT_102_ID);
      // What an author's edit leaves: another text, still waiting, one version on.
      await readRows(h, `update "product_reviews" set "body" = 'Not what the operator read', "version" = "version" + 1 where "id" = ?`, [edited]);
      for (const decision of [{ action: 'approve' }, { action: 'reject', reason: 'spam' }]) {
        const res = await call('POST', '/bulk-moderate', moderator.cookies, { ...decision, ids: [read(edited)] });
        expect(res.statusCode, res.body).toBe(200);
        expect(dataOf(res)).toEqual({ succeeded: [], failed: [{ id: edited, code: 'VERSION_CONFLICT' }] });
      }
      const both = await call('POST', '/bulk-moderate', moderator.cookies, { action: 'approve', ids: [read(edited), read(unchanged)] });
      expect(dataOf(both)).toEqual({ succeeded: [unchanged], failed: [{ id: edited, code: 'VERSION_CONFLICT' }] });
      expect(await rowOf(edited)).toMatchObject({ status: 'pending' });
    });

    it('runs one Command per id, and one failure leaves the others', async () => {
      const first = await review();
      const second = await review({}, SEED_PRODUCT_102_ID);
      const res = await call('POST', '/bulk-moderate', moderator.cookies, { action: 'approve', ids: [read(first), read(NOTHING), read(second)] });
      expect(res.statusCode, res.body).toBe(200);
      expect(productReviewBulkModerateResponseSchema.parse(dataOf(res))).toEqual({
        succeeded: [first, second],
        failed: [{ id: NOTHING, code: 'PRODUCT_REVIEW_NOT_FOUND' }],
      });
      expect((await h.auditLogService.query({ action: 'product_review.approve' })).filter((entry) => [first, second].includes(entry.objectId ?? ''))).toHaveLength(2);
    });

    it('a bulk rejection needs a reason, and a note with `other`, before any id is run', async () => {
      const id = await review();
      expect((await call('POST', '/bulk-moderate', moderator.cookies, { action: 'reject', ids: [read(id)] })).statusCode).toBe(400);
      const res = await call('POST', '/bulk-moderate', moderator.cookies, { action: 'reject', ids: [read(id)], reason: 'other' });
      expect(res.statusCode).toBe(422);
      expect(errorOf(res)).toBe('PRODUCT_REVIEW_REJECTION_NOTE_REQUIRED');
      expect(await rowOf(id)).toMatchObject({ status: 'pending' });
    });

    it('reports an invalid move per id', async () => {
      const rejected = await review({ status: 'rejected', rejection_reason: 'spam' });
      const res = await call('POST', '/bulk-moderate', moderator.cookies, { action: 'reject', ids: [read(rejected)], reason: 'spam' });
      expect(productReviewBulkModerateResponseSchema.parse(dataOf(res)).failed).toEqual([{ id: rejected, code: 'PRODUCT_REVIEW_INVALID_TRANSITION' }]);
    });
  });

  describe('reply, reports and deletion', () => {
    it('sets, edits and removes the one reply', async () => {
      const id = await review({ status: 'approved' });
      const set = await call('PUT', `/${id}/reply`, moderator.cookies, { body: 'Thank you' });
      expect(set.statusCode, set.body).toBe(200);
      expect(productReviewAdminRowSchema.parse(dataOf(set)).reply).toMatchObject({ body: 'Thank you' });
      const removed = await call('DELETE', `/${id}/reply`, moderator.cookies);
      expect(productReviewAdminRowSchema.parse(dataOf(removed)).reply).toBeNull();
      expect((await call('PUT', `/${id}/reply`, moderator.cookies, { body: 'x'.repeat(2001) })).statusCode).toBe(400);
    });

    it('dismisses the open reports and keeps the review', async () => {
      const id = await review({ status: 'approved', open_report_count: 1 });
      await insertReport(h, id, { customerAccountId: randomUUID(), organizationId: randomUUID() });
      const res = await call('POST', `/${id}/reports/dismiss`, moderator.cookies);
      expect(res.statusCode, res.body).toBe(200);
      expect(productReviewAdminRowSchema.parse(dataOf(res))).toMatchObject({ status: 'approved', openReportCount: 0 });
      expect(await readRows(h, `select "status" from "product_review_reports" where "product_review_id" = ?`, [id])).toEqual([{ status: 'dismissed' }]);
    });

    it('deletes for good, with 204', async () => {
      const id = await review({ status: 'approved' });
      const res = await call('DELETE', `/${id}`, moderator.cookies);
      expect(res.statusCode).toBe(204);
      expect(await rowOf(id)).toBeUndefined();
      expect((await call('DELETE', `/${id}`, moderator.cookies)).statusCode).toBe(404);
    });
  });

  describe('redaction (FR-027, T051a)', () => {
    const ORIGINAL = 'S215-PHONE-600100200';

    it('replaces the text, marks it, and the audit entry names fields only', async () => {
      const id = await review({ status: 'approved', body: `Call ${ORIGINAL}`, display_name: 'S215-NAME', rating: 2 });
      const res = await call('PUT', `/${id}/content`, moderator.cookies, { expectedVersion: 1, reason: 'personal_data', body: 'Call [removed]', displayName: null });
      expect(res.statusCode, res.body).toBe(200);
      expect(productReviewAdminRowSchema.parse(dataOf(res))).toMatchObject({ body: 'Call [removed]', displayName: null, rating: 2, editedByShop: true, redactionReason: 'personal_data' });
      const entries = (await h.auditLogService.query({ action: 'product_review.redact' })).filter((entry) => entry.objectId === id);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ actorAdminUserId: moderator.adminUserId, stateAfter: { redactionReason: 'personal_data', changedFields: ['body', 'displayName'] } });
      expectNoAuditValues(entries as never, [ORIGINAL, 'S215-NAME', 'Call [removed]']);
      expect(JSON.stringify(await rowOf(id))).not.toContain(ORIGINAL);
    });

    it('answers 403 to a reader, 404 to a missing review, 400 to a rating and to `other` without a note, 409 to a stale version', async () => {
      const id = await review();
      expect((await call('PUT', `/${id}/content`, reader.cookies, { expectedVersion: 1, reason: 'offensive', body: 'x' })).statusCode).toBe(403);
      expect((await call('PUT', `/${NOTHING}/content`, moderator.cookies, { expectedVersion: 1, reason: 'offensive', body: 'x' })).statusCode).toBe(404);
      expect((await call('PUT', `/${id}/content`, moderator.cookies, { expectedVersion: 1, reason: 'offensive', rating: 5 })).statusCode).toBe(400);
      expect((await call('PUT', `/${id}/content`, moderator.cookies, { expectedVersion: 1, reason: 'other', body: 'x' })).statusCode).toBe(400);
      expect((await call('PUT', `/${id}/content`, moderator.cookies, { expectedVersion: 9, reason: 'offensive', body: 'x' })).statusCode).toBe(409);
    });
  });

  describe('summaries (FR-026, FR-028)', () => {
    it('answers per writing channel, with the rejected distribution beside the approved one', async () => {
      await review({ status: 'approved', rating: 5, verified: true, verification_basis: 'order' });
      await review({ status: 'rejected', rating: 1, rejection_reason: 'spam' });
      await review({ status: 'rejected', rating: 1, rejection_reason: 'spam' });
      await review({ status: 'pending', rating: 3, status_changed_at: new Date('2026-12-02T00:00:00Z') });
      await insertReview(h, { productId: SEED_PRODUCT_101_ID, salesChannelId: channelB, author: author(), overrides: { status: 'approved', rating: 4 } });
      const res = await call('GET', `/summaries?productId=${SEED_PRODUCT_101_ID}`, reader.cookies);
      expect(res.statusCode, res.body).toBe(200);
      const summaries = productReviewAdminSummariesResponseSchema.parse(dataOf(res));
      const byChannel = Object.fromEntries(summaries.channels.map((channel) => [channel.salesChannelId, channel]));
      expect(byChannel[channelA]).toEqual({
        salesChannelId: channelA,
        reviewCount: 1,
        averageRating: 5,
        distribution: [0, 0, 0, 0, 1],
        verifiedCount: 1,
        pendingCount: 1,
        rejectedDistribution: [2, 0, 0, 0, 0],
        oldestPendingAt: '2026-12-02T00:00:00.000Z',
      });
      expect(byChannel[channelB]).toMatchObject({ reviewCount: 1, distribution: [0, 0, 0, 1, 0], pendingCount: 0, oldestPendingAt: null });
    });
  });

  describe('tenant reach (Principle XI) and the verifying order', () => {
    let orgA: string;
    let orgB: string;
    let repA: { cookies: Cookies; undo: () => void };
    let repBoth: { cookies: Cookies; undo: () => void };

    beforeAll(async () => {
      orgA = await seedCrmOrganization(h.em().fork(), `pr-a-${randomUUID().slice(0, 6)}`);
      orgB = await seedCrmOrganization(h.em().fork(), `pr-b-${randomUUID().slice(0, 6)}`);
      repA = await seedCrmSalesRep(h.em().fork(), [orgA], MODERATE);
      repBoth = await seedCrmSalesRep(h.em().fork(), [orgA, orgB], MODERATE);
    });

    afterAll(() => {
      repA?.undo();
      repBoth?.undo();
    });

    const inOrg = (organizationId: string, overrides: Record<string, unknown> = {}) =>
      insertReview(h, { productId: SEED_PRODUCT_101_ID, salesChannelId: channelA, author: { customerAccountId: randomUUID(), organizationId }, overrides: { status: 'approved', ...overrides } });

    it('a scoped administrator lists and opens their organisations’ reviews only; others and authorless ones are 404', async () => {
      const mine = await inOrg(orgA);
      const theirs = await inOrg(orgB);
      const authorless = await insertReview(h, { productId: SEED_PRODUCT_101_ID, salesChannelId: channelA, author: null, overrides: { status: 'approved', source: 'import' } });
      const listed = productReviewAdminListResponseSchema.parse(dataOf(await call('GET', '?status=all', repA.cookies))).reviews.map((row) => row.id);
      expect(listed).toContain(mine);
      expect(listed).not.toContain(theirs);
      expect(listed).not.toContain(authorless);
      for (const id of [theirs, authorless]) {
        for (const res of [await call('GET', `/${id}`, repA.cookies), await call('POST', `/${id}/approve`, repA.cookies, { expectedVersion: 1 }), await call('DELETE', `/${id}`, repA.cookies)]) {
          expect(res.statusCode).toBe(404);
          expect(errorOf(res)).toBe('PRODUCT_REVIEW_NOT_FOUND');
        }
      }
      const bulk = await call('POST', '/bulk-moderate', repA.cookies, { action: 'reject', reason: 'spam', ids: [read(mine), read(theirs)] });
      expect(productReviewBulkModerateResponseSchema.parse(dataOf(bulk))).toEqual({ succeeded: [mine], failed: [{ id: theirs, code: 'PRODUCT_REVIEW_NOT_FOUND' }] });
    });

    it('answers the verifying order only to an administrator who reaches it', async () => {
      const order = await insertPurchase(h, { customerAccountId: TEST_CUSTOMER_ID, organizationId: orgB, salesChannelId: channelA, productId: SEED_PRODUCT_101_ID });
      orders.push(order);
      const id = await inOrg(orgA, { verified: true, verification_basis: 'order', verified_order_id: order, verified_checked_at: new Date('2026-12-20T00:00:00Z') });
      const asRepA = productReviewAdminDetailSchema.parse(dataOf(await call('GET', `/${id}`, repA.cookies)));
      expect(asRepA).toMatchObject({ verification: 'order', verificationBasis: 'order', verifiedOrderId: null, verifiedCheckedAt: '2026-12-20T00:00:00.000Z' });
      const asBoth = productReviewAdminDetailSchema.parse(dataOf(await call('GET', `/${id}`, repBoth.cookies)));
      expect(asBoth.verifiedOrderId).toBe(order);
      const listed = productReviewAdminListResponseSchema.parse(dataOf(await call('GET', '?status=all', repA.cookies))).reviews.find((row) => row.id === id);
      expect(listed?.verifiedOrderId).toBeNull();
    });

    it('names the customer only to an administrator who may read customers, and never finds a review by that name', async () => {
      const id = await insertReview(h, { productId: SEED_PRODUCT_101_ID, salesChannelId: channelA, author: { customerAccountId: TEST_CUSTOMER_ID, organizationId: orgA }, overrides: { status: 'approved' } });
      const [account] = await h.em().getConnection().execute<Array<{ first_name: string; last_name: string }>>('select first_name, last_name from customer_accounts where id = ?', [TEST_CUSTOMER_ID]);
      const name = `${account!.first_name} ${account!.last_name}`.trim();
      const reader = await seedCrmAdmin(h.em().fork(), 'pr-customer-reader', [...MODERATE, 'customers:read']);
      try {
        const detail = async (cookies: Cookies) => (await call('GET', `/${id}`, cookies)).body;
        const listed = async (cookies: Cookies) => productReviewAdminListResponseSchema.parse(dataOf(await call('GET', '?status=all', cookies))).reviews.find((row) => row.id === id);
        expect(productReviewAdminDetailSchema.parse(JSON.parse(await detail(reader.cookies)).data).customerName).toBe(name);
        expect((await listed(reader.cookies))?.customerName).toBe(name);
        expect(productReviewAdminDetailSchema.parse(JSON.parse(await detail(moderator.cookies)).data).customerName).toBeNull();
        expect(await detail(moderator.cookies)).not.toContain(account!.last_name);
        expect((await listed(moderator.cookies))?.customerName).toBeNull();
        const answered = await call('PUT', `/${id}/reply`, moderator.cookies, { body: 'Thank you.' });
        expect(productReviewAdminRowSchema.parse(dataOf(answered)).customerName).toBeNull();
        for (const cookies of [reader.cookies, moderator.cookies]) {
          const found = productReviewAdminListResponseSchema.parse(dataOf(await call('GET', `?status=all&q=${encodeURIComponent(account!.last_name)}`, cookies)));
          expect(found.reviews.map((row) => row.id)).not.toContain(id);
        }
      } finally {
        reader.undo();
      }
    });

    it('tells a mark that was lost from one that was never given, and says nothing about the order', async () => {
      const order = await insertPurchase(h, { customerAccountId: TEST_CUSTOMER_ID, organizationId: orgA, salesChannelId: channelA, productId: SEED_PRODUCT_101_ID });
      orders.push(order);
      const checked = { verified: false, verification_basis: null, verified_checked_at: new Date('2026-12-21T00:00:00Z') };
      const lost = await inOrg(orgA, { ...checked, verified_order_id: order });
      const never = await inOrg(orgA, { ...checked, verified_order_id: null });
      const confirmed = await inOrg(orgA, { verified: true, verification_basis: 'order', verified_order_id: order });

      const unconfirmed = { verification: 'none', verificationBasis: null, verifiedOrderId: null, verifiedCheckedAt: '2026-12-21T00:00:00.000Z' };
      const detail = async (id: string) => productReviewAdminDetailSchema.parse(dataOf(await call('GET', `/${id}`, PR_ADMIN)));
      const lostAnswer = await call('GET', `/${lost}`, PR_ADMIN);
      expect(productReviewAdminDetailSchema.parse(dataOf(lostAnswer))).toMatchObject({ ...unconfirmed, verificationLost: true });
      expect(lostAnswer.body).not.toContain(order);
      expect(await detail(never)).toMatchObject({ ...unconfirmed, verificationLost: false });
      expect((await detail(confirmed)).verificationLost).toBe(false);

      const listed = productReviewAdminListResponseSchema.parse(dataOf(await call('GET', '?status=all', PR_ADMIN))).reviews;
      expect([lost, never, confirmed].map((id) => listed.find((row) => row.id === id)?.verificationLost)).toEqual([true, false, false]);
    });
  });
});
