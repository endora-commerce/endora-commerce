/**
 * The audit-state rule for `invoice_ledger` (`specs/conventions/audit-state.md` §6, D-288,
 * #470). A delivery is scoped through its invoice and the client and document maps are
 * `@OrgScoped`, so `invoice_ledger.delivery.retry` and `invoice_ledger.merge_reassign`
 * record codes, ids and counts — never the delivery's error text, the vendor's document
 * number or remote id, the idempotency key, or an Organization anchor.
 *
 * Each Command runs through the **real** `CommandBus` with a recording audit port; the
 * EntityManager and the delivery store are in-memory stand-ins. The routing Commands write a
 * platform-global setting and are outside the rule (§5).
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { InvoiceCopyHostPort, LedgerDeliveryRecord } from '@endora-commerce/contracts';
import { CommandBus } from '@endora-commerce/platform/commands';
import { EventBus } from '@endora-commerce/platform/events';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScope, withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { expectNoAuditValues, type AuditStateCarrier } from '@endora-commerce/test-kit/audit';
import { InvoiceLedgerDeliveryAdminService } from '../services/invoice-ledger-delivery-admin.service.js';
import type { InvoiceLedgerDeliveryService } from '../services/invoice-ledger-delivery.service.js';
import { INVOICE_LEDGER_AUDIT_KEYS } from './audit-state.js';
import { makeInvoiceLedgerMergeReassignCommand, type InvoiceLedgerMergePart } from './invoice-ledger-merge-reassign.command.js';

// `invoices` is present, so the retry loads the invoice copy and checks its Organization.
vi.mock('@endora-commerce/platform/kernel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@endora-commerce/platform/kernel')>();
  return { ...actual, effectiveState: { isPresent: () => true } };
});

const ADMIN = '00000000-0000-4000-8000-0000000004a1';
const ORGANIZATION = randomUUID();
const SENTINELS = [ORGANIZATION, 'S470-ERROR', 'S470-REMOTE-DOC', 'S470-VENDOR-NO', 'S470-TASK', 'S470-IDEMPOTENCY'];

function expectClassifiedKeys(entries: readonly AuditStateCarrier[]): void {
  const keys: string[] = [];
  for (const entry of entries) {
    for (const state of [entry.stateBefore, entry.stateAfter]) keys.push(...Object.keys(state ?? {}));
  }
  expect(keys.length).toBeGreaterThan(0);
  for (const key of keys) expect(INVOICE_LEDGER_AUDIT_KEYS.has(key), key).toBe(true);
}

function harness(execute: () => Promise<Array<{ id: string }>> = async () => []) {
  const em = {
    fork: () => em,
    transactional: async <T>(fn: (scoped: unknown) => Promise<T>) => fn(em),
    execute,
  };
  const entries: RecordAuditInput[] = [];
  const audit = {
    recordWithin: (_em: unknown, input: RecordAuditInput) => {
      entries.push(structuredClone(input));
      return input as never;
    },
  };
  const events = new EventBus();
  const bus = new CommandBus({ em } as never, audit as never, events);
  return { bus, events, entries };
}

function delivery(overrides: Partial<LedgerDeliveryRecord> = {}): LedgerDeliveryRecord {
  return {
    id: randomUUID(),
    adapterId: 'infakt',
    invoiceId: randomUUID(),
    kind: 'invoice',
    salesChannelId: null,
    credentialCode: 'main',
    environment: 'production',
    numberingMode: 'vendor',
    ksefRouting: 'vendor',
    status: 'failed',
    asyncTaskId: 'S470-TASK',
    remoteDocumentId: 'S470-REMOTE-DOC',
    idempotencyKey: 'S470-IDEMPOTENCY',
    attemptCount: 3,
    attempts: [{ status: 'failed', at: '2026-12-01T00:00:00.000Z', error: 'S470-ERROR', remoteVendorNumber: 'S470-VENDOR-NO' }],
    lastError: 'S470-ERROR',
    remotePaidAt: null,
    remoteVendorNumber: 'S470-VENDOR-NO',
    ksefDelegated: false,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  } as LedgerDeliveryRecord;
}

describe('invoice_ledger audit state carries names, never values (#470)', () => {
  it('invoice_ledger.delivery.retry records the status and the routing codes only', async () => {
    const h = harness();
    const before = delivery();
    const deliveries = {
      getById: async (id: string) => (id === before.id ? before : null),
      requeue: async (id: string) => (id === before.id ? { ...before, status: 'queued' as const, attemptCount: 0 } : null),
    } as unknown as InvoiceLedgerDeliveryService;
    const copies = {
      getById: async (id: string) => (id === before.invoiceId ? { id, organizationId: ORGANIZATION, number: 'FV 1/2026' } : null),
    } as unknown as InvoiceCopyHostPort;
    const service = new InvoiceLedgerDeliveryAdminService(deliveries, copies, h.bus, h.events as never);

    await withSystemScopeActingFor(ADMIN, 'invoice_ledger audit sentinel test', () => service.retry(before.id));

    expectNoAuditValues(h.entries, SENTINELS);
    expectClassifiedKeys(h.entries);
    expect(h.entries.map((e) => e.action)).toEqual(['invoice_ledger.delivery.retry']);
    expect(h.entries[0]?.stateBefore).toEqual({
      status: 'failed',
      credentialCode: 'main',
      environment: 'production',
      ksefRouting: 'vendor',
    });
    expect(h.entries[0]?.stateAfter).toMatchObject({ status: 'queued' });
  });

  it.each<InvoiceLedgerMergePart>(['client-maps', 'document-maps'])(
    'invoice_ledger.merge_reassign (%s) records the merge and the moved ids only',
    async (part) => {
      const moved = [randomUUID(), randomUUID()];
      const h = harness(async () => moved.map((id) => ({ id })));

      await withSystemScope('invoice_ledger audit sentinel test', () =>
        h.bus.run(
          makeInvoiceLedgerMergeReassignCommand(part, {
            hostType: 'organization',
            mergeId: randomUUID(),
            survivorId: randomUUID(),
            loserId: randomUUID(),
            hostContext: {},
            batchSize: 100,
          }),
        ),
      );

      expectNoAuditValues(h.entries, SENTINELS);
      expectClassifiedKeys(h.entries);
      expect(h.entries.map((e) => e.action)).toEqual(['invoice_ledger.merge_reassign']);
      expect(h.entries[0]?.stateAfter).toMatchObject({ part, moved: 2, ids: moved });
    },
  );

  it('INVOICE_LEDGER_AUDIT_KEYS holds codes, ids and counts only', () => {
    for (const forbidden of [
      'organizationId',
      'lastError',
      'attempts',
      'remoteDocumentId',
      'remoteVendorNumber',
      'asyncTaskId',
      'idempotencyKey',
    ]) {
      expect(INVOICE_LEDGER_AUDIT_KEYS.has(forbidden), forbidden).toBe(false);
    }
  });
});
