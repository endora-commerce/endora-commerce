import { LockMode } from '@mikro-orm/postgresql';
import { describe, expect, it, vi } from 'vitest';
import { PRODUCT_REVIEW_EVENTS, PRODUCT_REVIEW_EVENT_SCHEMAS } from '@endora-commerce/contracts';
import type { CommandContext } from '@endora-commerce/platform/commands';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { ProductReview } from '../entities/product-review.entity.js';
import type { PurchaseVerification } from '../services/purchase-verification.service.js';
import { PRODUCT_REVIEW_AUDIT_KEYS } from './product-review-audit-state.js';
import { PRODUCT_REVIEW_REVERIFY_ACTION, reverifyReviewCommand } from './review-reverify.command.js';

/** `specs/215-product-reviews/` T047b — the write of a re-check, over a fake transactional `EntityManager`. */

const REVIEW = 'a0000000-0000-4000-8000-000000000001';
const PRODUCT = 'c0000000-0000-4000-8000-000000000001';
const CHANNEL = 'd0000000-0000-4000-8000-000000000001';
const ACCOUNT = 'e0000000-0000-4000-8000-000000000001';
const ORGANIZATION = 'f0000000-0000-4000-8000-000000000001';
const ORDER = '90000000-0000-4000-8000-000000000001';
const OTHER = '90000000-0000-4000-8000-000000000002';
const NOW = new Date('2026-12-22T12:00:00.000Z');
const EARLIER = new Date('2026-12-01T12:00:00.000Z');
const GONE: PurchaseVerification = { verified: false, verifiedOrderId: null, returnsChecked: true };
const good = (verifiedOrderId: string): PurchaseVerification => ({ verified: true, verifiedOrderId, returnsChecked: true });

function harness(overrides: Partial<ProductReview> = {}, present = true) {
  const row = Object.assign(new ProductReview(), {
    id: REVIEW,
    productId: PRODUCT,
    salesChannelId: CHANNEL,
    language: 'pl-PL',
    rating: 2,
    title: 'S215-TITLE',
    status: 'approved',
    source: 'storefront',
    customerAccountId: ACCOUNT,
    organizationId: ORGANIZATION,
    verified: true,
    verificationBasis: 'order',
    verifiedOrderId: ORDER,
    verifiedCheckedAt: EARLIER,
    updatedAt: EARLIER,
    version: 4,
    ...overrides,
  });
  const steps: string[] = [];
  const findOne = vi.fn(async (..._args: unknown[]) => {
    steps.push('row');
    return present ? row : null;
  });
  const execute = vi.fn(async (sql: string, _params: unknown[]) => {
    steps.push(sql.includes('pg_advisory_xact_lock') ? 'author' : 'touch');
    return [];
  });
  const em = { findOne, execute, flush: vi.fn(async () => void steps.push('flush')) };
  const summaries = { recomputeProduct: vi.fn(async (_em: unknown, _id: string) => void steps.push('summary')) };
  const ctx = { em, actor: { actorAdminUserId: null, impersonatedCustomerAccountId: null } } as unknown as CommandContext;
  const command = (decision: PurchaseVerification, basis: Partial<{ version: number; verifiedOrderId: string | null; customerAccountId: string }> = {}) =>
    reverifyReviewCommand({
      basis: { id: REVIEW, version: 4, verifiedOrderId: ORDER, customerAccountId: ACCOUNT, ...basis },
      decision,
      summaries,
      now: NOW,
    });
  return { row, ctx, steps, findOne, execute, summaries, command };
}

describe('product_review.reverify', () => {
  it('locks the author, then the row, then the summary', async () => {
    const { command, ctx, steps, findOne } = harness();
    await command(GONE).run(ctx);
    expect(steps).toEqual(['author', 'row', 'flush', 'summary']);
    expect(findOne.mock.calls[0]?.[2]).toEqual({ lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true });
  });

  it('a dropped badge keeps the order that earned it, moves the version, and leaves the status and the text', async () => {
    const { command, ctx, row, summaries } = harness();
    const drop = command(GONE);
    const outcome = await drop.run(ctx);
    expect(outcome.result).toMatchObject({ outcome: 'changed' });
    expect(row).toMatchObject({ verified: false, verificationBasis: null, verifiedOrderId: ORDER, verifiedCheckedAt: NOW, version: 5, status: 'approved', title: 'S215-TITLE' });
    expect(summaries.recomputeProduct).toHaveBeenCalledWith(ctx.em, PRODUCT);
    expect(drop.action).toBe(PRODUCT_REVIEW_REVERIFY_ACTION);
    const event = drop.event as (result: typeof outcome.result) => { eventName: string; payload: unknown } | undefined;
    const emitted = event(outcome.result)!;
    expect(emitted.eventName).toBe(PRODUCT_REVIEW_EVENTS.VERIFICATION_CHANGED);
    expect(PRODUCT_REVIEW_EVENT_SCHEMAS[PRODUCT_REVIEW_EVENTS.VERIFICATION_CHANGED].parse(emitted.payload)).toMatchObject({ reviewId: REVIEW, verified: false });
    expect(JSON.stringify(emitted.payload)).not.toContain(ORDER);
  });

  it('a granted badge stores its order', async () => {
    const { command, ctx, row } = harness({ verified: false, verificationBasis: null, verifiedOrderId: null });
    await command(good(ORDER), { verifiedOrderId: null }).run(ctx);
    expect(row).toMatchObject({ verified: true, verificationBasis: 'order', verifiedOrderId: ORDER, version: 5 });
  });

  it('a badge that moves to another order is audited by name, and neither the version nor the storefront changes', async () => {
    const { command, ctx, row, summaries } = harness();
    const move = command(good(OTHER));
    const outcome = await move.run(ctx);
    expect(row).toMatchObject({ verified: true, verifiedOrderId: OTHER, version: 4 });
    expect((outcome as { after?: Record<string, unknown> }).after).toMatchObject({ changedFields: ['verifiedOrder'] });
    expect(summaries.recomputeProduct).not.toHaveBeenCalled();
    expect((move.event as (result: unknown) => unknown)(outcome.result)).toBeUndefined();
  });

  it('a decision that changes nothing records the check and nothing else', async () => {
    const { command, ctx, row, steps, execute } = harness();
    const same = command(good(ORDER));
    const outcome = await same.run(ctx);
    expect(outcome).toMatchObject({ result: { outcome: 'unchanged' }, skipAudit: true });
    expect(steps).toEqual(['author', 'row', 'touch']);
    expect(execute.mock.calls[1]?.[1]).toEqual([NOW, true, REVIEW]);
    expect(row).toMatchObject({ version: 4, updatedAt: EARLIER });
    expect((same.event as (result: unknown) => unknown)(outcome.result)).toBeUndefined();
  });

  it.each([
    ['another version', { version: 5 }],
    ['another stored order', { verifiedOrderId: OTHER }],
    ['an author erased meanwhile', { customerAccountId: null, organizationId: null, verifiedOrderId: null }],
  ])('discards the decision over %s', async (_label, overrides) => {
    const { command, ctx, row, steps } = harness(overrides as Partial<ProductReview>);
    const before = JSON.stringify(row);
    expect(await command(GONE).run(ctx)).toMatchObject({ result: { outcome: 'stale' }, skipAudit: true });
    expect(JSON.stringify(row)).toBe(before);
    expect(steps).toEqual(['author', 'row']);
  });

  it('discards it when the review is gone', async () => {
    const { command, ctx } = harness({}, false);
    expect(await command(GONE).run(ctx)).toMatchObject({ result: { outcome: 'stale' }, skipAudit: true });
  });

  it('a pending review is not counted, so nothing is recounted', async () => {
    const { command, ctx, summaries } = harness({ status: 'pending' });
    await command(GONE).run(ctx);
    expect(summaries.recomputeProduct).not.toHaveBeenCalled();
  });

  it('the audit entry holds names and codes, never an order, a person or a text', async () => {
    const { command, ctx } = harness();
    const outcome = (await command(good(OTHER)).run(ctx)) as { before?: Record<string, unknown>; after?: Record<string, unknown> };
    for (const state of [outcome.before, outcome.after]) {
      for (const key of Object.keys(state ?? {})) expect(PRODUCT_REVIEW_AUDIT_KEYS.has(key), key).toBe(true);
    }
    expectNoAuditValues([{ before: outcome.before ?? null, after: outcome.after ?? null }], [ORDER, OTHER, ACCOUNT, ORGANIZATION, 'S215-TITLE']);
  });
});
