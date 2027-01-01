import { describe, expect, it, vi } from 'vitest';
import { PRODUCT_REVIEW_EVENTS, ProductReviewSubmittedEventV1Schema } from '@endora-commerce/contracts';
import type { CommandContext } from '@endora-commerce/platform/commands';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { ProductReview } from '../entities/product-review.entity.js';
import { ProductReviewAuthorWrite } from '../entities/product-review-author-write.entity.js';
import type { PurchaseVerification } from '../services/purchase-verification.service.js';
import { PRODUCT_REVIEW_AUDIT_KEYS } from './product-review-audit-state.js';
import {
  AUTHOR_WRITE_LIMIT,
  PRODUCT_REVIEW_DELETE_ACTION,
  PRODUCT_REVIEW_SUBMIT_ACTION,
  PRODUCT_REVIEW_UPDATE_ACTION,
  deleteReviewCommand,
  submitReviewCommand,
  updateReviewCommand,
  type ReviewWritePolicy,
} from './review-submission.command.js';

/**
 * `specs/215-product-reviews/` T039 — the author's three Commands, over a fake transactional
 * `EntityManager`. What Postgres decides — the per-account lock under concurrency, the unique index,
 * the summary recount — is held in `backend/test/integration/product_reviews/review-submission.test.ts`.
 */

const AUTHOR = { customerAccountId: 'a0000000-0000-4000-8000-000000000001', organizationId: 'b0000000-0000-4000-8000-000000000001' };
const PRODUCT = 'c0000000-0000-4000-8000-000000000001';
const CHANNEL = 'd0000000-0000-4000-8000-000000000001';
const ORDER = 'e0000000-0000-4000-8000-000000000001';
const NOW = new Date('2026-12-20T12:00:00.000Z');
/** Values that must never reach an audit entry. */
const SENTINELS = ['S215-TITLE', 'S215-BODY', 'S215-NAME', AUTHOR.customerAccountId, AUTHOR.organizationId, ORDER];

const EVENT_BASE = { eventId: expect.any(String), occurredAt: NOW.toISOString() };
const POLICY: ReviewWritePolicy = { submissionPolicy: 'signed_in', moderationMode: 'manual', blockedTerms: [] };
const VERIFIED: PurchaseVerification = { verified: true, verifiedOrderId: ORDER, returnsChecked: true };
const UNVERIFIED: PurchaseVerification = { verified: false, verifiedOrderId: null, returnsChecked: true };

interface FakeState {
  reviews: ProductReview[];
  writes: ProductReviewAuthorWrite[];
  sql: string[];
}

function fakeEm(state: FakeState) {
  const matches = (row: Record<string, unknown>, where: Record<string, unknown>) =>
    Object.entries(where).every(([key, value]) =>
      value && typeof value === 'object' && '$gt' in (value as object)
        ? (row[key] as Date) > (value as { $gt: Date }).$gt
        : row[key] === value,
    );
  const table = (entity: unknown) => (entity === ProductReview ? state.reviews : state.writes) as unknown as Record<string, unknown>[];
  return {
    execute: vi.fn(async (sql: string) => {
      state.sql.push(sql);
      return [];
    }),
    count: vi.fn(async (entity: unknown, where: Record<string, unknown>) => table(entity).filter((row) => matches(row, where)).length),
    findOne: vi.fn(async (entity: unknown, where: Record<string, unknown>, options?: { orderBy?: Record<string, string> }) => {
      const rows = table(entity).filter((row) => matches(row, where));
      if (options?.orderBy?.['at'] === 'asc') rows.sort((a, b) => (a['at'] as Date).getTime() - (b['at'] as Date).getTime());
      return rows[0] ?? null;
    }),
    create: vi.fn((entity: unknown, data: Record<string, unknown>) => {
      const row = Object.assign(entity === ProductReview ? new ProductReview() : new ProductReviewAuthorWrite(), data);
      return row;
    }),
    persist: vi.fn((row: unknown) => {
      if (row instanceof ProductReview && !state.reviews.includes(row)) state.reviews.push(row);
      if (row instanceof ProductReviewAuthorWrite) state.writes.push(row);
      return { flush: async () => undefined };
    }),
    remove: vi.fn((row: unknown) => {
      state.reviews = state.reviews.filter((review) => review !== row);
      return { flush: async () => undefined };
    }),
    flush: vi.fn(async () => undefined),
  };
}

function harness(initial: Partial<FakeState> = {}) {
  const state: FakeState = { reviews: [], writes: [], sql: [], ...initial };
  const em = fakeEm(state);
  const summaries = { recomputeProduct: vi.fn(async () => undefined) };
  const ctx = { em, actor: { kind: 'customer' } } as unknown as CommandContext;
  return { state, em, summaries, ctx };
}

const writesOf = (count: number, at = new Date(NOW.getTime() - 60_000)) =>
  Array.from({ length: count }, () => Object.assign(new ProductReviewAuthorWrite(), { customerAccountId: AUTHOR.customerAccountId, action: 'submit', at }));

function submission(overrides: { policy?: Partial<ReviewWritePolicy>; verification?: PurchaseVerification; title?: string | null } = {}) {
  const verify = vi.fn(async () => overrides.verification ?? UNVERIFIED);
  return {
    verify,
    input: (summaries: { recomputeProduct: () => Promise<void> }) => ({
      author: AUTHOR,
      productId: PRODUCT,
      salesChannelId: CHANNEL,
      language: 'pl-PL',
      rating: 4,
      title: overrides.title === undefined ? 'S215-TITLE' : overrides.title,
      body: 'S215-BODY',
      displayName: 'S215-NAME',
      policy: { ...POLICY, ...overrides.policy },
      verify,
      summaries,
      now: NOW,
    }),
  };
}

describe('product_review.submit', () => {
  it('stamps the attribution, channel, language and verification the server decided', async () => {
    const { ctx, state, summaries } = harness();
    const { input, verify } = submission({ verification: VERIFIED });
    const command = submitReviewCommand(input(summaries));
    expect(command.action).toBe(PRODUCT_REVIEW_SUBMIT_ACTION);
    const outcome = await command.run(ctx);
    expect(verify).toHaveBeenCalledWith(NOW);
    expect(state.reviews).toHaveLength(1);
    expect(state.reviews[0]).toMatchObject({
      productId: PRODUCT,
      salesChannelId: CHANNEL,
      language: 'pl-PL',
      customerAccountId: AUTHOR.customerAccountId,
      organizationId: AUTHOR.organizationId,
      rating: 4,
      status: 'pending',
      source: 'storefront',
      verified: true,
      verificationBasis: 'order',
      verifiedOrderId: ORDER,
      verifiedCheckedAt: NOW,
      verifiedReturnsChecked: true,
      authoredAt: NOW,
      version: 1,
    });
    expect(outcome.result).toBe(state.reviews[0]);
    expect(state.writes.map((write) => write.action)).toEqual(['submit']);
  });

  it('takes the per-account lock before counting', async () => {
    const { ctx, state, em, summaries } = harness();
    await submitReviewCommand(submission().input(summaries)).run(ctx);
    expect(state.sql[0]).toMatch(/pg_advisory_xact_lock/);
    expect(em.execute.mock.invocationCallOrder[0]).toBeLessThan(em.count.mock.invocationCallOrder[0]!);
  });

  it('an unverified purchase carries no basis', async () => {
    const { ctx, state, summaries } = harness();
    await submitReviewCommand(submission({ verification: { ...UNVERIFIED, returnsChecked: false } }).input(summaries)).run(ctx);
    expect(state.reviews[0]).toMatchObject({ verified: false, verificationBasis: null, verifiedOrderId: null, verifiedReturnsChecked: false });
  });

  it('refuses PRODUCT_REVIEW_PURCHASE_REQUIRED on a verified-buyers channel without a purchase', async () => {
    const { ctx, state, summaries } = harness();
    const run = submitReviewCommand(submission({ policy: { submissionPolicy: 'verified_buyers' } }).input(summaries)).run(ctx);
    await expect(run).rejects.toMatchObject({ statusCode: 422, code: 'PRODUCT_REVIEW_PURCHASE_REQUIRED' });
    expect(state.reviews).toEqual([]);
    expect(state.writes).toEqual([]);
  });

  it('refuses PRODUCT_REVIEW_ALREADY_EXISTS with the existing review’s id', async () => {
    const existing = Object.assign(new ProductReview(), { productId: PRODUCT, customerAccountId: AUTHOR.customerAccountId });
    const { ctx, summaries } = harness({ reviews: [existing] });
    await expect(submitReviewCommand(submission().input(summaries)).run(ctx)).rejects.toMatchObject({
      statusCode: 409,
      code: 'PRODUCT_REVIEW_ALREADY_EXISTS',
      details: { reviewId: existing.id },
    });
  });

  it(`refuses the ${AUTHOR_WRITE_LIMIT + 1}st write in a day with a Retry-After, and counts no older write`, async () => {
    expect(AUTHOR_WRITE_LIMIT).toBe(30);
    const old = writesOf(5, new Date(NOW.getTime() - 25 * 3_600_000));
    const recent = writesOf(AUTHOR_WRITE_LIMIT, new Date(NOW.getTime() - 3_600_000));
    const { ctx, summaries } = harness({ writes: [...old, ...recent] });
    const error = await submitReviewCommand(submission().input(summaries)).run(ctx).catch((e: unknown) => e);
    expect(error).toMatchObject({ statusCode: 429, code: 'PRODUCT_REVIEW_RATE_LIMITED' });
    // The oldest write in the window leaves it in 23 hours.
    expect((error as { headers: Record<string, string> }).headers['Retry-After']).toBe(String(23 * 3600));

    const fine = harness({ writes: [...old, ...writesOf(AUTHOR_WRITE_LIMIT - 1)] });
    await expect(submitReviewCommand(submission().input(fine.summaries)).run(fine.ctx)).resolves.toBeDefined();
  });

  it('holds a review with a link or a blocked term, whatever the mode', async () => {
    const { ctx, state, summaries } = harness();
    await submitReviewCommand(
      submission({ title: 'see www.example.com', verification: VERIFIED, policy: { moderationMode: 'auto_approve_all' } }).input(summaries),
    ).run(ctx);
    expect(state.reviews[0]!.status).toBe('pending');
    expect(summaries.recomputeProduct).not.toHaveBeenCalled();
  });

  it('an approved submit recounts the product in the same transaction', async () => {
    const { ctx, state, summaries } = harness();
    await submitReviewCommand(submission({ verification: VERIFIED, policy: { moderationMode: 'auto_approve_verified' } }).input(summaries)).run(ctx);
    expect(state.reviews[0]!.status).toBe('approved');
    expect(summaries.recomputeProduct).toHaveBeenCalledWith(ctx.em, PRODUCT);
  });

  it('records names only, and emits product_review.submitted.v1 with ids and codes', async () => {
    const { ctx, summaries } = harness();
    const command = submitReviewCommand(submission({ verification: VERIFIED }).input(summaries));
    const outcome = await command.run(ctx);
    expect(outcome.before).toBeNull();
    for (const key of Object.keys(outcome.after ?? {})) expect(PRODUCT_REVIEW_AUDIT_KEYS.has(key), key).toBe(true);
    expect(JSON.stringify(outcome.after)).not.toMatch(/"rating"/);
    expectNoAuditValues([{ before: outcome.before, after: outcome.after }], SENTINELS);
    const event = command.event!(outcome.result);
    expect(event).toEqual({
      eventName: PRODUCT_REVIEW_EVENTS.SUBMITTED,
      payload: { ...EVENT_BASE, reviewId: outcome.result.id, productId: PRODUCT, salesChannelId: CHANNEL, status: 'pending' },
    });
    expect(ProductReviewSubmittedEventV1Schema.parse(event!.payload)).toBeDefined();
  });
});

function ownReview(overrides: Partial<ProductReview> = {}): ProductReview {
  return Object.assign(new ProductReview(), {
    productId: PRODUCT,
    salesChannelId: CHANNEL,
    language: 'pl-PL',
    customerAccountId: AUTHOR.customerAccountId,
    organizationId: AUTHOR.organizationId,
    rating: 5,
    title: 'S215-TITLE',
    body: 'S215-BODY',
    displayName: 'S215-NAME',
    status: 'approved',
    verified: true,
    verificationBasis: 'order',
    verifiedOrderId: ORDER,
    version: 3,
    ...overrides,
  } satisfies Partial<ProductReview>);
}

describe('product_review.update', () => {
  const update = (review: ProductReview, summaries: { recomputeProduct: () => Promise<void> }, changes: Record<string, unknown>, verification = VERIFIED) => {
    const verify = vi.fn(async () => verification);
    const command = updateReviewCommand({
      author: AUTHOR,
      reviewId: review.id,
      expectedVersion: 3,
      changes,
      policy: POLICY,
      verify,
      summaries,
      now: NOW,
    });
    return { command, verify };
  };

  it('re-evaluates verification at the edit, returns an approved review to pending under manual, clears the redaction', async () => {
    const review = ownReview({ redactedAt: new Date(), redactedByAdminUserId: ORDER, redactionReason: 'offensive' });
    const { ctx, state, summaries } = harness({ reviews: [review] });
    const { command, verify } = update(review, summaries, { title: 'S215-NEW' }, UNVERIFIED);
    expect(command.action).toBe(PRODUCT_REVIEW_UPDATE_ACTION);
    const outcome = await command.run(ctx);
    expect(verify).toHaveBeenCalledWith(NOW, PRODUCT);
    expect(review).toMatchObject({
      title: 'S215-NEW',
      status: 'pending',
      verified: false,
      verificationBasis: null,
      verifiedOrderId: null,
      verifiedCheckedAt: NOW,
      authoredAt: NOW,
      redactedAt: null,
      redactedByAdminUserId: null,
      redactionReason: null,
      version: 4,
    });
    expect(state.writes.map((write) => write.action)).toEqual(['edit']);
    // It left the approved set, so the product is recounted.
    expect(summaries.recomputeProduct).toHaveBeenCalledWith(ctx.em, PRODUCT);
    expect(outcome.after).toMatchObject({ changedFields: ['title'], status: 'pending', previousStatus: 'approved' });
    expectNoAuditValues([{ before: outcome.before, after: outcome.after }], [...SENTINELS, 'S215-NEW']);
    expect(command.event!(outcome.result)).toEqual({
      eventName: PRODUCT_REVIEW_EVENTS.STATUS_CHANGED,
      payload: { ...EVENT_BASE, reviewId: review.id, productId: PRODUCT, salesChannelId: CHANNEL, from: 'approved', to: 'pending' },
    });
  });

  it('answers 404 for a review that is not the caller’s, and 409 for a stale version', async () => {
    const theirs = ownReview({ customerAccountId: 'f0000000-0000-4000-8000-000000000009' });
    const { ctx, summaries } = harness({ reviews: [theirs] });
    await expect(update(theirs, summaries, { rating: 1 }).command.run(ctx)).rejects.toMatchObject({
      statusCode: 404,
      code: 'PRODUCT_REVIEW_NOT_FOUND',
    });
    const mine = ownReview({ version: 7 });
    const second = harness({ reviews: [mine] });
    await expect(update(mine, second.summaries, { rating: 1 }).command.run(second.ctx)).rejects.toMatchObject({
      statusCode: 409,
      code: 'VERSION_CONFLICT',
    });
  });

  it('an edit that changes nothing writes nothing and is not counted', async () => {
    const review = ownReview();
    const { ctx, state, summaries } = harness({ reviews: [review] });
    const outcome = await update(review, summaries, { rating: 5, title: 'S215-TITLE' }).command.run(ctx);
    expect(outcome.skipAudit).toBe(true);
    expect(review.version).toBe(3);
    expect(state.writes).toEqual([]);
  });

  it('is counted against the shared cap', async () => {
    const review = ownReview();
    const { ctx, summaries } = harness({ reviews: [review], writes: writesOf(AUTHOR_WRITE_LIMIT) });
    await expect(update(review, summaries, { rating: 2 }).command.run(ctx)).rejects.toMatchObject({ statusCode: 429 });
  });
});

describe('product_review.delete', () => {
  const remove = (reviewId: string, summaries: { recomputeProduct: () => Promise<void> }) =>
    deleteReviewCommand({ author: AUTHOR, reviewId, summaries, now: NOW });

  it('removes the review, counts the write, recounts the product and emits the deletion', async () => {
    const review = ownReview();
    const { ctx, state, summaries } = harness({ reviews: [review] });
    const command = remove(review.id, summaries);
    expect(command.action).toBe(PRODUCT_REVIEW_DELETE_ACTION);
    const outcome = await command.run(ctx);
    expect(state.reviews).toEqual([]);
    expect(state.writes.map((write) => write.action)).toEqual(['delete']);
    expect(summaries.recomputeProduct).toHaveBeenCalledWith(ctx.em, PRODUCT);
    expect(outcome.after).toBeNull();
    expectNoAuditValues([{ before: outcome.before, after: outcome.after }], SENTINELS);
    expect(command.event!(outcome.result)).toEqual({
      eventName: PRODUCT_REVIEW_EVENTS.DELETED,
      payload: { ...EVENT_BASE, reviewId: review.id, productId: PRODUCT, salesChannelId: CHANNEL },
    });
  });

  it('answers 404 for another customer’s review, and is counted against the cap', async () => {
    const theirs = ownReview({ customerAccountId: 'f0000000-0000-4000-8000-000000000009' });
    const { ctx, summaries } = harness({ reviews: [theirs] });
    await expect(remove(theirs.id, summaries).run(ctx)).rejects.toMatchObject({ statusCode: 404 });
    const mine = ownReview();
    const capped = harness({ reviews: [mine], writes: writesOf(AUTHOR_WRITE_LIMIT) });
    await expect(remove(mine.id, capped.summaries).run(capped.ctx)).rejects.toMatchObject({ statusCode: 429 });
  });
});
