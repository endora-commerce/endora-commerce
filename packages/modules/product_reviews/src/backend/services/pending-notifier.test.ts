import { describe, expect, it, vi } from 'vitest';
import { PRODUCT_REVIEW_EVENTS, type RecordAdminNotificationInput } from '@endora-commerce/contracts';
import type { Command, CommandContext } from '@endora-commerce/platform/commands';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { getTenantContext } from '@endora-commerce/platform/tenancy';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { PRODUCT_REVIEW_AUDIT_KEYS } from '../commands/product-review-audit-state.js';
import {
  PRODUCT_REVIEW_NOTIFY_PENDING_ACTION,
  PRODUCT_REVIEWS_PENDING_NOTIFICATION_KIND,
  PRODUCT_REVIEWS_PENDING_SCOPE_REASON,
  createPendingNotifier,
  pendingNotificationText,
} from './pending-notifier.js';

/**
 * `specs/215-product-reviews/` T049 — the bell entry about a review waiting for moderation (FR-025):
 * once per review per 24 hours, no review text, presence asked before the port is resolved, and the
 * port's refusal never caught.
 */

const REVIEW = 'a0000000-0000-4000-8000-000000000001';
const PRODUCT = 'c0000000-0000-4000-8000-000000000001';
const CHANNEL = 'd0000000-0000-4000-8000-000000000001';
const NOW = new Date('2026-12-22T12:00:00.000Z');
const OLDEST = new Date('2026-12-19T08:30:00.000Z');
const SUBMITTED = { eventId: 'e', occurredAt: NOW.toISOString(), reviewId: REVIEW, productId: PRODUCT, salesChannelId: CHANNEL, status: 'pending' };

interface Options {
  notifyPending?: boolean;
  present?: boolean;
  /** Rows the claim updates: 1 when the review was not notified in the last 24 hours. */
  claimed?: number;
  productName?: string | null;
  record?: (input: RecordAdminNotificationInput) => void;
}

function harness(options: Options = {}) {
  const calls: string[] = [];
  const recorded: RecordAdminNotificationInput[] = [];
  const sql: Array<{ sql: string; params: unknown[] }> = [];
  const audits: Array<{ before: unknown; after: unknown }> = [];
  const em = {
    getConnection: () => ({
      execute: vi.fn(async (statement: string, params: unknown[]) => {
        sql.push({ sql: statement, params });
        if (/^\s*update/.test(statement)) {
          calls.push('claim');
          return options.claimed ?? 1 ? [{ id: REVIEW }] : [];
        }
        calls.push('oldest');
        return [{ oldest: OLDEST }];
      }),
    }),
    getTransactionContext: () => 'tx',
  };
  const port = {
    recordWithin: vi.fn((tx: unknown, input: RecordAdminNotificationInput) => {
      expect(tx).toBe(em);
      calls.push('record');
      options.record?.(input);
      recorded.push(input);
      return {} as never;
    }),
  };
  const commandBus = {
    run: vi.fn(async (command: Command<unknown>) => {
      calls.push(`bus in ${getTenantContext()?.mode ?? 'none'}`);
      const outcome = await command.run({ em, actor: { actorAdminUserId: null, impersonatedCustomerAccountId: null } } as unknown as CommandContext);
      if (!outcome.skipAudit) audits.push({ before: outcome.before, after: outcome.after });
      return outcome.result;
    }),
  };
  const notifier = createPendingNotifier({
    notifyPending: async () => {
      calls.push('setting');
      return options.notifyPending ?? true;
    },
    isPresent: (moduleId) => {
      calls.push(`presence ${moduleId}`);
      return options.present ?? true;
    },
    adminNotifications: () => {
      calls.push('resolve port');
      return port as never;
    },
    commandBus: commandBus as never,
    names: async () => {
      calls.push('names');
      return { product: options.productName === undefined ? 'Oak chair' : options.productName, channel: 'Retail PL' };
    },
    now: () => NOW,
  });
  return { notifier, calls, recorded, sql, audits, port, commandBus };
}

describe('the pending notifier', () => {
  it('records one all_admins entry for a submitted pending review, in one transaction with its claim', async () => {
    const h = harness();
    expect(await h.notifier.onReviewEvent(PRODUCT_REVIEW_EVENTS.SUBMITTED, SUBMITTED)).toBe('recorded');
    expect(h.calls).toEqual(['setting', 'presence admin_notifications', 'names', 'bus in system', 'claim', 'oldest', 'resolve port', 'record']);
    expect(h.recorded).toEqual([
      {
        audience: 'all_admins',
        kind: PRODUCT_REVIEWS_PENDING_NOTIFICATION_KIND,
        subjectType: 'product_review',
        subjectId: REVIEW,
        title: 'A review of Oak chair on Retail PL is waiting for moderation',
        titleMessage: { scope: 'product_reviews', key: 'notifications.pending.title', params: { product: 'Oak chair', channel: 'Retail PL' } },
        body: 'The oldest review waiting for moderation was written on 2026-12-19.',
        bodyMessage: { scope: 'product_reviews', key: 'notifications.pending.body', params: { oldest: '2026-12-19' } },
        linkPath: '/product-reviews',
        sourceModuleId: 'product_reviews',
      },
    ]);
  });

  it('claims only a pending review not notified in the last 24 hours', async () => {
    const h = harness();
    await h.notifier.onReviewEvent(PRODUCT_REVIEW_EVENTS.SUBMITTED, SUBMITTED);
    const claim = h.sql.find((entry) => /^\s*update/.test(entry.sql));
    expect(claim?.sql).toMatch(/set "pending_notified_at" = \?/);
    expect(claim?.sql).toMatch(/"status" = 'pending'/);
    expect(claim?.sql).toMatch(/"pending_notified_at" is null or "pending_notified_at" <= \?/);
    expect(claim?.params).toEqual([NOW, REVIEW, new Date(NOW.getTime() - 24 * 60 * 60 * 1000)]);
  });

  it('a second trigger within 24 hours records nothing and audits nothing', async () => {
    const h = harness({ claimed: 0 });
    expect(await h.notifier.onReviewEvent(PRODUCT_REVIEW_EVENTS.SUBMITTED, SUBMITTED)).toBe('already-notified');
    expect(h.port.recordWithin).not.toHaveBeenCalled();
    expect(h.audits).toEqual([]);
  });

  it('a review that went back to pending is announced too', async () => {
    const h = harness();
    const changed = { ...SUBMITTED, status: undefined, from: 'approved', to: 'pending' };
    expect(await h.notifier.onReviewEvent(PRODUCT_REVIEW_EVENTS.STATUS_CHANGED, changed)).toBe('recorded');
  });

  it('ignores a review that is not pending, and every other event', async () => {
    for (const [name, payload] of [
      [PRODUCT_REVIEW_EVENTS.SUBMITTED, { ...SUBMITTED, status: 'approved' }],
      [PRODUCT_REVIEW_EVENTS.STATUS_CHANGED, { ...SUBMITTED, from: 'pending', to: 'approved' }],
      [PRODUCT_REVIEW_EVENTS.DELETED, SUBMITTED],
      [PRODUCT_REVIEW_EVENTS.SUBMITTED, null],
    ] as const) {
      const h = harness();
      expect(await h.notifier.onReviewEvent(name, payload)).toBe('ignored');
      expect(h.calls).toEqual([]);
    }
  });

  it('does nothing when notify_pending is off, before asking anything else', async () => {
    const h = harness({ notifyPending: false });
    expect(await h.notifier.onReviewEvent(PRODUCT_REVIEW_EVENTS.SUBMITTED, SUBMITTED)).toBe('off');
    expect(h.calls).toEqual(['setting']);
  });

  it('asks presence before resolving the port, and resolves nothing while the bell is off', async () => {
    const h = harness({ present: false });
    expect(await h.notifier.onReviewEvent(PRODUCT_REVIEW_EVENTS.SUBMITTED, SUBMITTED)).toBe('not-present');
    expect(h.calls).toEqual(['setting', 'presence admin_notifications']);
    expect(h.commandBus.run).not.toHaveBeenCalled();
  });

  it('never catches the port refusal', async () => {
    const h = harness({
      record: () => {
        throw new ModuleDisabledError('admin_notifications');
      },
    });
    await expect(h.notifier.onReviewEvent(PRODUCT_REVIEW_EVENTS.SUBMITTED, SUBMITTED)).rejects.toBeInstanceOf(ModuleDisabledError);
  });

  it('runs as one Command whose audit names ids only', async () => {
    const h = harness();
    await h.notifier.onReviewEvent(PRODUCT_REVIEW_EVENTS.SUBMITTED, SUBMITTED);
    const command = h.commandBus.run.mock.calls[0]![0];
    expect(command.action).toBe(PRODUCT_REVIEW_NOTIFY_PENDING_ACTION);
    expect(h.audits).toHaveLength(1);
    for (const key of Object.keys(h.audits[0]!.after as object)) expect(PRODUCT_REVIEW_AUDIT_KEYS.has(key), key).toBe(true);
    expectNoAuditValues(h.audits, ['Oak chair', 'Retail PL']);
  });

  it('names the reason it widens to the system scope: the queue is every organisation’s', () => {
    expect(PRODUCT_REVIEWS_PENDING_SCOPE_REASON).toMatch(/^product_reviews: /);
  });
});

describe('pendingNotificationText', () => {
  it('names the product and the channel, and the oldest date only — never a review text', () => {
    expect(pendingNotificationText({ product: 'Oak chair', channel: 'Retail PL', oldest: OLDEST }).title).toBe(
      'A review of Oak chair on Retail PL is waiting for moderation',
    );
  });

  it('has a sentence of its own for a product without a name', () => {
    const text = pendingNotificationText({ product: null, channel: 'Retail PL', oldest: OLDEST });
    expect(text.title).toBe('A review on Retail PL is waiting for moderation');
    expect(text.titleMessage).toEqual({ scope: 'product_reviews', key: 'notifications.pendingUnnamed.title', params: { channel: 'Retail PL' } });
  });

  it('cuts the English sentence to what the bell holds, and keeps the params whole', () => {
    const long = 'x'.repeat(300);
    const text = pendingNotificationText({ product: long, channel: 'Retail PL', oldest: OLDEST });
    expect(text.title.length).toBeLessThanOrEqual(255);
    expect(text.titleMessage.params?.['product']).toBe(long);
  });
});
