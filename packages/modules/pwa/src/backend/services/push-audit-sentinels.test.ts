/**
 * The audit-state rule for `pwa` (`specs/conventions/audit-state.md` §6, D-288, #470). A push
 * preference and a push subscription are `@CustomerScoped`, so `pwa.push_preference.update`
 * and `pwa.merge_reassign` record booleans, ids and counts — never a subscription's endpoint
 * or keys, and never the customer account or Organization the row belongs to.
 *
 * Each Command runs through the **real** `CommandBus` with a recording audit port; the
 * EntityManager is an in-memory stand-in.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { CustomerAccountRecord } from '@endora-commerce/contracts';
import { CommandBus } from '@endora-commerce/platform/commands';
import { EventBus } from '@endora-commerce/platform/events';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { expectNoAuditValues, type AuditStateCarrier } from '@endora-commerce/test-kit/audit';
import { makePwaMergeReassignCommand } from '../commands/pwa-merge-reassign.command.js';
import { PushNotificationPreference } from '../entities/push-notification-preference.entity.js';
import { PushSubscription } from '../entities/push-subscription.entity.js';
import { PWA_AUDIT_KEYS } from './push-audit-state.js';
import { PushPreferenceService } from './push-preference-service.js';

const CUSTOMER = randomUUID();
const ORGANIZATION = randomUUID();
const SENTINELS = [CUSTOMER, ORGANIZATION, 'S470-ENDPOINT', 'S470-P256DH', 'S470-AUTH'];

function expectClassifiedKeys(entries: readonly AuditStateCarrier[]): void {
  const keys: string[] = [];
  for (const entry of entries) {
    for (const state of [entry.stateBefore, entry.stateAfter]) keys.push(...Object.keys(state ?? {}));
  }
  expect(keys.length).toBeGreaterThan(0);
  for (const key of keys) expect(PWA_AUDIT_KEYS.has(key), key).toBe(true);
}

function harness(tables: Map<unknown, Array<Record<string, unknown>>>) {
  const rowsOf = (entity: unknown) => tables.get(entity) ?? [];
  const matches = (row: Record<string, unknown>, where: Record<string, unknown>) =>
    Object.entries(where).every(([k, v]) => row[k] === v);
  const em = {
    fork: () => em,
    transactional: async <T>(fn: (scoped: unknown) => Promise<T>) => fn(em),
    findOne: async (entity: unknown, where: Record<string, unknown>) => rowsOf(entity).find((r) => matches(r, where)) ?? null,
    find: async (entity: unknown, where: Record<string, unknown>) => rowsOf(entity).filter((r) => matches(r, where)),
    create: (_entity: unknown, data: Record<string, unknown>) => ({ ...data }),
    persist: (row: Record<string, unknown>) => {
      const rows = rowsOf(PushNotificationPreference);
      if (!rows.includes(row)) rows.push(row);
      tables.set(PushNotificationPreference, rows);
    },
    flush: async () => undefined,
  };
  const entries: RecordAuditInput[] = [];
  const audit = {
    recordWithin: (_em: unknown, input: RecordAuditInput) => {
      entries.push(structuredClone(input));
      return input as never;
    },
  };
  const bus = new CommandBus({ em } as never, audit as never, new EventBus());
  return { em, bus, entries };
}

describe('pwa audit state carries names, never values (#470)', () => {
  it('pwa.push_preference.update records the two switches, never the account or its Organization', async () => {
    const h = harness(new Map());
    const service = new PushPreferenceService(
      () => h.em as never,
      { findById: async (id: string) => ({ id, organizationId: ORGANIZATION }) as CustomerAccountRecord },
      h.bus,
    );

    await withSystemScope('pwa audit sentinel test', async () => {
      await service.update(CUSTOMER, { orderStatus: false });
      await service.update(CUSTOMER, { quoteStatus: false });
    });

    expectNoAuditValues(h.entries, SENTINELS);
    expectClassifiedKeys(h.entries);
    expect(h.entries.map((e) => [e.action, e.stateBefore ?? null, e.stateAfter])).toEqual([
      ['pwa.push_preference.update', null, { orderStatus: false, quoteStatus: true }],
      ['pwa.push_preference.update', { orderStatus: false, quoteStatus: true }, { orderStatus: false, quoteStatus: false }],
    ]);
  });

  it('pwa.merge_reassign records the merge and the moved ids only', async () => {
    const loserId = randomUUID();
    const subscription = {
      id: randomUUID(),
      organizationId: loserId,
      customerAccountId: CUSTOMER,
      endpoint: 'https://push.example.test/S470-ENDPOINT',
      p256dh: 'S470-P256DH',
      auth: 'S470-AUTH',
    };
    const preference = { id: randomUUID(), organizationId: loserId, customerAccountId: CUSTOMER };
    const h = harness(
      new Map<unknown, Array<Record<string, unknown>>>([
        [PushSubscription, [subscription]],
        [PushNotificationPreference, [preference]],
      ]),
    );

    await withSystemScope('pwa audit sentinel test', () =>
      h.bus.run(
        makePwaMergeReassignCommand({
          hostType: 'organization',
          mergeId: randomUUID(),
          survivorId: ORGANIZATION,
          loserId,
          hostContext: {},
          batchSize: 100,
        }),
      ),
    );

    // The survivor is the entry's object, never a value in its state.
    expectNoAuditValues(h.entries, SENTINELS);
    expectClassifiedKeys(h.entries);
    expect(h.entries.map((e) => e.action)).toEqual(['pwa.merge_reassign']);
    expect(h.entries[0]?.stateAfter).toMatchObject({ moved: 2, ids: [subscription.id, preference.id] });
  });

  it('PWA_AUDIT_KEYS holds booleans, ids and counts only', () => {
    for (const forbidden of ['customerAccountId', 'organizationId', 'endpoint', 'p256dh', 'auth', 'userAgent']) {
      expect(PWA_AUDIT_KEYS.has(forbidden), forbidden).toBe(false);
    }
  });
});
