import { describe, expect, it, vi } from 'vitest';
import type { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import { CommandBus } from '@endora-commerce/platform/commands';
import { EventBus, type EventBase } from '@endora-commerce/platform/events';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { sealedErasureGrants } from '@endora-commerce/test-kit/command-middleware';
import { NewsletterConsentDefinition } from '../entities/newsletter-consent-definition.entity.js';
import { NewsletterSubscriberConsent } from '../entities/newsletter-subscriber-consent.entity.js';
import { NewsletterSubscriber } from '../entities/newsletter-subscriber.entity.js';
import { NewsletterSuppression } from '../entities/newsletter-suppression.entity.js';
import { NewsletterSubscriberAdminService } from '../services/subscriber-admin.service.js';
import type { SubscriberErasureArchive, SubscriberErasureOutcome } from '../services/subscriber-consent-proofs.js';
import type { ConfirmationEmailJob } from '../services/confirmation-email.js';
import { NewsletterTokenHelper } from '../services/token.helper.js';
import { NewsletterSubscriberService, type SubscriberServiceDeps as NewsletterSubscriberServiceDeps } from '../services/subscriber.service.js';
import { makeConfirmSubscriberCommand } from './confirm-subscriber.command.js';
import { makeDeactivateSubscriberCommand } from './deactivate-subscriber.command.js';
import { makeDeleteSubscriberCommand } from './delete-subscriber.command.js';
import { makeEraseSubscribersForAccountCommand } from './erase-subscribers-for-account.command.js';
import { makeLinkSubscriberAccountCommand } from './link-subscriber-account.command.js';
import { makeCleanupConfirmationSendsCommand } from './cleanup-confirmation-sends.command.js';
import { makeSubscribeSubscriberCommand, type SubscribeSubscriberPlan } from './subscribe-subscriber.command.js';
import { makeSuppressSubscriberCommand } from './suppress-subscriber.command.js';
import { makeUnsubscribeSubscriberCommand } from './unsubscribe-subscriber.command.js';

/** The grant `registerModule` would receive for the erasure (189 D-296.13): the Command requires it. */
const ERASURE_GRANTS = sealedErasureGrants([{ action: 'newsletter_subscriber.erase_for_account', moduleId: 'newsletter' }]);
const ERASURE_GRANT = ERASURE_GRANTS.grantOf('newsletter_subscriber.erase_for_account');

/**
 * Issue #1381 (Principle XIII): every subscriber write runs a Command on the
 * real {@link CommandBus}, so the write and its one audit entry share a
 * transaction. The fake ORM holds subscribers and suppressions in memory and a
 * recording audit port captures what the bus hands the audit log. The entries
 * keep the D-288 shape the module was swept to in #1024: names, statuses and
 * codes, never the address or a free-text reason.
 */

const SUB = '00000000-0000-4000-8000-000000138101';
const NEW_ID = '00000000-0000-4000-8000-000000138102';
const SUPPRESSION_ID = '00000000-0000-4000-8000-000000138103';
const UNKNOWN = '00000000-0000-4000-8000-0000001381ff';
const EMAIL = 's1381-person@example.test';
const REASON = 'S1381 too many mails';
const GRANTED_AT = new Date('2026-12-02T10:00:00Z');
const DEFAULT_CHANNEL = '00000000-0000-4000-8000-0000001381cc';

type Row = Record<string, unknown> & { id: string; email: string };

function subscriber(overrides: Partial<NewsletterSubscriber> = {}): Row {
  return {
    id: SUB,
    email: EMAIL,
    status: 'active',
    source: 'footer',
    salesChannelId: null,
    customerAccountId: null,
    organizationId: null,
    customFields: {},
    pendingSignup: null,
    confirmationSends: [],
    consentAt: new Date('2026-01-01T00:00:00Z'),
    confirmedAt: new Date('2026-01-01T00:00:00Z'),
    unsubscribedAt: null,
    unsubscribeReason: null,
    deactivatedAt: null,
    version: 2,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  } as Row;
}

function harness(
  options: {
    subscribers?: Row[];
    suppressions?: Row[];
    consents?: Row[];
    definitions?: Row[];
    failFlush?: boolean;
  } = {},
) {
  const tables = new Map<unknown, Row[]>([
    [NewsletterSubscriber, [...(options.subscribers ?? [])]],
    [NewsletterSuppression, [...(options.suppressions ?? [])]],
    [NewsletterSubscriberConsent, [...(options.consents ?? [])]],
    [NewsletterConsentDefinition, [...(options.definitions ?? [])]],
  ]);
  const audits: Array<Record<string, unknown>> = [];
  const pendingCreates: Array<[unknown, Row]> = [];
  const pendingRemoves: Array<[unknown, Row]> = [];
  let flushes = 0;
  const rows = (entity: unknown): Row[] => tables.get(entity) ?? [];
  const matches = (row: Row, where: Record<string, unknown>) =>
    Object.entries(where).every(([key, value]) => {
      if (value === null) return row[key] === null || row[key] === undefined;
      if (typeof value === 'object' && '$in' in value) {
        return (value as { $in: unknown[] }).$in.includes(row[key]);
      }
      return row[key] === value;
    });
  const em = {
    async findOne(entity: unknown, where: Record<string, unknown>) {
      return rows(entity).find((row) => matches(row, where)) ?? null;
    },
    async find(entity: unknown, where: Record<string, unknown> = {}) {
      return rows(entity).filter((row) => matches(row, where));
    },
    async count(entity: unknown, where: Record<string, unknown> = {}) {
      return rows(entity).filter((row) => matches(row, where)).length;
    },
    create(entity: unknown, data: Record<string, unknown>) {
      const row = {
        id: (data['id'] as string | undefined) ?? NEW_ID,
        customFields: {},
        pendingSignup: null,
        confirmationSends: [],
        version: 1,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...data,
      } as unknown as Row;
      pendingCreates.push([entity, row]);
      return row;
    },
    assign(row: Row, data: Record<string, unknown>) {
      Object.assign(row, data);
    },
    remove(row: Row) {
      for (const [entity, list] of tables) if (list.includes(row)) pendingRemoves.push([entity, row]);
    },
    async flush() {
      if (options.failFlush) throw new Error('flush failed');
      flushes += 1;
      for (const [entity, row] of pendingCreates.splice(0)) rows(entity).push(row);
      for (const [entity, row] of pendingRemoves.splice(0)) {
        const list = rows(entity);
        list.splice(list.indexOf(row), 1);
      }
    },
    async transactional<T>(cb: (inner: EntityManager) => Promise<T>): Promise<T> {
      return cb(em as unknown as EntityManager);
    },
  };
  const orm = { em: { fork: () => em } } as unknown as MikroORM;
  const audit = {
    recordWithin(_em: EntityManager, input: Record<string, unknown>) {
      audits.push(input);
      return {} as never;
    },
    async record() {
      throw new Error('a subscriber write recorded its entry outside the Command Bus');
    },
  } as unknown as AuditPort;
  const bus = new CommandBus(orm, audit, new EventBus<Record<string, EventBase>>(), { erasureGrants: ERASURE_GRANTS.registry });
  return {
    audits,
    bus,
    em: em as unknown as EntityManager,
    subscribers: () => rows(NewsletterSubscriber),
    suppressions: () => rows(NewsletterSuppression),
    consents: () => rows(NewsletterSubscriberConsent),
    definitions: () => rows(NewsletterConsentDefinition),
    flushes: () => flushes,
  };
}

/**
 * Issue #3755 — the proof archive both erasures hand a subscriber's consents to, before the delete. The
 * stub answers `outcome` and notes which subscribers it was handed and whether they were still there.
 */
function proofArchive(outcome: Partial<SubscriberErasureOutcome> = {}, still: () => Row[] = () => []) {
  const calls: Array<{ ids: string[]; ending: string; present: boolean }> = [];
  const archive: SubscriberErasureArchive = {
    async archiveBeforeDelete(_em, subscribers, ending) {
      const ids = subscribers.map((row) => row.id);
      calls.push({ ids, ending, present: ids.every((id) => still().some((row) => row.id === id)) });
      return { archived: 0, alreadyArchived: 0, notArchived: 0, reason: null, noticeIds: [], ...outcome };
    },
  };
  return { archive, calls };
}
/** No consent records, or none kept: what the tests that are not about the archive hand over. */
const NO_PROOFS = proofArchive();
const NOTHING_ARCHIVED = { archived: 0, alreadyArchived: 0, notArchived: 0, reason: null, notices: 0 };

const asSystem = <T>(fn: () => Promise<T>): Promise<T> =>
  withSystemScope('newsletter unit test: subscriber commands', fn);

/** No entry carries the address or the free-text reason (#470, D-288). */
function expectNoValues(audits: unknown): void {
  const text = JSON.stringify(audits);
  expect(text).not.toMatch(/s1381-person/i);
  expect(text).not.toMatch(/S1381 too many/);
}

function plan(overrides: Partial<SubscribeSubscriberPlan> = {}): SubscribeSubscriberPlan {
  return {
    subscriberId: NEW_ID,
    isNew: true,
    email: EMAIL,
    salesChannelId: null,
    mode: 'double',
    confirmationExpiresAt: Math.floor(Date.now() / 1000) + 3600,
    entry: 'public',
    owner: { kind: 'anonymous' },
    source: 'storefront',
    consents: { source: 'storefront', grantedAt: GRANTED_AT, grants: [], salesChannelId: null },
    language: null,
    ...overrides,
  };
}

describe('newsletter_subscriber.subscribe / .resubscribe (issue #1381, #1843)', () => {
  it('creates a pending subscriber with the planned id and records exactly one entry, status and source only', async () => {
    const h = harness();
    const result = await asSystem(() => h.bus.run(makeSubscribeSubscriberCommand(plan())));

    expect(result.subscriber).toMatchObject({ subscriberId: NEW_ID, status: 'pending', previousStatus: null });
    expect(result.confirmation).toEqual({ signupId: expect.any(String), expiresAt: expect.any(Number) });
    expect(h.subscribers()).toHaveLength(1);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: 'newsletter_subscriber.subscribe',
      objectType: 'newsletter_subscriber',
      objectId: NEW_ID,
      stateBefore: null,
      stateAfter: { status: 'pending', source: 'storefront', consentSource: 'storefront', consentCodes: [] },
    });
    expectNoValues(h.audits);
  });

  it('re-subscribes an unsubscribed address under its id and lifts the self-unsubscribe suppression', async () => {
    const h = harness({
      subscribers: [subscriber({ status: 'unsubscribed' })],
      suppressions: [{ id: SUPPRESSION_ID, email: EMAIL, reason: 'unsubscribe', detail: REASON }],
    });
    await asSystem(() =>
      h.bus.run(makeSubscribeSubscriberCommand(plan({ subscriberId: SUB, isNew: false, mode: 'single' }))),
    );

    expect(h.subscribers()[0]!['status']).toBe('active');
    expect(h.suppressions()).toHaveLength(0);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: 'newsletter_subscriber.resubscribe',
      objectId: SUB,
      stateAfter: { status: 'active', source: 'storefront', consentSource: 'storefront', consentCodes: [] },
    });
    expectNoValues(h.audits);
  });

  it('refuses 409 and records nothing when the planned row is no longer the one the address has', async () => {
    const h = harness({ subscribers: [subscriber()] });
    await expect(asSystem(() => h.bus.run(makeSubscribeSubscriberCommand(plan())))).rejects.toMatchObject({
      statusCode: 409,
    });
    expect(h.audits).toHaveLength(0);
  });

  it('records no entry when the write fails', async () => {
    const h = harness({ failFlush: true });
    await expect(asSystem(() => h.bus.run(makeSubscribeSubscriberCommand(plan())))).rejects.toThrow('flush failed');
    expect(h.audits).toHaveLength(0);
  });
});

describe('newsletter_subscriber.confirm (issue #1381, #1843)', () => {
  it('activates a pending subscriber and records exactly one entry', async () => {
    const h = harness({ subscribers: [subscriber({ status: 'pending', confirmedAt: null })] });
    const result = await asSystem(() => h.bus.run(makeConfirmSubscriberCommand({ subscriberId: SUB })));

    expect(result.subscriber).toMatchObject({ subscriberId: SUB, status: 'active', previousStatus: 'pending' });
    expect(h.subscribers()[0]!['status']).toBe('active');
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: 'newsletter_subscriber.confirm',
      objectType: 'newsletter_subscriber',
      objectId: SUB,
      stateAfter: { status: 'active' },
    });
  });

  it('writes and records nothing for a subscriber that is no longer pending', async () => {
    const h = harness({ subscribers: [subscriber()] });
    expect(await asSystem(() => h.bus.run(makeConfirmSubscriberCommand({ subscriberId: SUB })))).toMatchObject({
      subscriber: { status: 'active', previousStatus: 'active' },
      applied: false,
    });
    expect(h.flushes()).toBe(0);
    expect(h.audits).toHaveLength(0);
  });

  it('refuses 409 and records nothing when the planned subscriber is gone', async () => {
    const h = harness();
    for (const subscriberId of [UNKNOWN, 'not-a-uuid']) {
      await expect(asSystem(() => h.bus.run(makeConfirmSubscriberCommand({ subscriberId })))).rejects.toMatchObject({
        statusCode: 409,
      });
    }
    expect(h.audits).toHaveLength(0);
  });
});

describe('newsletter confirmation lifecycle (issue #3157)', () => {
  it('hands the same exact expiry stored in the subscribe Command to the queued job', async () => {
    const h = harness();
    const enqueueConfirmation = vi.fn(async (_job: ConfirmationEmailJob) => undefined);
    const ttl = 3600;
    const subscribers = new NewsletterSubscriberService({
      emFactory: () => h.em,
      optIn: { resolveMode: async () => 'double', confirmTtlSeconds: async () => ttl } as never,
      resolveDefaultChannelId: async () => DEFAULT_CHANNEL,
      customerAccounts: { findVerifiedByEmails: async () => [] },
      consentCatalog: { resolveSubmission: async () => ({ grants: [], missing: [] }) },
      confirmationEmail: { deliver: async () => ({ status: 'not_due' }) },
      enqueueConfirmation,
      commandBus: h.bus,
    });

    await asSystem(() => subscribers.subscribe({
      email: EMAIL, salesChannelId: null, entry: 'public',
      consents: { codes: [], source: 'storefront', enforce: true },
    }));
    await vi.waitFor(() => expect(enqueueConfirmation).toHaveBeenCalledOnce());
    const job = enqueueConfirmation.mock.calls[0]![0];
    expect(h.subscribers()[0]!['pendingSignup']).toMatchObject({
      id: job.signupId, proposal: { expiresAt: job.expiresAt },
    });
    expect(h.audits).toHaveLength(1);
  });

  it('records cleanup changes without any address, tag or custom-field values', async () => {
    const email = '3157-secret@example.test';
    const tag = '3157-private-tag';
    const customValue = '3157-private-custom-value';
    const h = harness({ subscribers: [subscriber({
      email, status: 'pending', confirmedAt: null,
      pendingSignup: { id: NEW_ID, proposal: {
        source: 'storefront', grantedAt: GRANTED_AT.toISOString(), grants: [],
        tags: [tag], customFields: { preferred: customValue }, expiresAt: Math.floor(Date.now() / 1000) - 1,
      } },
    })] });
    await asSystem(() => h.bus.run(makeCleanupConfirmationSendsCommand(SUB, new Date())));

    expect(h.audits).toMatchObject([{
      action: 'newsletter_subscriber.cleanup_confirmation_sends',
      stateAfter: { changedFields: ['pendingSignup'], removed: 0 },
    }]);
    expectNoAuditValues(h.audits as never, [email, tag, customValue]);
  });
});

describe('double opt-in for an address that has a subscriber already', () => {
  const OLD_TEXT = [{ type: 'text', text: 'Old text' }] as never;
  const NEW_TEXT = [{ type: 'text', text: 'New text' }] as never;
  const grant = (text: never) => ({ code: 'marketing', type: 'marketing' as never, text, language: 'en-US' });
  const record = (text: never) =>
    ({ id: 'rec-1', email: '', subscriberId: SUB, withdrawnAt: null, grantedAt: new Date('2026-01-01T00:00:00Z'), ...grant(text) }) as unknown as Row;
  const again = (overrides: Partial<SubscribeSubscriberPlan> = {}) =>
    plan({ subscriberId: SUB, isNew: false, ...overrides });
  const granting = (text: never, grantedAt = GRANTED_AT) => ({
    consents: { source: 'storefront' as const, grantedAt, grants: [grant(text)], salesChannelId: null as string | null },
  });

  it.each(['public', 'account'] as const)('asks an unsubscribed address again (%s), and the new link alone confirms it', async (entry) => {
    const earlier = new Date('2026-01-01T00:00:00Z');
    const h = harness({
      subscribers: [subscriber({ status: 'unsubscribed', confirmedAt: earlier })],
      suppressions: [{ id: SUPPRESSION_ID, email: EMAIL, reason: 'unsubscribe', detail: null }],
    });
    const { subscriber: written, confirmation } = await asSystem(() =>
      h.bus.run(makeSubscribeSubscriberCommand(again({ entry }))),
    );
    expect(written).toMatchObject({ status: 'pending', previousStatus: 'unsubscribed' });
    expect(confirmation?.signupId).toEqual(expect.any(String));
    expect(h.subscribers()[0]!['confirmedAt']).toEqual(earlier);
    expect(h.suppressions()).toHaveLength(1);

    // The link of the sign-up the unsubscribe ended.
    await asSystem(() => h.bus.run(makeConfirmSubscriberCommand({ subscriberId: SUB })));
    expect(h.subscribers()[0]!['status']).toBe('pending');

    await asSystem(() =>
      h.bus.run(makeConfirmSubscriberCommand({ subscriberId: SUB, signupId: confirmation!.signupId })),
    );
    expect(h.subscribers()[0]).toMatchObject({ status: 'active', pendingSignup: null });
    expect((h.subscribers()[0]!['confirmedAt'] as Date).getTime()).toBeGreaterThan(earlier.getTime());
    expect(h.suppressions()).toHaveLength(0);
  });

  it('keeps a bounce suppression through the confirmation', async () => {
    const h = harness({
      subscribers: [subscriber({ status: 'pending', confirmedAt: null })],
      suppressions: [{ id: SUPPRESSION_ID, email: EMAIL, reason: 'bounce', detail: null }],
    });
    await asSystem(() => h.bus.run(makeConfirmSubscriberCommand({ subscriberId: SUB })));
    expect(h.suppressions()).toHaveLength(1);
  });

  it.each([
    ['public', 'double'],
    ['account', 'double'],
    ['public', 'single'],
    ['account', 'single'],
  ] as const)('sends nothing to an address that bounced or complained and keeps its status (%s, %s opt-in)', async (entry, mode) => {
    for (const reason of ['bounce', 'complaint'])
      for (const status of ['deactivated', 'unsubscribed', 'pending'] as const) {
        const h = harness({
          subscribers: [subscriber({ status })],
          suppressions: [{ id: SUPPRESSION_ID, email: EMAIL, reason, detail: null }],
        });
        const { applied, confirmation } = await asSystem(() =>
          h.bus.run(makeSubscribeSubscriberCommand(again({ entry, mode, ...granting(NEW_TEXT) }))),
        );
        expect({ applied, confirmation }).toEqual({ applied: false, confirmation: null });
        expect(h.subscribers()[0]!['status']).toBe(status);
        expect(h.consents()).toHaveLength(0);
        expect(h.audits).toHaveLength(0);
      }
  });

  it.each(['public', 'operator'] as const)('sends nothing to a new address that bounced before (%s)', async (entry) => {
    const h = harness({ suppressions: [{ id: SUPPRESSION_ID, email: EMAIL, reason: 'bounce', detail: null }] });
    const { subscriber: written, confirmation } = await asSystem(() =>
      h.bus.run(makeSubscribeSubscriberCommand(plan({ entry }))),
    );
    expect(written.status).toBe('pending');
    expect(confirmation).toBeNull();
  });

  it('asks an address an operator deactivated to confirm', async () => {
    const h = harness({ subscribers: [subscriber({ status: 'deactivated' })] });
    const { subscriber: written, confirmation } = await asSystem(() => h.bus.run(makeSubscribeSubscriberCommand(again())));
    expect(written.status).toBe('pending');
    expect(confirmation).not.toBeNull();
  });

  it("neither limits nor counts an operator's entries", async () => {
    const h = harness({ subscribers: [subscriber({ status: 'pending', confirmedAt: null })] });
    const enter = async (entry: 'public' | 'operator') =>
      (await asSystem(() => h.bus.run(makeSubscribeSubscriberCommand(again({ entry }))))).confirmation;
    for (let n = 0; n < 5; n += 1) expect(await enter('operator')).not.toBeNull();
    for (let n = 0; n < 5; n += 1) expect(await enter('public')).not.toBeNull();
    expect(await enter('public')).toBeNull();
    expect(await enter('operator')).not.toBeNull();
  });

  it('activates it at once when an operator enters it', async () => {
    const h = harness({ subscribers: [subscriber({ status: 'unsubscribed' })] });
    const { subscriber: written, confirmation } = await asSystem(() =>
      h.bus.run(makeSubscribeSubscriberCommand(again({ entry: 'operator' }))),
    );
    expect(written.status).toBe('active');
    expect(confirmation).toBeNull();
  });

  it('leaves an active address and its consents as they are until the link is followed, then records the changed text', async () => {
    const before = record(OLD_TEXT);
    const h = harness({ subscribers: [subscriber()], consents: [before] });
    const { subscriber: written, confirmation } = await asSystem(() =>
      h.bus.run(makeSubscribeSubscriberCommand(again(granting(NEW_TEXT)))),
    );
    expect(written).toMatchObject({ status: 'active', previousStatus: 'active' });
    expect(confirmation?.signupId).toEqual(expect.any(String));
    expect(h.subscribers()[0]!['consentAt']).toEqual(new Date('2026-01-01T00:00:00Z'));
    expect(h.consents()).toEqual([before]);
    expect(h.audits.at(-1)).toMatchObject({ stateAfter: { status: 'active', awaitingConfirmation: true } });

    const confirm = () =>
      asSystem(() => h.bus.run(makeConfirmSubscriberCommand({ subscriberId: SUB, signupId: confirmation!.signupId })));
    await confirm();
    expect(h.consents()).toHaveLength(2);
    expect(h.consents()[1]).toMatchObject({ code: 'marketing', text: NEW_TEXT, grantedAt: GRANTED_AT });
    expect(h.subscribers()[0]).toMatchObject({ status: 'active', consentAt: GRANTED_AT, pendingSignup: null });
    expect(h.audits.at(-1)).toMatchObject({ stateAfter: { status: 'active', consentCodes: ['marketing'] } });

    await confirm();
    expect(h.consents()).toHaveLength(2);
    expectNoValues(h.audits);
  });

  it('records no consent whose text the address already gave', async () => {
    const h = harness({ subscribers: [subscriber()], consents: [record(OLD_TEXT)] });
    const { confirmation } = await asSystem(() =>
      h.bus.run(makeSubscribeSubscriberCommand(again(granting(OLD_TEXT)))),
    );
    await asSystem(() =>
      h.bus.run(makeConfirmSubscriberCommand({ subscriberId: SUB, signupId: confirmation!.signupId })),
    );
    expect(h.consents()).toHaveLength(1);
  });

  describe('the sales channel of a consent and the language of the subscriber (issue #3176)', () => {
    const CHANNEL_A = '00000000-0000-4000-8000-00000031760a';
    const CHANNEL_B = '00000000-0000-4000-8000-00000031760b';
    const inChannel = (salesChannelId: string | null) => ({ consents: { ...granting(OLD_TEXT).consents, salesChannelId } });
    const signUpAndFollow = async (h: ReturnType<typeof harness>, overrides: Partial<SubscribeSubscriberPlan>) => {
      const { confirmation } = await asSystem(() => h.bus.run(makeSubscribeSubscriberCommand(again(overrides))));
      await asSystem(() => h.bus.run(makeConfirmSubscriberCommand({ subscriberId: SUB, signupId: confirmation!.signupId })));
    };

    it('records the same text again when it is given in another channel, and once per channel', async () => {
      const h = harness({ subscribers: [subscriber()], consents: [{ ...record(OLD_TEXT), salesChannelId: CHANNEL_A } as Row] });
      await signUpAndFollow(h, inChannel(CHANNEL_A));
      expect(h.consents()).toHaveLength(1);
      await signUpAndFollow(h, inChannel(CHANNEL_B));
      await signUpAndFollow(h, inChannel(CHANNEL_B));
      expect(h.consents().map((row) => row['salesChannelId'])).toEqual([CHANNEL_A, CHANNEL_B]);
      expect(h.audits.map((entry) => (entry['stateAfter'] as Record<string, unknown>)['consentSalesChannelId'])).toEqual([
        undefined, undefined, undefined, CHANNEL_B, undefined, undefined,
      ]);
    });

    it('takes no earlier record of an unknown channel for a consent in this one', async () => {
      const h = harness({ subscribers: [subscriber()], consents: [record(OLD_TEXT)] });
      await signUpAndFollow(h, inChannel(CHANNEL_A));
      expect(h.consents().map((row) => row['salesChannelId'] ?? null)).toEqual([null, CHANNEL_A]);
    });

    it('sets the language when the link is followed, keeps it when a sign-up names none, and lets the latest win', async () => {
      const h = harness({ subscribers: [subscriber({ language: 'pl-PL' })] });
      const { confirmation } = await asSystem(() => h.bus.run(makeSubscribeSubscriberCommand(again({ language: 'en-US' }))));
      expect(h.subscribers()[0]!['language']).toBe('pl-PL');
      await asSystem(() => h.bus.run(makeConfirmSubscriberCommand({ subscriberId: SUB, signupId: confirmation!.signupId })));
      expect(h.subscribers()[0]!['language']).toBe('en-US');
      expect(h.audits.at(-1)).toMatchObject({ stateAfter: { language: 'en-US', previousLanguage: 'pl-PL' } });

      await signUpAndFollow(h, { language: null });
      expect(h.subscribers()[0]!['language']).toBe('en-US');
      expect(h.audits.at(-1)!['stateAfter']).not.toHaveProperty('language');
    });

    it('under single opt-in a public form fills in a language and does not change one, and the account changes it', async () => {
      const h = harness({ subscribers: [subscriber()] });
      const signUp = (language: string, entry: 'public' | 'account') =>
        asSystem(() => h.bus.run(makeSubscribeSubscriberCommand(again({ mode: 'single', entry, language }))));
      await signUp('pl-PL', 'public');
      expect(h.subscribers()[0]!['language']).toBe('pl-PL');
      await signUp('en-US', 'public');
      expect(h.subscribers()[0]!['language']).toBe('pl-PL');
      expect(h.audits.at(-1)!['stateAfter']).not.toHaveProperty('language');
      await signUp('en-US', 'account');
      expect(h.subscribers()[0]!['language']).toBe('en-US');
    });

    it("records an operator's language and channel at once, with the codes before and after", async () => {
      const h = harness({ subscribers: [subscriber()] });
      await asSystem(() =>
        h.bus.run(makeSubscribeSubscriberCommand(again({ entry: 'operator', language: 'pl-PL', ...inChannel(CHANNEL_A) }))),
      );
      expect(h.subscribers()[0]!['language']).toBe('pl-PL');
      expect(h.consents()[0]).toMatchObject({ salesChannelId: CHANNEL_A });
      expect(h.audits).toMatchObject([
        { stateAfter: { language: 'pl-PL', previousLanguage: null, consentSalesChannelId: CHANNEL_A } },
      ]);
    });

    it('confirms a sign-up that waited since before both were kept, and leaves both unknown', async () => {
      const proposal = {
        source: 'storefront' as const, grantedAt: GRANTED_AT.toISOString(), grants: [grant(OLD_TEXT)], tags: [], customFields: {},
      };
      const h = harness({
        subscribers: [subscriber({ status: 'pending', confirmedAt: null, pendingSignup: { id: NEW_ID, proposal } })],
      });
      await asSystem(() => h.bus.run(makeConfirmSubscriberCommand({ subscriberId: SUB, signupId: NEW_ID })));
      expect(h.subscribers()[0]).toMatchObject({ status: 'active' });
      expect(h.subscribers()[0]!['language'] ?? null).toBeNull();
      expect(h.consents()).toMatchObject([{ code: 'marketing', salesChannelId: null }]);
    });
  });

  it('ends a waiting sign-up with the subscription', async () => {
    const h = harness({ subscribers: [subscriber()] });
    await asSystem(() => h.bus.run(makeSubscribeSubscriberCommand(again(granting(NEW_TEXT)))));
    await asSystem(() => h.bus.run(makeUnsubscribeSubscriberCommand({ subscriberId: SUB })));
    expect(h.subscribers()[0]).toMatchObject({ status: 'unsubscribed', pendingSignup: null });
  });

  it.each(['public', 'account'] as const)('records what a waiting address asked only when its own link is followed (%s)', async (entry) => {
    const h = harness({ subscribers: [subscriber({ status: 'pending', confirmedAt: null, consentAt: null })] });
    const signUp = async (text: never, grantedAt = GRANTED_AT) =>
      (await asSystem(() => h.bus.run(makeSubscribeSubscriberCommand(again({ entry, ...granting(text, grantedAt) }))))).confirmation!.signupId;
    const confirm = (signupId: string | null) =>
      asSystem(() => h.bus.run(makeConfirmSubscriberCommand({ subscriberId: SUB, signupId })));

    const first = await signUp(OLD_TEXT);
    // Sent once more, it is the same sign-up: the links of both e-mails work, and the first time counts.
    expect(await signUp(OLD_TEXT, new Date(GRANTED_AT.getTime() + 60_000))).toBe(first);
    const other = await signUp(NEW_TEXT);
    expect(other).not.toBe(first);
    expect(h.consents()).toHaveLength(0);

    expect((await confirm(first)).applied).toBe(false);
    expect((await confirm(null)).applied).toBe(false);
    expect((await confirm(other)).applied).toBe(true);
    expect(h.consents()).toHaveLength(1);
    expect(h.consents()[0]).toMatchObject({ code: 'marketing', text: NEW_TEXT, grantedAt: GRANTED_AT });
    expect(h.subscribers()[0]).toMatchObject({ status: 'active', consentAt: GRANTED_AT, pendingSignup: null });
  });

  it('reuses the waiting signup ID after its first link expiry is recorded', async () => {
    const h = harness({ subscribers: [subscriber({ status: 'pending', confirmedAt: null })] });
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const signUp = (at: Date) => asSystem(() => h.bus.run(makeSubscribeSubscriberCommand(again({ ...granting(OLD_TEXT, at), confirmationExpiresAt: exp }))));
    const first = (await signUp(GRANTED_AT)).confirmation!.signupId!;
    expect(h.subscribers()[0]!['pendingSignup']).toMatchObject({ id: first, proposal: { expiresAt: exp } });
    expect((await signUp(new Date(GRANTED_AT.getTime() + 60_000))).confirmation?.signupId).toBe(first);
  });

  it('records the queued link expiry in the subscribe write even if the email is never delivered', async () => {
    const h = harness({ subscribers: [subscriber({ status: 'pending', confirmedAt: null })] });
    const expiresAt = Math.floor(Date.now() / 1000) + 3600;
    const { confirmation } = await asSystem(() => h.bus.run(makeSubscribeSubscriberCommand(again({ confirmationExpiresAt: expiresAt }))));

    expect(confirmation).toEqual({ signupId: expect.any(String), expiresAt });
    expect(h.subscribers()[0]!['pendingSignup']).toMatchObject({
      id: confirmation!.signupId,
      proposal: { expiresAt },
    });
    expect(h.audits).toHaveLength(1);
    await asSystem(() => h.bus.run(makeCleanupConfirmationSendsCommand(SUB, new Date((expiresAt + 1) * 1000))));
    expect(h.subscribers()[0]!['pendingSignup']).toEqual({ id: confirmation!.signupId, expired: true });
  });

  it('keeps the greatest expiry of repeated confirmations for the same signup', async () => {
    const h = harness({ subscribers: [subscriber({ status: 'pending', confirmedAt: null })] });
    const base = Math.floor(Date.now() / 1000) + 3600;
    const signUp = (confirmationExpiresAt: number, at: Date) =>
      asSystem(() => h.bus.run(makeSubscribeSubscriberCommand(again({ ...granting(OLD_TEXT, at), confirmationExpiresAt }))));
    const first = (await signUp(base + 3600, GRANTED_AT)).confirmation!.signupId;
    const second = (await signUp(base, new Date(GRANTED_AT.getTime() + 60_000))).confirmation!.signupId;

    expect(second).toBe(first);
    expect(h.subscribers()[0]!['pendingSignup']).toMatchObject({ id: first, proposal: { expiresAt: base + 3600 } });
  });

  it('rejects a cleaned pending signup after token verification but keeps an operator entry confirmable', async () => {
    const expiresAt = Math.floor(Date.now() / 1000) - 1;
    const h = harness({ subscribers: [subscriber({ status: 'pending', confirmedAt: null })] });
    const { confirmation } = await asSystem(() => h.bus.run(makeSubscribeSubscriberCommand(again({
      ...granting(NEW_TEXT), confirmationExpiresAt: expiresAt,
    }))));
    await asSystem(() => h.bus.run(makeCleanupConfirmationSendsCommand(SUB, new Date())));
    const before = h.audits.length;
    const subscribers = new NewsletterSubscriberService({ emFactory: () => h.em, commandBus: h.bus } as NewsletterSubscriberServiceDeps);

    expect(await asSystem(() => subscribers.confirm(SUB, confirmation!.signupId))).toEqual({ ok: false });
    expect((await asSystem(() => h.bus.run(makeConfirmSubscriberCommand({ subscriberId: SUB, signupId: confirmation!.signupId })))).applied).toBe(false);
    expect(h.subscribers()[0]!['status']).toBe('pending');
    expect(h.consents()).toHaveLength(0);
    expect(h.audits).toHaveLength(before);

    h.subscribers()[0]!['pendingSignup'] = { id: confirmation!.signupId };
    expect(await asSystem(() => subscribers.confirm(SUB, confirmation!.signupId))).toEqual({ ok: true });
    expect(h.subscribers()[0]!['status']).toBe('active');
  });

  it('does not reuse an expired legacy signup ID after a shorter replacement link is cleaned', async () => {
    const legacy = {
      source: 'storefront' as const, grantedAt: GRANTED_AT.toISOString(), grants: [grant(OLD_TEXT)], tags: [], customFields: {},
      salesChannelId: null, subscriberLanguage: null,
    };
    const h = harness({ subscribers: [subscriber({ status: 'pending', confirmedAt: null, pendingSignup: { id: NEW_ID, proposal: legacy } })] });
    const now = Math.floor(Date.now() / 1000);
    const expiresAt = now + 3600;
    const oldLink = new NewsletterTokenHelper('test-newsletter-secret').mint('confirm', { id: SUB, signupId: NEW_ID }, now + 7200, 0);
    const { confirmation } = await asSystem(() => h.bus.run(makeSubscribeSubscriberCommand(again({
      ...granting(OLD_TEXT, new Date(GRANTED_AT.getTime() + 60_000)), confirmationExpiresAt: expiresAt,
    }))));
    expect(confirmation?.signupId).toBe(NEW_ID);
    await asSystem(() => h.bus.run(makeCleanupConfirmationSendsCommand(SUB, new Date((expiresAt + 1) * 1000))));
    expect(h.subscribers()[0]!['pendingSignup']).toEqual({ id: NEW_ID, expired: true });
    expect(new NewsletterTokenHelper('test-newsletter-secret').verify(oldLink, 'confirm', expiresAt + 1)).toEqual({ id: SUB, signupId: NEW_ID });
    const subscribers = new NewsletterSubscriberService({ emFactory: () => h.em, commandBus: h.bus } as NewsletterSubscriberServiceDeps);
    expect(await asSystem(() => subscribers.confirm(SUB, NEW_ID))).toEqual({ ok: false });
    expect(h.consents()).toHaveLength(0);

    const fresh = await asSystem(() => h.bus.run(makeSubscribeSubscriberCommand(again({
      ...granting(OLD_TEXT, new Date(GRANTED_AT.getTime() + 120_000)), confirmationExpiresAt: expiresAt + 7200,
    }))));
    expect(fresh.confirmation?.signupId).not.toBe(NEW_ID);
  });

  it('keeps the later expiry when an older confirmation job runs after it', async () => {
    const h = harness({ subscribers: [subscriber({ status: 'pending', confirmedAt: null })] });
    const olderExpiry = Math.floor(Date.now() / 1000) + 3600;
    const laterExpiry = olderExpiry + 3600;
    const signupId = (await asSystem(() => h.bus.run(makeSubscribeSubscriberCommand(again({
      ...granting(OLD_TEXT), confirmationExpiresAt: laterExpiry,
    }))))).confirmation!.signupId!;
    await asSystem(() => h.bus.run(makeSubscribeSubscriberCommand(again({
      ...granting(OLD_TEXT, new Date(GRANTED_AT.getTime() + 60_000)), confirmationExpiresAt: olderExpiry,
    }))));
    expect(h.subscribers()[0]!['pendingSignup']).toMatchObject({ id: signupId, proposal: { expiresAt: laterExpiry } });
  });

  it('retains the latest expiry when confirmation jobs run in increasing order', async () => {
    const h = harness({ subscribers: [subscriber({ status: 'pending', confirmedAt: null })] });
    const olderExpiry = Math.floor(Date.now() / 1000) + 3600;
    const laterExpiry = olderExpiry + 3600;
    const signupId = (await asSystem(() => h.bus.run(makeSubscribeSubscriberCommand(again({
      ...granting(OLD_TEXT), confirmationExpiresAt: olderExpiry,
    }))))).confirmation!.signupId!;
    await asSystem(() => h.bus.run(makeSubscribeSubscriberCommand(again({
      ...granting(OLD_TEXT, new Date(GRANTED_AT.getTime() + 60_000)), confirmationExpiresAt: laterExpiry,
    }))));
    expect(h.subscribers()[0]!['pendingSignup']).toMatchObject({ id: signupId, proposal: { expiresAt: laterExpiry } });
  });

  it.each(['active', 'pending'] as const)(
    'keeps an identical repeated %s signup intact when cleanup runs before its queued delivery',
    async (status) => {
      const h = harness({
        subscribers: [subscriber({ status, ...(status === 'pending' ? { confirmedAt: null } : {}) })],
      });
      const freshExpiry = Math.floor(Date.now() / 1000) + 3600;
      const signUp = (confirmationExpiresAt: number) => asSystem(() => h.bus.run(makeSubscribeSubscriberCommand(again({
        ...granting(OLD_TEXT), confirmationExpiresAt,
      }))));
      const first = await signUp(freshExpiry - 7200);
      const signupId = first.confirmation!.signupId!;
      const waiting = h.subscribers()[0]!['pendingSignup'] as {
        id: string;
        proposal: Record<string, unknown>;
      };
      const proposalData = { ...waiting.proposal };

      const repeated = await signUp(freshExpiry);
      expect(repeated.confirmation?.signupId).toBe(signupId);
      expect(repeated.confirmation).not.toBeNull();

      await asSystem(() => h.bus.run(makeCleanupConfirmationSendsCommand(SUB, new Date())));
      expect(h.subscribers()[0]!['pendingSignup']).toMatchObject({
        id: signupId,
        proposal: { ...proposalData, expiresAt: freshExpiry },
      });
    },
  );

  it("gives an operator's entry a link of its own, which confirms nothing a form asked", async () => {
    const h = harness({ subscribers: [subscriber({ status: 'pending', confirmedAt: null })] });
    const enter = async (entry: 'public' | 'operator', text: never) =>
      (await asSystem(() => h.bus.run(makeSubscribeSubscriberCommand(again({ entry, ...granting(text) }))))).confirmation!.signupId;
    const asked = await enter('public', OLD_TEXT);
    const entered = await enter('operator', NEW_TEXT);
    expect(entered).not.toBe(asked);
    expect(h.consents()).toHaveLength(1);
    await asSystem(() => h.bus.run(makeConfirmSubscriberCommand({ subscriberId: SUB, signupId: entered })));
    expect(h.consents().map((row) => row['text'])).toEqual([NEW_TEXT]);
  });

  it.each(['active', 'pending', 'unsubscribed'] as const)('sends a %s address at most five confirmations a day', async (status) => {
    const h = harness({ subscribers: [subscriber({ status })] });
    const signUpAt = (at: Date) =>
      asSystem(() => h.bus.run(makeSubscribeSubscriberCommand(again(granting(NEW_TEXT, at)))));
    const minute = (n: number) => new Date(GRANTED_AT.getTime() + n * 60_000);
    let last: string | null = null;
    for (let n = 0; n < 5; n += 1) last = (await signUpAt(minute(n))).confirmation!.signupId;
    expect((await signUpAt(minute(5))).confirmation).toBeNull();
    // The link that went out last still belongs to the sign-up that waits.
    expect((h.subscribers()[0]!['pendingSignup'] as { id: string } | null)?.id ?? null).toBe(last);
    expect((await signUpAt(minute(24 * 60))).confirmation).not.toBeNull();
  });
});

describe('newsletter_subscriber.link_account', () => {
  const ACCOUNT = '00000000-0000-4000-8000-0000001381aa';
  const OTHER = '00000000-0000-4000-8000-0000001381ab';
  const ORGANIZATION = '00000000-0000-4000-8000-0000001381ac';
  const owner = { kind: 'customer', customerAccountId: ACCOUNT, organizationId: ORGANIZATION } as const;
  const link = (h: ReturnType<typeof harness>, email = EMAIL) =>
    asSystem(() => h.bus.run(makeLinkSubscriberAccountCommand({ subscriberId: SUB, email, owner })));

  it('gives an ownerless subscriber its account and organisation, once, and names neither in the entry', async () => {
    const h = harness({ subscribers: [subscriber()] });
    expect(await link(h)).toBe(true);
    expect(h.subscribers()[0]).toMatchObject({ customerAccountId: ACCOUNT, organizationId: ORGANIZATION, status: 'active' });
    expect(await link(h)).toBe(false);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: 'newsletter_subscriber.link_account',
      objectId: SUB,
      stateAfter: { changedFields: ['customerAccountId', 'organizationId'] },
    });
    expect(JSON.stringify(h.audits)).not.toContain(ACCOUNT);
    expectNoValues(h.audits);
  });

  it('gives it the subscriber of an account that had the address before, and records that', async () => {
    const h = harness({ subscribers: [subscriber({ customerAccountId: OTHER })] });
    expect(await link(h)).toBe(true);
    expect(h.subscribers()[0]).toMatchObject({ customerAccountId: ACCOUNT, organizationId: ORGANIZATION, status: 'active' });
    expect(h.audits[0]).toMatchObject({ stateAfter: { fromAnotherAccount: true } });
    expect(JSON.stringify(h.audits)).not.toContain(OTHER);
    expectNoValues(h.audits);
  });

  it('leaves a subscriber of another address', async () => {
    const moved = harness({ subscribers: [subscriber()] });
    expect(await link(moved, 'somebody-else@example.test')).toBe(false);
    expect(moved.audits).toHaveLength(0);
  });
});

describe('newsletter_subscriber.unsubscribe (issue #1381)', () => {
  it('leaves a subscriber the named account does not own', async () => {
    const h = harness({ subscribers: [subscriber()] });
    const command = makeUnsubscribeSubscriberCommand({ subscriberId: SUB, ownedBy: UNKNOWN });
    expect(await asSystem(() => h.bus.run(command))).toEqual({ ok: false, unsubscribed: null });
    expect(h.subscribers()[0]!['status']).toBe('active');
    expect(h.audits).toHaveLength(0);
  });

  it('unsubscribes, writes the suppression and records whether a reason was given, never its text', async () => {
    const h = harness({ subscribers: [subscriber()] });
    const result = await asSystem(() =>
      h.bus.run(makeUnsubscribeSubscriberCommand({ subscriberId: SUB, reason: REASON })),
    );

    expect(result).toEqual({ ok: true, unsubscribed: { subscriberId: SUB, email: EMAIL } });
    expect(h.suppressions()).toMatchObject([{ email: EMAIL, reason: 'unsubscribe' }]);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: 'newsletter_subscriber.unsubscribe',
      objectId: SUB,
      stateAfter: { status: 'unsubscribed', hasReason: true, withdrawnConsentCount: 0 },
    });
    expectNoValues(h.audits);
  });

  it('records nothing for an already-unsubscribed subscriber or an unknown id', async () => {
    const h = harness({ subscribers: [subscriber({ status: 'unsubscribed' })] });
    expect(await asSystem(() => h.bus.run(makeUnsubscribeSubscriberCommand({ subscriberId: SUB })))).toEqual({
      ok: true,
      unsubscribed: null,
    });
    expect(await asSystem(() => h.bus.run(makeUnsubscribeSubscriberCommand({ subscriberId: UNKNOWN })))).toEqual({
      ok: false,
      unsubscribed: null,
    });
    expect(h.audits).toHaveLength(0);
  });
});

describe('newsletter_suppression.bounce / .complaint (issue #1381)', () => {
  it('deactivates the subscriber and files the entry under it, the reason code only', async () => {
    const h = harness({ subscribers: [subscriber()] });
    await asSystem(() =>
      h.bus.run(
        makeSuppressSubscriberCommand({
          email: EMAIL,
          reason: 'complaint',
          detail: REASON,
          target: { objectType: 'newsletter_subscriber', objectId: SUB },
        }),
      ),
    );

    expect(h.subscribers()[0]!['status']).toBe('deactivated');
    expect(h.suppressions()).toMatchObject([{ email: EMAIL, reason: 'complaint' }]);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: 'newsletter_suppression.complaint',
      objectType: 'newsletter_subscriber',
      objectId: SUB,
      stateAfter: { reason: 'complaint' },
    });
    expectNoValues(h.audits);
  });

  it('files an address with no subscriber under the suppression row it creates', async () => {
    const h = harness();
    await asSystem(() =>
      h.bus.run(
        makeSuppressSubscriberCommand({
          email: EMAIL,
          reason: 'bounce',
          target: { objectType: 'newsletter_suppression', objectId: SUPPRESSION_ID, exists: false },
        }),
      ),
    );

    expect(h.suppressions()).toMatchObject([{ id: SUPPRESSION_ID, email: EMAIL, reason: 'bounce' }]);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: 'newsletter_suppression.bounce',
      objectType: 'newsletter_suppression',
      objectId: SUPPRESSION_ID,
    });
    expectNoValues(h.audits);
  });

  it('refuses 409 and records nothing when a subscriber appeared after the plan', async () => {
    const h = harness({ subscribers: [subscriber()] });
    await expect(
      asSystem(() =>
        h.bus.run(
          makeSuppressSubscriberCommand({
            email: EMAIL,
            reason: 'bounce',
            target: { objectType: 'newsletter_suppression', objectId: SUPPRESSION_ID, exists: false },
          }),
        ),
      ),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(h.audits).toHaveLength(0);
  });
});

describe('newsletter_subscriber.deactivate (issue #1381)', () => {
  it('deactivates a subscriber at the expected version and records exactly one entry', async () => {
    const h = harness({ subscribers: [subscriber()] });
    const result = await asSystem(() =>
      h.bus.run(makeDeactivateSubscriberCommand({ subscriberId: SUB, expectedVersion: 2 })),
    );

    expect(result.status).toBe('deactivated');
    expect(result.version).toBe(3);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: 'newsletter_subscriber.deactivate',
      objectId: SUB,
      stateAfter: { status: 'deactivated' },
    });
  });

  it('refuses 409 for a stale version and 404 for an unknown or malformed id, recording nothing', async () => {
    const h = harness({ subscribers: [subscriber()] });
    await expect(
      asSystem(() => h.bus.run(makeDeactivateSubscriberCommand({ subscriberId: SUB, expectedVersion: 1 }))),
    ).rejects.toMatchObject({ statusCode: 409 });
    for (const subscriberId of [UNKNOWN, 'not-a-uuid']) {
      await expect(
        asSystem(() => h.bus.run(makeDeactivateSubscriberCommand({ subscriberId, expectedVersion: 2 }))),
      ).rejects.toMatchObject({ statusCode: 404 });
    }
    expect(h.subscribers()[0]!['status']).toBe('active');
    expect(h.audits).toHaveLength(0);
  });
});

describe('newsletter_subscriber.delete (issue #1381)', () => {
  it('deletes the subscriber, keeps the address suppressed and records one entry, the status before only', async () => {
    const h = harness({ subscribers: [subscriber()] });
    await asSystem(() => h.bus.run(makeDeleteSubscriberCommand({ subscriberId: SUB, archive: NO_PROOFS.archive })));

    expect(h.subscribers()).toHaveLength(0);
    expect(h.suppressions()).toMatchObject([{ email: EMAIL, reason: 'unsubscribe', detail: 'deleted' }]);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: 'newsletter_subscriber.delete',
      objectType: 'newsletter_subscriber',
      objectId: SUB,
      stateBefore: { status: 'active', consentRecordCount: 0 },
      stateAfter: NOTHING_ARCHIVED,
    });
    expectNoValues(h.audits);
  });

  it('answers 404 for an unknown id and records nothing', async () => {
    const h = harness();
    await expect(
      asSystem(() => h.bus.run(makeDeleteSubscriberCommand({ subscriberId: UNKNOWN, archive: NO_PROOFS.archive }))),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(h.audits).toHaveLength(0);
  });

  it('hands the subscriber to the proof archive before it is deleted, and records what the archive answered (#3755)', async () => {
    const h = harness({ subscribers: [subscriber()] });
    const proofs = proofArchive({ archived: 2, alreadyArchived: 1, noticeIds: ['n-1'] }, h.subscribers);
    const result = await asSystem(() => h.bus.run(makeDeleteSubscriberCommand({ subscriberId: SUB, archive: proofs.archive })));

    expect(proofs.calls).toEqual([{ ids: [SUB], ending: 'subscriber_deleted', present: true }]);
    expect(result).toEqual({ noticeIds: ['n-1'] });
    expect(h.subscribers()).toHaveLength(0);
    expect(h.audits[0]).toMatchObject({
      action: 'newsletter_subscriber.delete',
      stateAfter: { archived: 2, alreadyArchived: 1, notArchived: 0, reason: null, notices: 1 },
    });
    expectNoValues(h.audits);
  });

  it('deletes the subscriber without a usable key, and the entry says how many consents were not kept and why (#3755)', async () => {
    const h = harness({ subscribers: [subscriber()] });
    const proofs = proofArchive({ notArchived: 3, reason: 'no_encryption_key' });
    await asSystem(() => h.bus.run(makeDeleteSubscriberCommand({ subscriberId: SUB, archive: proofs.archive })));

    expect(h.subscribers()).toHaveLength(0);
    expect(h.audits[0]).toMatchObject({
      stateAfter: { archived: 0, alreadyArchived: 0, notArchived: 3, reason: 'no_encryption_key', notices: 0 },
    });
  });

  it('does not reach the archive for an unknown id (#3755)', async () => {
    const h = harness();
    const proofs = proofArchive();
    await expect(
      asSystem(() => h.bus.run(makeDeleteSubscriberCommand({ subscriberId: UNKNOWN, archive: proofs.archive }))),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(proofs.calls).toEqual([]);
  });

  it('records no entry when the delete fails — before #1381 the entry was written first', async () => {
    const h = harness({ subscribers: [subscriber()], failFlush: true });
    await expect(asSystem(() => h.bus.run(makeDeleteSubscriberCommand({ subscriberId: SUB, archive: NO_PROOFS.archive })))).rejects.toThrow(
      'flush failed',
    );
    expect(h.audits).toHaveLength(0);
  });
});

/** An operator-created subscriber's consent input: recorded, never enforced (FR-023). */
const ADMIN_CONSENTS = { codes: [], source: 'api', enforce: false } as const;

describe('the services run every subscriber write on the bus (issue #1381)', () => {
  function services(
    h: ReturnType<typeof harness>,
    events: string[] = [],
    resolveSubmission: NewsletterSubscriberServiceDeps['consentCatalog']['resolveSubmission'] = async () => ({
      missing: [],
      grants: [],
    }),
  ) {
    const subscribers = new NewsletterSubscriberService({
      emFactory: () => h.em,
      optIn: { resolveMode: async () => 'single' } as never,
      resolveDefaultChannelId: async () => DEFAULT_CHANNEL,
      confirmationEmail: { deliver: async () => ({ status: 'not_due' }) },
      customerAccounts: { findVerifiedByEmails: async () => [] },
      commandBus: h.bus,
      consentCatalog: { resolveSubmission },
      emitEvent: (name) => events.push(name),
    });
    const admin = new NewsletterSubscriberAdminService(
      () => h.em,
      h.bus,
      { runningOf: async () => ({ owned: [], sameAddress: null }), verifiedBy: async () => null },
      { proofs: NO_PROOFS.archive, notices: { dispatch: async () => undefined }, proofKept: () => true },
    );
    return { subscribers, admin };
  }

  it('subscribe, unsubscribe, deactivate and delete each record one entry and never call the audit log by hand', async () => {
    const h = harness();
    const events: string[] = [];
    const { subscribers, admin } = services(h, events);

    await asSystem(() =>
      subscribers.subscribe({ email: ` ${EMAIL.toUpperCase()} `, salesChannelId: null, consents: ADMIN_CONSENTS }),
    );
    const id = h.subscribers()[0]!.id;
    await asSystem(() => subscribers.subscribe({ email: EMAIL, salesChannelId: null, consents: ADMIN_CONSENTS }));
    await asSystem(() => subscribers.unsubscribe(id, REASON));
    await asSystem(() => subscribers.unsubscribe(id, REASON));
    const sub = h.subscribers()[0]!;
    sub['status'] = 'active';
    await asSystem(() => admin.deactivate(id, sub['version'] as number));
    await asSystem(() => admin.remove(id));

    expect(h.audits.map((entry) => entry['action'])).toEqual([
      'newsletter_subscriber.subscribe',
      'newsletter_subscriber.resubscribe',
      'newsletter_subscriber.unsubscribe',
      'newsletter_subscriber.deactivate',
      'newsletter_subscriber.delete',
    ]);
    expect(new Set(h.audits.map((entry) => entry['objectId']))).toEqual(new Set([id]));
    expect(events).toEqual(['newsletter.subscribed.v1', 'newsletter.subscribed.v1', 'newsletter.unsubscribed.v1']);
    expectNoValues(h.audits);
  });

  it('refuses a submission missing a required consent 422 before anything is read or written (FR-008)', async () => {
    const h = harness();
    const events: string[] = [];
    const asked: Array<Record<string, unknown>> = [];
    const { subscribers } = services(h, events, async (submission) => {
      asked.push({ ...submission });
      return { missing: ['b_terms', 'a_marketing'], grants: [] };
    });

    await expect(
      asSystem(() =>
        subscribers.subscribe({
          email: EMAIL,
          salesChannelId: null,
          consents: { codes: ['x'], language: 'pl-PL', source: 'storefront', enforce: true },
        }),
      ),
    ).rejects.toMatchObject({
      statusCode: 422,
      code: 'NEWSLETTER_CONSENT_REQUIRED',
      details: { missingConsentCodes: ['b_terms', 'a_marketing'] },
    });
    // The system-default channel when the subscriber names none (FR-003).
    expect(asked).toEqual([{ channelId: DEFAULT_CHANNEL, language: 'pl-PL', codes: ['x'], enforce: true }]);
    expect(h.subscribers()).toHaveLength(0);
    expect(h.audits).toHaveLength(0);
    expect(events).toEqual([]);
  });

  it('resolves the consents for the explicit consent channel, else the subscriber channel', async () => {
    const h = harness();
    const asked: string[] = [];
    const { subscribers } = services(h, [], async (submission) => {
      asked.push(submission.channelId);
      return { missing: [], grants: [] };
    });
    const other = '00000000-0000-4000-8000-0000001381dd';
    await asSystem(() =>
      subscribers.subscribe({ email: EMAIL, salesChannelId: other, consents: { ...ADMIN_CONSENTS } }),
    );
    await asSystem(() =>
      subscribers.subscribe({
        email: EMAIL,
        salesChannelId: null,
        consents: { ...ADMIN_CONSENTS, channelId: other },
      }),
    );
    expect(asked).toEqual([other, other]);
  });

  it('confirm runs the Command only for a pending subscriber: unknown, malformed and repeated links run nothing', async () => {
    const h = harness({ subscribers: [subscriber({ status: 'pending', confirmedAt: null })] });
    const { subscribers } = services(h);

    expect(await asSystem(() => subscribers.confirm(SUB))).toEqual({ ok: true });
    expect(await asSystem(() => subscribers.confirm(SUB))).toEqual({ ok: true });
    expect(await asSystem(() => subscribers.confirm(UNKNOWN))).toEqual({ ok: false });
    expect(await asSystem(() => subscribers.confirm('not-a-uuid'))).toEqual({ ok: false });

    expect(h.subscribers()[0]!['status']).toBe('active');
    expect(h.audits.map((entry) => entry['action'])).toEqual(['newsletter_subscriber.confirm']);
  });

  it('suppress files an address with no subscriber under a suppression id and no address', async () => {
    const h = harness();
    const { subscribers } = services(h);
    await asSystem(() => subscribers.suppress(EMAIL.toUpperCase(), 'bounce'));

    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: 'newsletter_suppression.bounce',
      objectType: 'newsletter_suppression',
      objectId: h.suppressions()[0]!.id,
    });
    expectNoValues(h.audits);
  });
});

/**
 * `specs/196-newsletter-consents/` T076, T088 — the consent records ride the
 * existing subscriber Commands, and their audit states name codes and counts
 * only (FR-011, `contracts/commands-and-audit.md` §2, §4): never the text, the
 * language, the address, a reason or a tenant anchor.
 */
describe('consent records in the subscriber Commands (feature 196)', () => {
  const S_EMAIL = 's196@example.test';
  const S_TEXT = 'S196-CONSENT-TEXT';
  const S_LANGUAGE = 'xx-S196';
  const S_REASON = 'S196-REASON';
  const S_ORG = '19400000-0000-4000-8000-0000000000aa';
  const S_ACCOUNT = '19400000-0000-4000-8000-0000000000ab';
  const SENTINELS = [S_EMAIL, S_TEXT, S_LANGUAGE, S_REASON, S_ORG];
  const DEF_A = '19400000-0000-4000-8000-0000000000d1';
  const DEF_B = '19400000-0000-4000-8000-0000000000d2';

  const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: S_TEXT }] }] } as const;
  const grant = (code: string) => ({ code, type: 'marketing' as const, text: doc as never, language: S_LANGUAGE });
  const definitions = (): Row[] => [
    { id: DEF_A, email: '', code: 'b_terms', firstGrantedAt: null },
    { id: DEF_B, email: '', code: 'a_marketing', firstGrantedAt: new Date('2026-01-01T00:00:00Z') },
  ];
  const record = (overrides: Record<string, unknown> = {}): Row =>
    ({
      id: `19400000-0000-4000-8000-${String(Math.random()).slice(2, 14).padEnd(12, '0')}`,
      email: '',
      subscriberId: SUB,
      code: 'a_marketing',
      type: 'marketing',
      text: doc,
      language: S_LANGUAGE,
      grantedAt: GRANTED_AT,
      source: 'storefront',
      withdrawnAt: null,
      ...overrides,
    }) as Row;

  it('writes one record per grant when the link is followed, sets consentAt and stamps first_granted_at once; codes only in the entries', async () => {
    const h = harness({ definitions: definitions() });
    const { confirmation } = await asSystem(() =>
      h.bus.run(
        makeSubscribeSubscriberCommand(
          plan({
            entry: 'account',
            email: S_EMAIL,
            owner: { kind: 'customer', customerAccountId: S_ACCOUNT, organizationId: S_ORG },
            consents: { source: 'account', salesChannelId: null, grantedAt: GRANTED_AT, grants: [grant('b_terms'), grant('a_marketing')] },
          }),
        ),
      ),
    );

    // Nobody has said yet that the address is theirs.
    expect(h.consents()).toHaveLength(0);
    expect(h.subscribers()[0]!['consentAt'] ?? null).toBeNull();
    expect(h.definitions().find((d) => d.id === DEF_A)!['firstGrantedAt']).toBeNull();
    await asSystem(() =>
      h.bus.run(makeConfirmSubscriberCommand({ subscriberId: NEW_ID, signupId: confirmation!.signupId })),
    );

    expect(h.consents()).toHaveLength(2);
    expect(h.consents()[0]).toMatchObject({
      subscriberId: NEW_ID,
      code: 'b_terms',
      language: S_LANGUAGE,
      grantedAt: GRANTED_AT,
      source: 'account',
    });
    expect(h.subscribers()[0]!['consentAt']).toEqual(GRANTED_AT);
    expect(h.definitions().find((d) => d.id === DEF_A)!['firstGrantedAt']).toEqual(GRANTED_AT);
    // Stamped once: an earlier grant keeps its date.
    expect(h.definitions().find((d) => d.id === DEF_B)!['firstGrantedAt']).toEqual(new Date('2026-01-01T00:00:00Z'));
    expect(h.audits[0]).toMatchObject({
      stateAfter: { status: 'pending', source: 'storefront', consentSource: 'account', consentCodes: ['a_marketing', 'b_terms'], awaitingConfirmation: true },
    });
    expect(h.audits[1]).toMatchObject({
      stateAfter: { status: 'active', consentSource: 'account', consentCodes: ['a_marketing', 'b_terms'] },
    });
    expect(Object.keys(h.audits[0]!['stateAfter'] as object).sort()).toEqual([
      'awaitingConfirmation',
      'consentCodes',
      'consentSource',
      'source',
      'status',
    ]);
    expectNoAuditValues(h.audits as never, SENTINELS);
  });

  it('a submission that records nothing leaves consentAt alone (FR-012), new or existing', async () => {
    const fresh = harness();
    await asSystem(() => fresh.bus.run(makeSubscribeSubscriberCommand(plan({ mode: 'single' }))));
    expect(fresh.subscribers()[0]!['consentAt'] ?? null).toBeNull();
    expect(fresh.consents()).toHaveLength(0);

    const before = new Date('2025-05-05T00:00:00Z');
    const known = harness({ subscribers: [subscriber({ status: 'unsubscribed', consentAt: before })] });
    await asSystem(() =>
      known.bus.run(makeSubscribeSubscriberCommand(plan({ subscriberId: SUB, isNew: false, mode: 'single' }))),
    );
    expect(known.subscribers()[0]!['consentAt']).toEqual(before);
  });

  it('resubscribe appends records, keeps the earlier ones and moves consentAt to the new grant', async () => {
    const earlier = record({ withdrawnAt: new Date('2026-06-01T00:00:00Z') });
    const h = harness({
      subscribers: [subscriber({ email: S_EMAIL, status: 'unsubscribed' })],
      consents: [earlier],
      definitions: definitions(),
    });
    await asSystem(() =>
      h.bus.run(
        makeSubscribeSubscriberCommand(
          plan({
            subscriberId: SUB,
            isNew: false,
            email: S_EMAIL,
            mode: 'single',
            consents: { source: 'cms-block', salesChannelId: null, grantedAt: GRANTED_AT, grants: [grant('a_marketing')] },
          }),
        ),
      ),
    );
    expect(h.consents()).toHaveLength(2);
    expect(h.consents()[0]).toBe(earlier);
    expect(h.subscribers()[0]!['consentAt']).toEqual(GRANTED_AT);
    expect(h.audits[0]).toMatchObject({
      action: 'newsletter_subscriber.resubscribe',
      stateAfter: { consentSource: 'cms-block', consentCodes: ['a_marketing'] },
    });
    expectNoAuditValues(h.audits as never, SENTINELS);
  });

  it('confirm no longer touches consentAt (FR-013)', async () => {
    const h = harness({ subscribers: [subscriber({ status: 'pending', confirmedAt: null, consentAt: null })] });
    await asSystem(() => h.bus.run(makeConfirmSubscriberCommand({ subscriberId: SUB })));
    expect(h.subscribers()[0]!['status']).toBe('active');
    expect(h.subscribers()[0]!['consentAt']).toBeNull();
  });

  it('unsubscribe withdraws every open record at the unsubscribe time and counts them (FR-027)', async () => {
    const closed = record({ withdrawnAt: new Date('2026-06-01T00:00:00Z') });
    const h = harness({
      subscribers: [subscriber({ email: S_EMAIL })],
      consents: [record(), record({ code: 'b_terms' }), closed],
    });
    await asSystem(() => h.bus.run(makeUnsubscribeSubscriberCommand({ subscriberId: SUB, reason: S_REASON })));

    const unsubscribedAt = h.subscribers()[0]!['unsubscribedAt'];
    expect(unsubscribedAt).toBeInstanceOf(Date);
    const open = h.consents().filter((row) => row !== closed);
    expect(open.map((row) => row['withdrawnAt'])).toEqual([unsubscribedAt, unsubscribedAt]);
    expect(closed['withdrawnAt']).toEqual(new Date('2026-06-01T00:00:00Z'));
    expect(h.consents()).toHaveLength(3);
    expect(h.audits[0]).toMatchObject({
      stateAfter: { status: 'unsubscribed', hasReason: true, withdrawnConsentCount: 2 },
    });
    expectNoAuditValues(h.audits as never, SENTINELS);
  });

  it('a repeated unsubscribe changes no record (US5-2)', async () => {
    const withdrawn = record({ withdrawnAt: new Date('2026-06-01T00:00:00Z') });
    const h = harness({ subscribers: [subscriber({ status: 'unsubscribed' })], consents: [withdrawn] });
    await asSystem(() => h.bus.run(makeUnsubscribeSubscriberCommand({ subscriberId: SUB })));
    expect(withdrawn['withdrawnAt']).toEqual(new Date('2026-06-01T00:00:00Z'));
    expect(h.audits).toHaveLength(0);
  });

  it('delete counts the records the foreign key erases with the subscriber (FR-028)', async () => {
    const h = harness({ subscribers: [subscriber({ email: S_EMAIL })], consents: [record(), record()] });
    await asSystem(() => h.bus.run(makeDeleteSubscriberCommand({ subscriberId: SUB, archive: NO_PROOFS.archive })));
    expect(h.audits[0]).toMatchObject({
      action: 'newsletter_subscriber.delete',
      stateBefore: { status: 'active', consentRecordCount: 2 },
      stateAfter: NOTHING_ARCHIVED,
    });
    expectNoAuditValues(h.audits as never, SENTINELS);
  });

  it('erase_for_account deletes the account’s subscribers, suppresses their addresses and records counts only (FR-029)', async () => {
    const other = subscriber({ id: NEW_ID, email: 's196-other@example.test', customerAccountId: null });
    const h = harness({
      subscribers: [subscriber({ email: S_EMAIL, customerAccountId: S_ACCOUNT, organizationId: S_ORG }), other],
      consents: [record(), record({ code: 'b_terms' })],
    });
    const result = await asSystem(() => h.bus.run(makeEraseSubscribersForAccountCommand({ customerAccountId: S_ACCOUNT, erasure: ERASURE_GRANT, archive: NO_PROOFS.archive })));

    expect(result).toEqual({ deletedSubscribers: 1, deletedConsentRecords: 2, noticeIds: [] });
    expect(h.subscribers()).toEqual([other]);
    expect(h.suppressions()).toMatchObject([{ email: S_EMAIL, reason: 'unsubscribe', detail: 'erased' }]);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: 'newsletter_subscriber.erase_for_account',
      objectType: 'customer_account',
      objectId: S_ACCOUNT,
      stateBefore: null,
      stateAfter: { deletedSubscribers: 1, deletedConsentRecords: 2, ...NOTHING_ARCHIVED },
    });
    expectNoAuditValues(h.audits as never, SENTINELS);
  });

  it('erase_for_account hands every subscriber it erases to the proof archive, once and before the delete (#3755)', async () => {
    const second = subscriber({ id: NEW_ID, email: 's196-second@example.test', customerAccountId: S_ACCOUNT, organizationId: S_ORG });
    const kept = subscriber({ id: UNKNOWN, email: 's196-kept@example.test', customerAccountId: S_ACCOUNT, organizationId: S_ORG });
    const h = harness({
      subscribers: [subscriber({ email: S_EMAIL, customerAccountId: S_ACCOUNT, organizationId: S_ORG }), second, kept],
      consents: [record()],
    });
    const proofs = proofArchive({ archived: 1, notArchived: 1, reason: 'encryption_key_unusable', noticeIds: ['n-1', 'n-2'] }, h.subscribers);
    const result = await asSystem(() =>
      h.bus.run(
        makeEraseSubscribersForAccountCommand({ customerAccountId: S_ACCOUNT, erasure: ERASURE_GRANT, archive: proofs.archive, keep: new Set([UNKNOWN]) }),
      ),
    );

    expect(proofs.calls).toEqual([{ ids: [SUB, NEW_ID], ending: 'anonymized', present: true }]);
    expect(result).toEqual({ deletedSubscribers: 2, deletedConsentRecords: 1, noticeIds: ['n-1', 'n-2'] });
    expect(h.subscribers()).toEqual([kept]);
    expect(h.audits[0]).toMatchObject({
      stateAfter: {
        deletedSubscribers: 2,
        deletedConsentRecords: 1,
        archived: 1,
        alreadyArchived: 0,
        notArchived: 1,
        reason: 'encryption_key_unusable',
        notices: 2,
      },
    });
    expectNoAuditValues(h.audits as never, SENTINELS);
  });

  it('erase_for_account keeps an existing suppression and records nothing when the account has no subscriber', async () => {
    const h = harness({
      subscribers: [subscriber({ email: S_EMAIL, customerAccountId: S_ACCOUNT })],
      suppressions: [{ id: SUPPRESSION_ID, email: S_EMAIL, reason: 'bounce', detail: null }],
    });
    await asSystem(() => h.bus.run(makeEraseSubscribersForAccountCommand({ customerAccountId: S_ACCOUNT, erasure: ERASURE_GRANT, archive: NO_PROOFS.archive })));
    expect(h.suppressions()).toMatchObject([{ id: SUPPRESSION_ID, reason: 'bounce' }]);

    const none = harness();
    expect(
      await asSystem(() => none.bus.run(makeEraseSubscribersForAccountCommand({ customerAccountId: S_ACCOUNT, erasure: ERASURE_GRANT, archive: NO_PROOFS.archive }))),
    ).toEqual({ deletedSubscribers: 0, deletedConsentRecords: 0, noticeIds: [] });
    expect(none.audits).toHaveLength(0);
  });
});
