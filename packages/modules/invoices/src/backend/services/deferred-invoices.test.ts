import type { EntityManager } from '@mikro-orm/postgresql';
import type { Command } from '@endora-commerce/platform/commands';
import { describe, expect, it, vi } from 'vitest';
import type { InvoiceDeferredIssue } from '../entities/invoice-deferred-issue.entity.js';
import { DeferredInvoices } from './deferred-invoices.js';
import { INVOICES_AUDIT_KEYS } from './invoice-audit-state.js';

function deferred(row: Partial<InvoiceDeferredIssue> | null) {
  const em = { findOne: vi.fn(async () => row), upsert: vi.fn(), nativeDelete: vi.fn() };
  const audited: Array<{ action: string; after: unknown }> = [];
  const run = async (command: Command<unknown>) => {
    const out = await command.run({ em: em as unknown as EntityManager } as Parameters<typeof command.run>[0]);
    audited.push({ action: command.action, after: out.after });
    return out.result;
  };
  const service = new DeferredInvoices({ emFactory: () => em as unknown as EntityManager, commandBus: { run } as never });
  return { em, audited, service };
}
const RETURN = { orderId: 'o', returnCaseId: 'c', returnReference: 'RMA-7' };

describe('the invoices that wait for a return (#2903)', () => {
  it('records a wait once per return, with ids alone in its audit entry', async () => {
    const first = deferred(null);
    await first.service.defer(RETURN);
    expect(first.audited).toEqual([{ action: 'invoice.auto_issue_deferred', after: { orderId: 'o', returnCaseId: 'c' } }]);

    const again = deferred({ orderId: 'o', returnCaseId: 'c' });
    await again.service.defer(RETURN);
    // A settlement that is running is not known by name, and replaces no return that is.
    await again.service.defer({ orderId: 'o', returnCaseId: null, returnReference: null });
    expect(again.audited).toEqual([]);

    const other = deferred({ orderId: 'o', returnCaseId: 'b' });
    await other.service.defer(RETURN);
    expect(other.audited).toHaveLength(1);
  });

  it('ends a wait there is, and records why', async () => {
    const waiting = deferred({ orderId: 'o' });
    await waiting.service.withdraw('o', 'INVOICE_ORDER_REFUNDED');
    expect(waiting.em.nativeDelete).toHaveBeenCalledOnce();
    expect(waiting.audited).toEqual([
      { action: 'invoice.auto_issue_withdrawn', after: { orderId: 'o', reason: 'INVOICE_ORDER_REFUNDED' } },
    ]);
    for (const entry of waiting.audited) {
      for (const key of Object.keys(entry.after as object)) expect(INVOICES_AUDIT_KEYS.has(key), key).toBe(true);
    }

    const none = deferred(null);
    await none.service.withdraw('o', 'invoiced');
    expect(none.audited).toEqual([]);
  });

  it('records a refusal once per reason, and a return in its place again', async () => {
    const waiting = deferred({ orderId: 'o', returnCaseId: 'c' });
    expect(await waiting.service.refused('o', 'INVOICE_SELLER_DATA_MISSING')).toBe(true);
    expect(waiting.audited).toEqual([
      { action: 'invoice.auto_issue_deferred', after: { orderId: 'o', returnCaseId: null, reason: 'INVOICE_SELLER_DATA_MISSING' } },
    ]);
    const refused = deferred({ orderId: 'o', returnCaseId: null, refusalCode: 'INVOICE_SELLER_DATA_MISSING' });
    expect(await refused.service.refused('o', 'INVOICE_SELLER_DATA_MISSING')).toBe(false);
    expect(await refused.service.defer({ orderId: 'o', returnCaseId: null, returnReference: null })).toBe(true);
    expect(await deferred(null).service.refused('o', 'X')).toBe(false);
  });

  it('visits every waiting order once, the longest waiting first, past one batch', async () => {
    const rows = Array.from({ length: 150 }, (_, i) => ({ orderId: String(999 - i), createdAt: new Date(1_000_000 + Math.floor(i / 2)) }));
    const sorted = [...rows].sort((a, b) => +a.createdAt - +b.createdAt || a.orderId.localeCompare(b.orderId));
    type After = { $or?: [{ createdAt: { $gt: Date } }, { createdAt: Date; orderId: { $gt: string } }] };
    const find = vi.fn(async (_entity: unknown, where: After, opts: { limit: number }) =>
      sorted
        .filter((r) => !where.$or || r.createdAt > where.$or[0].createdAt.$gt || (+r.createdAt === +where.$or[1].createdAt && r.orderId > where.$or[1].orderId.$gt))
        .slice(0, opts.limit),
    );
    const service = new DeferredInvoices({ emFactory: () => ({ find }) as unknown as EntityManager, commandBus: { run: vi.fn() } as never });
    const seen: string[] = [];
    await service.forEachWaiting(async (id) => void seen.push(id));
    expect(seen).toEqual(sorted.map((r) => r.orderId));
  });
});
