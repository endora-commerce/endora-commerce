import { describe, expect, it, vi } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { Invoice } from '../entities/invoice.entity.js';
import { InvoiceService } from './invoice-service.js';

function invoiceRow(overrides: Partial<Invoice> = {}): Invoice {
  return {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    orderId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    number: 'FV/TMP/1',
    status: 'ready',
    total: '250.00',
    paidTotal: '0.00',
    ...overrides,
  } as Invoice;
}

function fakeEm(store: { invoice: Invoice | null }) {
  const em = {
    fork() {
      return em;
    },
    async findOne(entity: unknown, where: { id?: string }) {
      if (entity !== Invoice) throw new Error('unexpected entity');
      return store.invoice?.id === where.id ? store.invoice : null;
    },
    persist() {
      return {
        flush: async () => {
          return undefined;
        },
      };
    },
  };
  return () => em as never;
}

/** The service with a recording bus and log: only a message that is not applied reaches either. */
function harness(store: { invoice: Invoice | null }) {
  const entries: Array<{ action: string; objectType: string; objectId: string; after: unknown }> = [];
  const warn = vi.fn();
  const run = async (command: Command<unknown>) => {
    const em = { findOne: async () => store.invoice, count: async () => entries.length };
    const outcome = await command.run({ em } as never);
    if (!outcome.skipAudit) entries.push({
      action: command.action,
      objectType: command.objectType,
      objectId: command.objectId as string,
      after: outcome.after,
    });
    return outcome.result;
  };
  const svc = new InvoiceService(
    fakeEm(store),
    { findById: async () => null } as never,
    {} as never,
    {} as never,
    { run } as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {},
    undefined,
    undefined,
    undefined,
    { warn },
  );
  return { svc, entries, warn };
}

function service(store: { invoice: Invoice | null }) {
  return harness(store).svc;
}

describe('recordPaidFromLedger', () => {
  it('stamps paidTotal to the invoice gross once', async () => {
    const invoice = invoiceRow({ paidTotal: '10.00', total: '250.00' });
    const svc = service({ invoice });
    await svc.recordPaidFromLedger(invoice.id);
    expect(invoice.paidTotal).toBe('250.00');
    await svc.recordPaidFromLedger(invoice.id);
    expect(invoice.paidTotal).toBe('250.00');
  });

  it('is a no-op when paidTotal already covers the gross', async () => {
    const invoice = invoiceRow({ paidTotal: '250.00', total: '250.00' });
    await service({ invoice }).recordPaidFromLedger(invoice.id);
    expect(invoice.paidTotal).toBe('250.00');
  });

  it('refuses a missing invoice', async () => {
    await expect(
      service({ invoice: null }).recordPaidFromLedger('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
    ).rejects.toMatchObject({
      statusCode: 404,
      code: ERROR_CODES.NOT_FOUND,
    });
  });

  it.each([
    ['issued by the platform', { origin: 'platform', total: '71.98' }],
    ['imported with a negative total', { origin: 'erp_import', total: '-71.98' }],
  ] as const)('leaves a correction that lowers the amount unpaid, %s (#3306)', async (_name, row) => {
    const invoice = invoiceRow({
      ...row,
      kind: 'correction',
      number: 'KOR 1/2026',
      paidTotal: '0.00',
      originalInvoiceId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    });
    const { svc, entries, warn } = harness({ invoice });
    await svc.recordPaidFromLedger(invoice.id);
    expect(warn).toHaveBeenCalledTimes(1);
    // The vendor may send the message again: still one entry.
    await svc.recordPaidFromLedger(invoice.id);

    expect(invoice.paidTotal).toBe('0.00');
    expect(entries).toEqual([
      {
        action: 'invoice.vendor_paid_not_applied',
        objectType: 'invoice',
        objectId: invoice.id,
        after: {
          number: 'KOR 1/2026',
          kind: 'correction',
          orderId: invoice.orderId,
          originalInvoiceId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        },
      },
    ]);
  });

  it('stamps a correction that raises the amount, and records no entry (#3306)', async () => {
    const invoice = invoiceRow({ kind: 'correction', origin: 'erp_import', total: '71.98' });
    const { svc, entries, warn } = harness({ invoice });
    await svc.recordPaidFromLedger(invoice.id);
    expect(invoice.paidTotal).toBe('71.98');
    expect(entries).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });
});
