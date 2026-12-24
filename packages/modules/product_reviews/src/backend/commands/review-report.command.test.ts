import { describe, expect, it, vi } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import type { CommandContext } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { ProductReviewReport } from '../entities/product-review-report.entity.js';
import { PRODUCT_REVIEW_AUDIT_KEYS } from './product-review-audit-state.js';
import { PRODUCT_REVIEW_REPORT_ACTION, reportReviewCommand, type ReportReviewInput } from './review-report.command.js';

/**
 * `specs/215-product-reviews/` T064 — `product_review.report` (User Story 5; FR-040, FR-041), over a
 * fake transactional `EntityManager`. Over Postgres, `report-route.contract.test.ts` in
 * `backend/test/contract/product_reviews/` holds the route's answers and two reports by one shopper at
 * the same moment.
 */

const REVIEW = 'a0000000-0000-4000-8000-000000000001';
const PRODUCT = 'c0000000-0000-4000-8000-000000000001';
const CHANNEL = 'd0000000-0000-4000-8000-000000000001';
const OTHER_CHANNEL = 'd0000000-0000-4000-8000-000000000002';
const AUTHOR_ACCOUNT = 'e0000000-0000-4000-8000-000000000001';
const REPORTER = { customerAccountId: 'e0000000-0000-4000-8000-000000000002', organizationId: 'f0000000-0000-4000-8000-000000000002' };
const NOW = new Date('2026-12-23T12:00:00.000Z');
/** Values that must never reach an audit entry: the two people and their organisation. */
const SENTINELS = [REPORTER.customerAccountId, REPORTER.organizationId, AUTHOR_ACCOUNT];

interface ReviewRow {
  id: string;
  product_id: string;
  sales_channel_id: string;
  language: string;
  status: string;
  customer_account_id: string | null;
  open_report_count: number;
}

interface FakeState {
  reviews: ReviewRow[];
  reports: ProductReviewReport[];
  sql: string[];
}

function row(overrides: Partial<ReviewRow> = {}): ReviewRow {
  return {
    id: REVIEW,
    product_id: PRODUCT,
    sales_channel_id: CHANNEL,
    language: 'pl-PL',
    status: 'approved',
    customer_account_id: AUTHOR_ACCOUNT,
    open_report_count: 1,
    ...overrides,
  };
}

function harness(reviews: ReviewRow[] = [row()], reports: ProductReviewReport[] = []) {
  const state: FakeState = { reviews, reports, sql: [] };
  const em = {
    execute: vi.fn(async (sql: string, params: unknown[] = []) => {
      state.sql.push(sql);
      // A copy, as a database answers: a later update does not reach a row already read.
      if (/from "product_reviews"/.test(sql)) return state.reviews.filter((review) => review.id === params[0]).map((review) => ({ ...review }));
      if (/from "product_review_reports"/.test(sql)) {
        return state.reports
          .filter((report) => report.productReviewId === params[0] && report.customerAccountId === params[1])
          .map((report) => ({ id: report.id }));
      }
      if (/update "product_reviews"/.test(sql)) {
        for (const review of state.reviews) if (review.id === params[0]) review.open_report_count += 1;
        return { affectedRows: 1 };
      }
      return [];
    }),
    create: vi.fn((_entity: unknown, data: Record<string, unknown>) => Object.assign(new ProductReviewReport(), data)),
    persist: vi.fn((report: ProductReviewReport) => {
      state.reports.push(report);
      return { flush: async () => undefined };
    }),
    flush: vi.fn(async () => undefined),
  };
  const ctx = { em, actor: { kind: 'customer' } } as unknown as CommandContext;
  return { state, em, ctx };
}

function input(overrides: Partial<ReportReviewInput> = {}): ReportReviewInput {
  return {
    reporter: REPORTER,
    reviewId: REVIEW,
    reason: 'offensive',
    channelIds: [CHANNEL],
    language: null,
    isAvailable: async () => true,
    now: NOW,
    ...overrides,
  };
}

async function refusal(promise: Promise<unknown>): Promise<HttpError> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(HttpError);
  return error as HttpError;
}

function expectNamesOnly(state: unknown) {
  for (const key of Object.keys((state as Record<string, unknown> | null) ?? {})) expect(PRODUCT_REVIEW_AUDIT_KEYS.has(key), key).toBe(true);
  expectNoAuditValues([{ before: null, after: (state as Record<string, unknown> | null) ?? null }], SENTINELS);
}

describe('product_review.report', () => {
  it('writes one open report attributed to the reporter and counts it on the review', async () => {
    const h = harness();
    const command = reportReviewCommand(input());
    expect(command).toMatchObject({ action: PRODUCT_REVIEW_REPORT_ACTION, objectType: 'product_review', objectId: REVIEW });
    const outcome = await command.run(h.ctx);
    expect(outcome.result).toEqual({ created: true });
    expect(h.state.reports).toHaveLength(1);
    expect(h.state.reports[0]).toMatchObject({
      productReviewId: REVIEW,
      customerAccountId: REPORTER.customerAccountId,
      organizationId: REPORTER.organizationId,
      reason: 'offensive',
      status: 'open',
      createdAt: NOW,
    });
    expect(h.state.reviews[0]!.open_report_count).toBe(2);
    expect(outcome.before).toMatchObject({ id: REVIEW, productId: PRODUCT, salesChannelId: CHANNEL, openReportCount: 1 });
    expect(outcome.after).toMatchObject({ id: REVIEW, productId: PRODUCT, salesChannelId: CHANNEL, openReportCount: 2, reportReason: 'offensive' });
    expectNamesOnly(outcome.before);
    expectNamesOnly(outcome.after);
    expect(command.event).toBeUndefined();
  });

  it('decides again under a row lock, by SQL: the review is another customer’s row', async () => {
    const h = harness();
    await reportReviewCommand(input()).run(h.ctx);
    const locked = h.state.sql.findIndex((sql) => /from "product_reviews"[\s\S]*for update/.test(sql));
    expect(locked).toBeGreaterThan(-1);
    expect(h.state.sql.slice(locked).some((sql) => /from "product_review_reports"/.test(sql))).toBe(true);
    // Never an advisory lock: a reporter takes only the row, so it forms no cycle with an author or an operator.
    expect(h.state.sql.filter((sql) => /advisory/.test(sql))).toEqual([]);
  });

  it('writes nothing and records nothing for a shopper who reported the review already', async () => {
    const earlier = Object.assign(new ProductReviewReport(), {
      productReviewId: REVIEW,
      customerAccountId: REPORTER.customerAccountId,
      organizationId: REPORTER.organizationId,
      reason: 'spam',
    });
    const h = harness([row()], [earlier]);
    const outcome = await reportReviewCommand(input({ reason: 'other' })).run(h.ctx);
    expect(outcome.result).toEqual({ created: false });
    expect(outcome.skipAudit).toBe(true);
    expect(h.state.reports).toEqual([earlier]);
    expect(h.state.reviews[0]!.open_report_count).toBe(1);
    expect(h.em.persist).not.toHaveBeenCalled();
    // A repeat is answered before the lock, so it never makes an operator or the author wait.
    expect(h.state.sql.some((sql) => /for update/.test(sql))).toBe(false);
    expect(h.state.sql.some((sql) => /update "product_reviews"/.test(sql))).toBe(false);
  });

  it('counts a repeat once even when the earlier report was dismissed: once per shopper and review', async () => {
    const dismissed = Object.assign(new ProductReviewReport(), {
      productReviewId: REVIEW,
      customerAccountId: REPORTER.customerAccountId,
      organizationId: REPORTER.organizationId,
      reason: 'spam',
      status: 'dismissed',
      resolvedAt: NOW,
    });
    const h = harness([row({ open_report_count: 0 })], [dismissed]);
    const outcome = await reportReviewCommand(input()).run(h.ctx);
    expect(outcome.result).toEqual({ created: false });
    expect(h.state.reviews[0]!.open_report_count).toBe(0);
  });

  it('refuses the author 422 PRODUCT_REVIEW_OWN_REVIEW and writes nothing', async () => {
    const h = harness([row({ customer_account_id: REPORTER.customerAccountId })]);
    const error = await refusal(reportReviewCommand(input()).run(h.ctx));
    expect([error.statusCode, error.code]).toEqual([422, ERROR_CODES.PRODUCT_REVIEW_OWN_REVIEW]);
    expect(h.state.reports).toEqual([]);
    expect(h.state.reviews[0]!.open_report_count).toBe(1);
  });

  it('answers a review the shopper cannot see on the request channel as a missing one', async () => {
    const cases: Array<[string, ReviewRow[], Partial<ReportReviewInput>]> = [
      ['missing', [], {}],
      ['pending', [row({ status: 'pending' })], {}],
      ['rejected', [row({ status: 'rejected' })], {}],
      ['written on a channel outside the pool', [row({ sales_channel_id: OTHER_CHANNEL })], {}],
      ['in another language under page_language', [row({ language: 'en-US' })], { language: 'pl' }],
      ['of a product unavailable to the shopper', [row()], { isAvailable: async () => false }],
      // Visibility is asked first: the author of a hidden review learns nothing either.
      ['the author’s own pending review', [row({ status: 'pending', customer_account_id: REPORTER.customerAccountId })], {}],
    ];
    for (const [name, reviews, overrides] of cases) {
      const h = harness(reviews);
      const error = await refusal(reportReviewCommand(input(overrides)).run(h.ctx));
      expect([error.statusCode, error.code], name).toEqual([404, ERROR_CODES.PRODUCT_REVIEW_NOT_FOUND]);
      expect(h.state.reports, name).toEqual([]);
    }
  });

  it('refuses a review that was rejected between the first read and the lock', async () => {
    const h = harness();
    const isAvailable = async () => {
      h.state.reviews[0]!.status = 'rejected';
      return true;
    };
    const error = await refusal(reportReviewCommand(input({ isAvailable })).run(h.ctx));
    expect([error.statusCode, error.code]).toEqual([404, ERROR_CODES.PRODUCT_REVIEW_NOT_FOUND]);
    expect(h.state.reports).toEqual([]);
  });

  it('shows a review in the page language under page_language, by primary subtag', async () => {
    const h = harness([row({ language: 'pl' })]);
    const outcome = await reportReviewCommand(input({ language: 'pl' })).run(h.ctx);
    expect(outcome.result).toEqual({ created: true });
  });

  it('asks whether the product is available with the review’s own product', async () => {
    const isAvailable = vi.fn(async () => true);
    await reportReviewCommand(input({ isAvailable })).run(harness().ctx);
    expect(isAvailable).toHaveBeenCalledWith(PRODUCT);
  });
});
