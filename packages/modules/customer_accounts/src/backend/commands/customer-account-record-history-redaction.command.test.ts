import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it } from 'vitest';
import { CommandBus } from '@endora-commerce/platform/commands';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { CustomerAccount } from '../entities/customer-account.entity.js';
import { CustomerAccountCommandService } from '../services/customer-account-command-port.js';

/**
 * Issue #3585 — `customer_account.history_redaction_recorded`, run by
 * `customerAccountCommandPort.recordHistoryRedaction` on the **real**
 * `CommandBus` over an in-memory EntityManager. The retention sweep writes the
 * rules version that redacted an account's history once the redaction has
 * succeeded; an account at that version or above is left as it is.
 */

const ACCOUNT_ID = '00000000-0000-4000-8000-000000358501';
const ORGANIZATION_ID = '00000000-0000-4000-8000-000000358502';

function harness(stored: number | null, anonymizedAt: Date | null = new Date('2025-02-03T04:05:06.000Z')) {
  const steps: string[] = [];
  const audited: Array<{ action: string; objectId: string; stateBefore: unknown; stateAfter: unknown }> = [];
  const account = Object.assign(Object.create(CustomerAccount.prototype) as CustomerAccount, {
    id: ACCOUNT_ID,
    organizationId: ORGANIZATION_ID,
    email: `deleted+${ACCOUNT_ID}@anonymized.invalid`,
    firstName: 'Deleted customer',
    lastName: 'Deleted customer',
    passwordHash: 'anonymized-no-login',
    anonymizedAt,
    deletedAt: new Date('2024-01-01T00:00:00.000Z'),
    customFieldValues: {},
    historyRedactionVersion: stored,
  });
  const em: EntityManager = {
    findOne: async (entity: unknown, where: Record<string, unknown>, options?: { lockMode?: unknown }) => {
      if (entity !== CustomerAccount) throw new Error('unexpected entity');
      steps.push(options?.lockMode === undefined ? 'read' : 'read-locked');
      return where['id'] === ACCOUNT_ID ? account : null;
    },
    flush: async () => {
      steps.push('flush');
    },
    fork: () => em,
    transactional: async <T>(work: (tem: EntityManager) => Promise<T>): Promise<T> => {
      steps.push('begin');
      const result = await work(em);
      steps.push('commit');
      return result;
    },
  } as unknown as EntityManager;
  const audit = {
    record: async (entry: { action: string }) => {
      steps.push(`audit-outside-transaction:${entry.action}`);
    },
    recordWithin: (
      _tem: EntityManager,
      entry: { action: string; objectId: string; stateBefore: unknown; stateAfter: unknown },
    ) => {
      steps.push(`audit:${entry.action}`);
      audited.push(entry);
    },
  } as unknown as AuditPort;
  const events = { run: async <T>(fn: () => Promise<T>) => fn(), emit: () => undefined };
  const commandBus = new CommandBus({ em } as never, audit, events as never);
  const unwired = (): never => {
    throw new Error('not used by recordHistoryRedaction');
  };
  const port = new CustomerAccountCommandService({
    commandBus,
    emFactory: () => em,
    twoFactorEnrolments: async () => new Set<string>(),
    organizationFacts: unwired,
    personalOrganizations: { provisionFor: unwired, assertMembershipAllowedWithin: unwired },
    sessions: { destroyAllForCustomer: unwired },
    afterCommit: unwired,
    announceAnonymized: async () => {
      steps.push('emit');
    },
  });
  const record = (id: string, version: number) =>
    withSystemScope('customer_accounts history redaction test', () => port.recordHistoryRedaction(id, version));
  return { record, steps, audited, account };
}

describe('customer_account.history_redaction_recorded (issue #3585)', () => {
  it('raises a missing version, with one entry that holds the two numbers only, and announces nothing', async () => {
    const { record, steps, audited, account } = harness(null);

    await record(ACCOUNT_ID, 1);

    expect(account.historyRedactionVersion).toBe(1);
    expect(steps).toEqual(['begin', 'read-locked', 'flush', 'audit:customer_account.history_redaction_recorded', 'commit']);
    expect(audited).toEqual([
      expect.objectContaining({
        action: 'customer_account.history_redaction_recorded',
        objectId: ACCOUNT_ID,
        stateBefore: { historyRedactionVersion: null },
        stateAfter: { historyRedactionVersion: 1 },
      }),
    ]);
  });

  it('raises an older version', async () => {
    const { record, audited, account } = harness(1);

    await record(ACCOUNT_ID, 2);

    expect(account.historyRedactionVersion).toBe(2);
    expect(audited.map((a) => [a.stateBefore, a.stateAfter])).toEqual([
      [{ historyRedactionVersion: 1 }, { historyRedactionVersion: 2 }],
    ]);
  });

  it('is idempotent: the same version writes and records nothing', async () => {
    const { record, steps, audited, account } = harness(1);

    await record(ACCOUNT_ID, 1);

    expect(account.historyRedactionVersion).toBe(1);
    expect(steps).not.toContain('flush');
    expect(audited).toEqual([]);
  });

  it('never lowers a version', async () => {
    const { record, audited, account } = harness(2);

    await record(ACCOUNT_ID, 1);

    expect(account.historyRedactionVersion).toBe(2);
    expect(audited).toEqual([]);
  });

  it('refuses an unknown account and a version that is not a small positive integer', async () => {
    const { record, audited } = harness(null);

    await expect(record('00000000-0000-4000-8000-000000358599', 1)).rejects.toMatchObject({ code: 'CUSTOMER_NOT_FOUND' });
    await expect(record('not-a-uuid', 1)).rejects.toMatchObject({ code: 'CUSTOMER_NOT_FOUND' });
    for (const version of [0, -1, 1.5, 32_768]) {
      await expect(record(ACCOUNT_ID, version)).rejects.toMatchObject({ statusCode: 422, code: 'VALIDATION_FAILED' });
    }
    expect(audited).toEqual([]);
  });
});
