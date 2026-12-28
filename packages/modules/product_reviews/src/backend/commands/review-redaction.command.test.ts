import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LockMode } from '@mikro-orm/postgresql';
import { describe, expect, it, vi } from 'vitest';
import { ERROR_CODES, PRODUCT_REVIEW_EVENTS, ProductReviewRedactedEventV1Schema, productReviewRedactInputSchema } from '@endora-commerce/contracts';
import { CommandBus, type CommandContext } from '@endora-commerce/platform/commands';
import type { AuditPort, RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { HttpError } from '@endora-commerce/platform/http';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { ProductReview } from '../entities/product-review.entity.js';
import { entities } from '../index.js';
import { PRODUCT_REVIEW_AUDIT_KEYS } from './product-review-audit-state.js';
import { PRODUCT_REVIEW_REDACT_ACTION, redactReviewCommand } from './review-redaction.command.js';
import { updateReviewCommand } from './review-submission.command.js';

/**
 * `specs/215-product-reviews/` T047a — `product_review.redact` (FR-027, owner ruling OQ-2, research
 * R-15). The original text survives nowhere: not on the row, not in the audit entry, not in the event,
 * not in a log line, and the module has no table that could hold it.
 */

const REVIEW = 'a0000000-0000-4000-8000-000000000001';
const PRODUCT = 'c0000000-0000-4000-8000-000000000001';
const CHANNEL = 'd0000000-0000-4000-8000-000000000001';
const ACCOUNT = 'e0000000-0000-4000-8000-000000000001';
const ORGANIZATION = 'f0000000-0000-4000-8000-000000000001';
const OPERATOR = '90000000-0000-4000-8000-000000000001';
const NOW = new Date('2026-12-22T12:00:00.000Z');
const ORIGINAL = 'S215-PHONE-600100200';
const SENTINELS = [ORIGINAL, 'S215-ORIGINAL-TITLE', 'S215-ORIGINAL-NAME', 'S215-NEW-BODY', 'S215-NEW-NAME', 'S215-NOTE'];

function review(overrides: Partial<ProductReview> = {}): ProductReview {
  return Object.assign(new ProductReview(), {
    id: REVIEW,
    productId: PRODUCT,
    salesChannelId: CHANNEL,
    language: 'pl-PL',
    rating: 1,
    title: 'S215-ORIGINAL-TITLE',
    body: `Call me on ${ORIGINAL}`,
    displayName: 'S215-ORIGINAL-NAME',
    status: 'approved',
    source: 'storefront',
    customerAccountId: ACCOUNT,
    organizationId: ORGANIZATION,
    verified: true,
    verificationBasis: 'order',
    openReportCount: 0,
    version: 3,
    ...overrides,
  });
}

function harness(rows: ProductReview[] = [review()]) {
  const findOne = vi.fn(async (_entity: unknown, where: { id: string }) => rows.find((row) => row.id === where.id) ?? null);
  const em = {
    findOne,
    flush: vi.fn(async () => undefined),
    execute: vi.fn(async () => []),
    count: vi.fn(async () => 0),
    create: vi.fn((_entity: unknown, data: object) => data),
    persist: vi.fn(() => ({ flush: async () => undefined })),
  };
  const summaries = { recomputeProduct: vi.fn(async () => undefined) };
  const ctx = { em, actor: { actorAdminUserId: OPERATOR, impersonatedCustomerAccountId: null } } as unknown as CommandContext;
  return { rows, findOne, summaries, ctx, em };
}

const redact = (summaries: { recomputeProduct: () => Promise<void> }, input: Partial<Parameters<typeof redactReviewCommand>[0]> = {}) =>
  redactReviewCommand({
    reviewId: REVIEW,
    expectedVersion: 3,
    reason: 'personal_data',
    changes: { body: 'Call me on [removed]' },
    summaries,
    now: NOW,
    ...input,
  });

describe('product_review.redact', () => {
  it('replaces the named texts, marks the redaction, and leaves rating, status and verification alone', async () => {
    const h = harness();
    const command = redact(h.summaries, { changes: { body: 'S215-NEW-BODY', displayName: null } });
    expect(command.action).toBe(PRODUCT_REVIEW_REDACT_ACTION);
    await command.run(h.ctx);
    expect(h.findOne).toHaveBeenCalledWith(ProductReview, { id: REVIEW }, { lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true });
    expect(h.rows[0]).toMatchObject({
      title: 'S215-ORIGINAL-TITLE',
      body: 'S215-NEW-BODY',
      displayName: null,
      rating: 1,
      status: 'approved',
      verified: true,
      verificationBasis: 'order',
      redactedAt: NOW,
      redactedByAdminUserId: OPERATOR,
      redactionReason: 'personal_data',
      updatedAt: NOW,
      version: 4,
    });
  });

  it('works on an authorless review: an imported one and an anonymised one', async () => {
    for (const authorless of [review({ customerAccountId: null, source: 'import' }), review({ customerAccountId: null })]) {
      const h = harness([authorless]);
      await redact(h.summaries).run(h.ctx);
      expect(h.rows[0]?.redactionReason).toBe('personal_data');
    }
  });

  it('recounts the summary of an approved review, whose text count may have moved', async () => {
    const h = harness();
    await redact(h.summaries, { changes: { title: null, body: null } }).run(h.ctx);
    expect(h.rows[0]).toMatchObject({ title: null, body: null });
    expect(h.summaries.recomputeProduct).toHaveBeenCalledWith(h.ctx.em, PRODUCT);

    const pending = harness([review({ status: 'pending' })]);
    await redact(pending.summaries).run(pending.ctx);
    expect(pending.summaries.recomputeProduct).not.toHaveBeenCalled();
  });

  it('keeps a note with `other`, on the review only', async () => {
    const h = harness();
    const outcome = await redact(h.summaries, { reason: 'other', internalNote: 'S215-NOTE' }).run(h.ctx);
    expect(h.rows[0]?.internalNote).toBe('S215-NOTE');
    expect((outcome.after as { changedFields: string[] }).changedFields).toEqual(['body', 'internalNote']);
  });

  it('refuses `other` without a note, and a rating, in its request schema', () => {
    expect(productReviewRedactInputSchema.safeParse({ expectedVersion: 3, reason: 'other', body: 'x' }).success).toBe(false);
    expect(productReviewRedactInputSchema.safeParse({ expectedVersion: 3, reason: 'personal_data', body: 'x', rating: 5 }).success).toBe(false);
  });

  it('refuses a stale version with 409 and changes nothing', async () => {
    const h = harness();
    const error = await redact(h.summaries, { expectedVersion: 2 }).run(h.ctx).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(HttpError);
    expect([(error as HttpError).statusCode, (error as HttpError).code]).toEqual([409, ERROR_CODES.VERSION_CONFLICT]);
    expect(h.rows[0]?.body).toContain(ORIGINAL);
  });

  it('answers 404 for a missing or unreached review', async () => {
    const error = await redact(harness([]).summaries).run(harness([]).ctx).catch((caught: unknown) => caught);
    expect((error as HttpError).code).toBe(ERROR_CODES.PRODUCT_REVIEW_NOT_FOUND);
  });

  it('a request that changes nothing is no write', async () => {
    const h = harness([review({ body: 'Call me on [removed]' })]);
    const command = redact(h.summaries);
    const outcome = await command.run(h.ctx);
    expect(outcome).toEqual({ result: h.rows[0], skipAudit: true });
    expect(command.event?.(outcome.result)).toBeUndefined();
  });

  it('emits product_review.redacted.v1, holding ids only', async () => {
    const h = harness();
    const command = redact(h.summaries);
    const outcome = await command.run(h.ctx);
    const event = command.event?.(outcome.result);
    expect(event?.eventName).toBe(PRODUCT_REVIEW_EVENTS.REDACTED);
    expect(ProductReviewRedactedEventV1Schema.parse(event?.payload)).toEqual({
      eventId: expect.any(String),
      occurredAt: NOW.toISOString(),
      reviewId: REVIEW,
      productId: PRODUCT,
      salesChannelId: CHANNEL,
    });
    expect(JSON.stringify(event)).not.toContain(ORIGINAL);
  });

  it('an author edit afterwards clears the redaction marker', async () => {
    const h = harness();
    await redact(h.summaries).run(h.ctx);
    expect(h.rows[0]?.redactedAt).toEqual(NOW);
    await updateReviewCommand({
      author: { customerAccountId: ACCOUNT, organizationId: ORGANIZATION },
      reviewId: REVIEW,
      expectedVersion: 4,
      changes: { body: 'My own words again' },
      policy: { submissionPolicy: 'signed_in', moderationMode: 'auto_approve_all', blockedTerms: [] },
      verify: async () => ({ verified: true, verifiedOrderId: null, returnsChecked: true }),
      summaries: h.summaries,
      now: NOW,
    }).run(h.ctx);
    expect(h.rows[0]).toMatchObject({ redactedAt: null, redactedByAdminUserId: null, redactionReason: null });
  });
});

describe('the redaction audit entry, asserted both ways (FR-027)', () => {
  /** Runs the Command through the real bus, with a recording audit port, capturing every console line. */
  async function throughTheBus(changes: Parameters<typeof redactReviewCommand>[0]['changes']) {
    const h = harness();
    const entries: RecordAuditInput[] = [];
    const emitted: unknown[] = [];
    const em = { ...h.em, transactional: async <T>(fn: (tx: unknown) => Promise<T>) => fn(em), fork: () => em };
    const audit = {
      recordWithin: (_em: unknown, input: RecordAuditInput) => {
        entries.push(structuredClone(input));
        return {} as never;
      },
    } as unknown as AuditPort;
    const events = { run: async <T>(fn: () => Promise<T>) => fn(), emit: (name: string, payload: unknown) => void emitted.push({ name, payload }) };
    const bus = new CommandBus({ em } as never, audit, events as never);
    const logs: unknown[] = [];
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logs.push(args)),
    );
    try {
      await withSystemScopeActingFor(OPERATOR, 'product_reviews redaction test', () =>
        bus.run(redactReviewCommand({ reviewId: REVIEW, expectedVersion: 3, reason: 'other', internalNote: 'S215-NOTE', changes, summaries: h.summaries, now: NOW })),
      );
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    return { entries, logs, emitted, row: h.rows[0] };
  }

  it('records who, when, why and which fields — and none of the five values', async () => {
    const { entries, logs, emitted, row } = await throughTheBus({ title: null, body: 'S215-NEW-BODY', displayName: 'S215-NEW-NAME' });
    expect(entries).toHaveLength(1);
    const entry = entries[0] as RecordAuditInput & { stateBefore: Record<string, unknown>; stateAfter: Record<string, unknown> };
    expect(entry.action).toBe(PRODUCT_REVIEW_REDACT_ACTION);
    expect(entry.actorAdminUserId).toBe(OPERATOR);
    expect(entry.objectId).toBe(REVIEW);
    expect(entry.stateAfter).toMatchObject({
      id: REVIEW,
      redactedAt: NOW.toISOString(),
      redactionReason: 'other',
      changedFields: ['body', 'displayName', 'internalNote', 'title'],
    });
    for (const state of [entry.stateBefore, entry.stateAfter]) {
      for (const key of Object.keys(state)) expect(PRODUCT_REVIEW_AUDIT_KEYS.has(key), key).toBe(true);
    }
    expectNoAuditValues([{ before: entry.stateBefore, after: entry.stateAfter }], SENTINELS);
    // The original survives nowhere: not in the event, not in a log line, not on the row.
    expect(JSON.stringify(emitted)).not.toContain(ORIGINAL);
    expect(JSON.stringify(logs)).not.toContain(ORIGINAL);
    expect(JSON.stringify(row)).not.toContain(ORIGINAL);
  });
});

describe('no store could keep what a redaction removes (research R-15)', () => {
  it('the module maps five tables, none of them a history or a value store', () => {
    expect(entities.map((entity) => entity.name).sort()).toEqual([
      'ProductReview',
      'ProductReviewAuthorWrite',
      'ProductReviewRatingSummary',
      'ProductReviewReport',
      'ProductReviewRequest',
    ]);
    const files = readdirSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'entities'));
    expect(files.filter((file) => /history|revision|version|snapshot|original/i.test(file))).toEqual([]);
  });
});
