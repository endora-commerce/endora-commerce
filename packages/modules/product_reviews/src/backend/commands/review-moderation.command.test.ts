import { LockMode } from '@mikro-orm/postgresql';
import { describe, expect, it, vi } from 'vitest';
import { ERROR_CODES, PRODUCT_REVIEW_EVENTS, PRODUCT_REVIEW_EVENT_SCHEMAS } from '@endora-commerce/contracts';
import type { CommandContext, CommandEvent } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { ProductReview } from '../entities/product-review.entity.js';
import { PRODUCT_REVIEW_AUDIT_KEYS } from './product-review-audit-state.js';
import {
  PRODUCT_REVIEW_APPROVE_ACTION,
  PRODUCT_REVIEW_REJECT_ACTION,
  PRODUCT_REVIEW_REMOVE_ACTION,
  PRODUCT_REVIEW_REPLY_REMOVE_ACTION,
  PRODUCT_REVIEW_REPLY_SET_ACTION,
  PRODUCT_REVIEW_REPORTS_DISMISS_ACTION,
  approveReviewCommand,
  dismissReportsCommand,
  rejectReviewCommand,
  removeReplyCommand,
  removeReviewCommand,
  setReplyCommand,
} from './review-moderation.command.js';

/**
 * `specs/215-product-reviews/` T047 — the operator's Commands (contracts/admin-api.md, FR-021 – FR-024),
 * over a fake transactional `EntityManager`. What Postgres decides — the row lock under two operators,
 * an operator against the author, the tenant filter — is held in
 * `backend/test/integration/product_reviews/review-moderation.test.ts`.
 */

const REVIEW = 'a0000000-0000-4000-8000-000000000001';
const PRODUCT = 'c0000000-0000-4000-8000-000000000001';
const CHANNEL = 'd0000000-0000-4000-8000-000000000001';
const ACCOUNT = 'e0000000-0000-4000-8000-000000000001';
const ORGANIZATION = 'f0000000-0000-4000-8000-000000000001';
const OPERATOR = '90000000-0000-4000-8000-000000000001';
const NOW = new Date('2026-12-22T12:00:00.000Z');
const EARLIER = new Date('2026-12-01T12:00:00.000Z');
/** Values that must never reach an audit entry. */
const SENTINELS = ['S215-TITLE', 'S215-BODY', 'S215-NAME', 'S215-NOTE', 'S215-REPLY', 'S215-OLD-REPLY', ACCOUNT, ORGANIZATION];

function review(overrides: Partial<ProductReview> = {}): ProductReview {
  return Object.assign(new ProductReview(), {
    id: REVIEW,
    productId: PRODUCT,
    salesChannelId: CHANNEL,
    language: 'pl-PL',
    rating: 2,
    title: 'S215-TITLE',
    body: 'S215-BODY',
    displayName: 'S215-NAME',
    status: 'pending',
    source: 'storefront',
    customerAccountId: ACCOUNT,
    organizationId: ORGANIZATION,
    verified: false,
    openReportCount: 2,
    statusChangedAt: EARLIER,
    updatedAt: EARLIER,
    version: 4,
    ...overrides,
  });
}

interface Harness {
  ctx: CommandContext;
  rows: ProductReview[];
  sql: Array<{ sql: string; params: unknown[] }>;
  findOne: ReturnType<typeof vi.fn>;
  summaries: { recomputeProduct: ReturnType<typeof vi.fn<(em: unknown, productId: string) => Promise<void>>> };
  order: string[];
}

function harness(rows: ProductReview[] = [review()], reportsClosed = 2): Harness {
  const order: string[] = [];
  const sql: Harness['sql'] = [];
  const findOne = vi.fn(async (_entity: unknown, where: { id: string }) => {
    order.push('row-lock');
    return rows.find((row) => row.id === where.id) ?? null;
  });
  const execute = vi.fn(async (statement: string, params: unknown[]) => {
    sql.push({ sql: statement, params });
    return { affectedRows: reportsClosed };
  });
  const em = {
    findOne,
    getConnection: () => ({ execute }),
    getTransactionContext: () => 'tx',
    remove: vi.fn((row: ProductReview) => {
      rows.splice(rows.indexOf(row), 1);
      return { flush: async () => undefined };
    }),
    flush: vi.fn(async () => {
      order.push('flush');
    }),
  };
  const summaries = {
    recomputeProduct: vi.fn(async (_em: unknown, _productId: string) => {
      order.push('recount');
    }),
  };
  const ctx = {
    em,
    actor: { actorAdminUserId: OPERATOR, impersonatedCustomerAccountId: null },
  } as unknown as CommandContext;
  return { ctx, rows, sql, findOne, summaries, order };
}

async function refusal(promise: Promise<unknown>): Promise<HttpError> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(HttpError);
  return error as HttpError;
}

function expectEvent(event: CommandEvent | undefined, name: string, extra: Record<string, unknown> = {}) {
  expect(event?.eventName).toBe(name);
  const schema = PRODUCT_REVIEW_EVENT_SCHEMAS[name as keyof typeof PRODUCT_REVIEW_EVENT_SCHEMAS];
  expect(schema.parse(event?.payload)).toEqual({
    eventId: expect.any(String),
    occurredAt: NOW.toISOString(),
    reviewId: REVIEW,
    productId: PRODUCT,
    salesChannelId: CHANNEL,
    ...extra,
  });
}

function expectNamesOnly(state: Record<string, unknown> | null | undefined) {
  for (const key of Object.keys(state ?? {})) expect(PRODUCT_REVIEW_AUDIT_KEYS.has(key), key).toBe(true);
  expectNoAuditValues([{ before: null, after: state ?? null }], SENTINELS);
}

describe('every operator Command reads the review under a row lock, refreshed', () => {
  const commands = () => [
    approveReviewCommand({ reviewId: REVIEW, expectedVersion: 4, summaries: { recomputeProduct: vi.fn(async () => undefined) }, now: NOW }),
    rejectReviewCommand({ reviewId: REVIEW, expectedVersion: 4, reason: 'spam', summaries: { recomputeProduct: vi.fn(async () => undefined) }, now: NOW }),
    setReplyCommand({ reviewId: REVIEW, body: 'S215-REPLY', now: NOW }),
    removeReplyCommand({ reviewId: REVIEW, now: NOW }),
    dismissReportsCommand({ reviewId: REVIEW, now: NOW }),
    removeReviewCommand({ reviewId: REVIEW, summaries: { recomputeProduct: vi.fn(async () => undefined) }, now: NOW }),
  ];

  it('locks the row before comparing anything, and finds it by id only (the tenant filter decides reach)', async () => {
    for (const command of commands()) {
      const h = harness([review({ replyBody: 'S215-OLD-REPLY', repliedAt: EARLIER })]);
      await command.run(h.ctx);
      expect(h.findOne, command.action).toHaveBeenCalledWith(ProductReview, { id: REVIEW }, { lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true });
      expect(h.order[0], command.action).toBe('row-lock');
    }
  });

  it('answers a missing or out-of-reach review 404 PRODUCT_REVIEW_NOT_FOUND', async () => {
    for (const command of commands()) {
      const error = await refusal(command.run(harness([]).ctx));
      expect([error.statusCode, error.code], command.action).toEqual([404, ERROR_CODES.PRODUCT_REVIEW_NOT_FOUND]);
    }
  });

  it('takes no advisory lock before the row: the author takes the account lock first, so no cycle forms', async () => {
    for (const command of commands()) {
      const h = harness([review({ replyBody: 'S215-OLD-REPLY', repliedAt: EARLIER })]);
      await command.run(h.ctx);
      const beforeRow = h.sql.filter((entry) => /advisory/.test(entry.sql));
      expect(beforeRow, command.action).toEqual([]);
    }
  });
});

describe('product_review.approve', () => {
  it('approves a pending review, stamps the operator, bumps the version and recounts in the transaction', async () => {
    const h = harness();
    const command = approveReviewCommand({ reviewId: REVIEW, expectedVersion: 4, summaries: h.summaries, now: NOW });
    expect(command.action).toBe(PRODUCT_REVIEW_APPROVE_ACTION);
    const outcome = await command.run(h.ctx);
    expect(h.rows[0]).toMatchObject({
      status: 'approved',
      rejectionReason: null,
      moderatedByAdminUserId: OPERATOR,
      statusChangedAt: NOW,
      updatedAt: NOW,
      version: 5,
    });
    expect(h.summaries.recomputeProduct).toHaveBeenCalledWith(h.ctx.em, PRODUCT);
    expect(h.order).toEqual(['row-lock', 'flush', 'recount']);
    expect(outcome.after).toMatchObject({ status: 'approved', previousStatus: 'pending', version: 5 });
    expectNamesOnly(outcome.before as Record<string, unknown>);
    expectNamesOnly(outcome.after as Record<string, unknown>);
    expectEvent(command.event?.(outcome.result), PRODUCT_REVIEW_EVENTS.STATUS_CHANGED, { from: 'pending', to: 'approved' });
  });

  it('approves a rejected review, the correction FR-023 names, and clears the rejection', async () => {
    const h = harness([review({ status: 'rejected', rejectionReason: 'spam', internalNote: 'S215-NOTE' })]);
    const outcome = await approveReviewCommand({ reviewId: REVIEW, expectedVersion: 4, summaries: h.summaries, now: NOW }).run(h.ctx);
    expect(h.rows[0]).toMatchObject({ status: 'approved', rejectionReason: null });
    expectNamesOnly(outcome.after as Record<string, unknown>);
  });

  it('answers an approved review as it is, records nothing and emits nothing, whatever version is named', async () => {
    const h = harness([review({ status: 'approved' })]);
    const command = approveReviewCommand({ reviewId: REVIEW, expectedVersion: 1, summaries: h.summaries, now: NOW });
    const outcome = await command.run(h.ctx);
    expect(outcome).toEqual({ result: h.rows[0], skipAudit: true });
    expect(h.rows[0]?.version).toBe(4);
    expect(h.summaries.recomputeProduct).not.toHaveBeenCalled();
    expect(command.event?.(outcome.result)).toBeUndefined();
  });

  it('refuses a stale version with 409 VERSION_CONFLICT and the current one', async () => {
    const h = harness();
    const error = await refusal(approveReviewCommand({ reviewId: REVIEW, expectedVersion: 3, summaries: h.summaries, now: NOW }).run(h.ctx));
    expect([error.statusCode, error.code, error.details]).toEqual([409, ERROR_CODES.VERSION_CONFLICT, { currentVersion: 4 }]);
    expect(h.rows[0]?.status).toBe('pending');
  });

  it('compares no version when none is named (one bulk id)', async () => {
    const h = harness();
    await approveReviewCommand({ reviewId: REVIEW, summaries: h.summaries, now: NOW }).run(h.ctx);
    expect(h.rows[0]?.status).toBe('approved');
  });
});

describe('product_review.reject', () => {
  it('rejects with a reason, keeps the note off the audit, closes the open reports and zeroes the count', async () => {
    const h = harness([review({ status: 'approved' })]);
    const command = rejectReviewCommand({
      reviewId: REVIEW,
      expectedVersion: 4,
      reason: 'offensive',
      internalNote: 'S215-NOTE',
      summaries: h.summaries,
      now: NOW,
    });
    expect(command.action).toBe(PRODUCT_REVIEW_REJECT_ACTION);
    const outcome = await command.run(h.ctx);
    expect(h.rows[0]).toMatchObject({
      status: 'rejected',
      rejectionReason: 'offensive',
      internalNote: 'S215-NOTE',
      moderatedByAdminUserId: OPERATOR,
      openReportCount: 0,
      statusChangedAt: NOW,
      version: 5,
    });
    const closing = h.sql.find((entry) => /update "product_review_reports"/.test(entry.sql));
    expect(closing?.sql).toMatch(/"status" = 'closed'/);
    expect(closing?.sql).toMatch(/where "product_review_id" = \? and "status" = 'open'/);
    expect(closing?.params).toEqual([NOW, OPERATOR, REVIEW]);
    // The approved set changed: the review left it.
    expect(h.summaries.recomputeProduct).toHaveBeenCalledWith(h.ctx.em, PRODUCT);
    expect(outcome.after).toMatchObject({ status: 'rejected', previousStatus: 'approved', rejectionReason: 'offensive', reports: 2, openReportCount: 0 });
    expect((outcome.after as { changedFields: string[] }).changedFields).toEqual(['internalNote']);
    expectNamesOnly(outcome.before as Record<string, unknown>);
    expectNamesOnly(outcome.after as Record<string, unknown>);
    expectEvent(command.event?.(outcome.result), PRODUCT_REVIEW_EVENTS.STATUS_CHANGED, { from: 'approved', to: 'rejected' });
  });

  it('a pending review leaving the queue changes no approved set, so nothing is recounted', async () => {
    const h = harness();
    await rejectReviewCommand({ reviewId: REVIEW, expectedVersion: 4, reason: 'spam', summaries: h.summaries, now: NOW }).run(h.ctx);
    expect(h.rows[0]?.status).toBe('rejected');
    expect(h.summaries.recomputeProduct).not.toHaveBeenCalled();
  });

  it('refuses `other` without a note with 422 PRODUCT_REVIEW_REJECTION_NOTE_REQUIRED, before reading anything', async () => {
    for (const internalNote of [undefined, '', '   ']) {
      const h = harness();
      const error = await refusal(
        rejectReviewCommand({ reviewId: REVIEW, expectedVersion: 4, reason: 'other', internalNote, summaries: h.summaries, now: NOW }).run(h.ctx),
      );
      expect([error.statusCode, error.code]).toEqual([422, ERROR_CODES.PRODUCT_REVIEW_REJECTION_NOTE_REQUIRED]);
      expect(h.findOne).not.toHaveBeenCalled();
    }
  });

  it('refuses rejecting a rejected review with 422 PRODUCT_REVIEW_INVALID_TRANSITION', async () => {
    const h = harness([review({ status: 'rejected', rejectionReason: 'spam' })]);
    const error = await refusal(rejectReviewCommand({ reviewId: REVIEW, expectedVersion: 4, reason: 'offensive', summaries: h.summaries, now: NOW }).run(h.ctx));
    expect([error.statusCode, error.code]).toEqual([422, ERROR_CODES.PRODUCT_REVIEW_INVALID_TRANSITION]);
    expect(h.rows[0]?.rejectionReason).toBe('spam');
  });

  it('refuses a stale version before it closes anything', async () => {
    const h = harness();
    const error = await refusal(rejectReviewCommand({ reviewId: REVIEW, expectedVersion: 9, reason: 'spam', summaries: h.summaries, now: NOW }).run(h.ctx));
    expect(error.code).toBe(ERROR_CODES.VERSION_CONFLICT);
    expect(h.sql).toEqual([]);
  });
});

describe('product_review.reply_set and product_review.reply_remove', () => {
  it('sets the one reply, stamps who and when, names only that it changed, and emits nothing', async () => {
    const h = harness([review({ status: 'approved' })]);
    const command = setReplyCommand({ reviewId: REVIEW, body: 'S215-REPLY', now: NOW });
    expect(command.action).toBe(PRODUCT_REVIEW_REPLY_SET_ACTION);
    const outcome = await command.run(h.ctx);
    expect(h.rows[0]).toMatchObject({ replyBody: 'S215-REPLY', replyAdminUserId: OPERATOR, repliedAt: NOW, replyUpdatedAt: NOW, version: 5 });
    expect((outcome.after as { changedFields: string[] }).changedFields).toEqual(['reply']);
    expectNamesOnly(outcome.after as Record<string, unknown>);
    expect(command.event).toBeUndefined();
    expect(h.summaries.recomputeProduct).not.toHaveBeenCalled();
  });

  it('an edit keeps the first reply date and moves the update date', async () => {
    const h = harness([review({ replyBody: 'S215-OLD-REPLY', repliedAt: EARLIER, replyUpdatedAt: EARLIER })]);
    const outcome = await setReplyCommand({ reviewId: REVIEW, body: 'S215-REPLY', now: NOW }).run(h.ctx);
    expect(h.rows[0]).toMatchObject({ replyBody: 'S215-REPLY', repliedAt: EARLIER, replyUpdatedAt: NOW });
    expectNamesOnly(outcome.before as Record<string, unknown>);
  });

  it('the same reply again is no write', async () => {
    const h = harness([review({ replyBody: 'S215-REPLY', repliedAt: EARLIER })]);
    expect(await setReplyCommand({ reviewId: REVIEW, body: 'S215-REPLY', now: NOW }).run(h.ctx)).toEqual({ result: h.rows[0], skipAudit: true });
    expect(h.rows[0]?.version).toBe(4);
  });

  it('removes the reply, and removing none is no write', async () => {
    const h = harness([review({ replyBody: 'S215-OLD-REPLY', replyAdminUserId: OPERATOR, repliedAt: EARLIER, replyUpdatedAt: EARLIER })]);
    const command = removeReplyCommand({ reviewId: REVIEW, now: NOW });
    expect(command.action).toBe(PRODUCT_REVIEW_REPLY_REMOVE_ACTION);
    const outcome = await command.run(h.ctx);
    expect(h.rows[0]).toMatchObject({ replyBody: null, replyAdminUserId: null, repliedAt: null, replyUpdatedAt: null, version: 5 });
    expect((outcome.after as { changedFields: string[] }).changedFields).toEqual(['reply']);
    expectNamesOnly(outcome.after as Record<string, unknown>);

    const none = harness();
    expect(await removeReplyCommand({ reviewId: REVIEW, now: NOW }).run(none.ctx)).toEqual({ result: none.rows[0], skipAudit: true });
  });
});

describe('product_review.reports_dismiss', () => {
  it('dismisses the open reports, zeroes the count and records how many', async () => {
    const h = harness();
    const command = dismissReportsCommand({ reviewId: REVIEW, now: NOW });
    expect(command.action).toBe(PRODUCT_REVIEW_REPORTS_DISMISS_ACTION);
    const outcome = await command.run(h.ctx);
    const dismissing = h.sql.find((entry) => /update "product_review_reports"/.test(entry.sql));
    expect(dismissing?.sql).toMatch(/"status" = 'dismissed'/);
    expect(dismissing?.params).toEqual([NOW, OPERATOR, REVIEW]);
    expect(h.rows[0]).toMatchObject({ openReportCount: 0, version: 5 });
    expect(outcome.after).toMatchObject({ reports: 2, openReportCount: 0 });
    expectNamesOnly(outcome.after as Record<string, unknown>);
    expect(command.event).toBeUndefined();
  });

  it('a review without an open report is no write', async () => {
    const h = harness([review({ openReportCount: 0 })], 0);
    expect(await dismissReportsCommand({ reviewId: REVIEW, now: NOW }).run(h.ctx)).toEqual({ result: h.rows[0], skipAudit: true });
  });
});

describe('product_review.remove', () => {
  it('deletes for good, recounts an approved review and emits deleted', async () => {
    const h = harness([review({ status: 'approved' })]);
    const command = removeReviewCommand({ reviewId: REVIEW, summaries: h.summaries, now: NOW });
    expect(command.action).toBe(PRODUCT_REVIEW_REMOVE_ACTION);
    const outcome = await command.run(h.ctx);
    expect(h.rows).toEqual([]);
    expect(h.summaries.recomputeProduct).toHaveBeenCalledWith(h.ctx.em, PRODUCT);
    expect(outcome.after).toBeNull();
    expectNamesOnly(outcome.before as Record<string, unknown>);
    expectEvent(command.event?.(outcome.result), PRODUCT_REVIEW_EVENTS.DELETED);
  });

  it('a pending review leaves no approved set to recount', async () => {
    const h = harness();
    await removeReviewCommand({ reviewId: REVIEW, summaries: h.summaries, now: NOW }).run(h.ctx);
    expect(h.summaries.recomputeProduct).not.toHaveBeenCalled();
  });
});
