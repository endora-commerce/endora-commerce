import { randomBytes } from 'node:crypto';
import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it } from 'vitest';
import {
  CUSTOMER_ACCOUNT_ANONYMIZED_EVENT,
  CustomerAccountAnonymizedEventV1Schema,
  type CustomerAccountAnonymizedEventV1,
} from '@endora-commerce/contracts';
import { CommandBus } from '@endora-commerce/platform/commands';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import { CustomerCommunicationConsentProof } from '../entities/customer-communication-consent-proof.entity.js';
import { ConsentProofAddressCodec } from '../services/consent-proof-address-codec.js';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { sealedErasureGrants } from '@endora-commerce/test-kit/command-middleware';
import { CustomerAccount } from '../entities/customer-account.entity.js';
import { CustomerCommunicationConsent } from '../entities/customer-communication-consent.entity.js';
import { CustomerAccountCommandService } from '../services/customer-account-command-port.js';

/**
 * `customer_account.anonymized` as a Command (`specs/186-aggregate-ports/` T047, T050, issue
 * #1822), run by `customerAccountCommandPort.anonymize` on the **real** `CommandBus` over an
 * in-memory EntityManager — until 0.113.0 it was the lifecycle port's hand-audited transaction,
 * and these cases were that service's.
 *
 * `customer_account.anonymized.v1` (`specs/170-forms-module/` contracts/events-and-webhook.md §3,
 * research R-17): the port announces the irreversible step once, after the Command has committed,
 * so a module holding data attributed to the account can erase it in the same sweep step. An
 * account that was already anonymised announces nothing.
 *
 * Issue #802: the write and its audit row commit in one transaction, and the announcement follows
 * the commit, so a failed commit leaves the account unscrubbed, still due and unannounced. Under
 * the sweep's system scope the entry has no actor.
 */

const ACCOUNT_ID = '00000000-0000-4000-8000-0000000c0a01';
const ORGANIZATION_ID = '00000000-0000-4000-8000-0000000c0a02';

/**
 * The erasure as the composition declares it (`specs/189-command-middleware/` D-296.12): the bus
 * binds the grant `ctx.erasureGrant('customer_account.anonymized')` hands this module.
 */
const ERASURE = { action: 'customer_account.anonymized', moduleId: 'customer_accounts' } as const;

const CONSENT_ENDED = new Date('2025-06-01T00:00:00Z');
/** One consent still active, whose last e-mail was sent, and one withdrawn. */
const consents = () =>
  [
    { id: '00000000-0000-4000-8000-0000000c0b01', provenanceKind: 'order', provenanceId: ORGANIZATION_ID, withdrawnAt: null, withdrawalSource: null, lastEmailAt: new Date('2025-05-01T00:00:00Z') },
    { id: '00000000-0000-4000-8000-0000000c0b02', provenanceKind: null, provenanceId: null, withdrawnAt: CONSENT_ENDED, withdrawalSource: 'email_link', lastEmailAt: null },
  ].map((own) =>
    Object.assign(new CustomerCommunicationConsent(), {
      customerAccountId: ACCOUNT_ID,
      purposeCode: 'product_reviews.review_invitation',
      salesChannelId: '00000000-0000-4000-8000-0000000c0c01',
      grantedAt: new Date('2025-04-01T00:00:00Z'),
      source: 'checkout',
      language: 'pl-PL',
      senderName: 'Shop Ltd.',
      text: 'I agree',
      notice: 'You can withdraw',
      privacyPolicyUrl: 'https://shop.example/privacy',
      ...own,
    }),
  );

function harness(
  options: {
    failCommit?: boolean;
    withoutGrant?: boolean;
    storedValues?: number;
    consents?: CustomerCommunicationConsent[];
    proofAddressCodec?: () => ConsentProofAddressCodec | null;
    proofRetentionYears?: () => Promise<number>;
  } = {},
) {
  const proofs: CustomerCommunicationConsentProof[] = [];
  let storedValues = options.storedValues ?? 0;
  const steps: string[] = [];
  const emitted: CustomerAccountAnonymizedEventV1[] = [];
  const audited: Array<{ action: string; actorAdminUserId: string | null; stateBefore: unknown; stateAfter: unknown }> = [];
  const account = Object.assign(Object.create(CustomerAccount.prototype) as CustomerAccount, {
    id: ACCOUNT_ID,
    organizationId: ORGANIZATION_ID,
    email: 'ada@example.com',
    firstName: 'Ada',
    lastName: 'Lovelace',
    role: 'admin',
    passwordHash: 'hash',
    anonymizedAt: null,
    deletedAt: new Date('2026-01-01T00:00:00Z'),
    customFieldValues: { birthday: '1990-01-01', nickname: 'Ada' },
  });
  const em: EntityManager = {
    findOne: async (entity: unknown, where: Record<string, unknown>) => {
      if (entity !== CustomerAccount) throw new Error('unexpected entity');
      return where['id'] === ACCOUNT_ID ? account : null;
    },
    flush: async () => {
      steps.push('flush');
    },
    find: async (entity: unknown, where: unknown, findOptions: unknown) => {
      if (entity !== CustomerCommunicationConsent) throw new Error('unexpected entity');
      expect(where).toEqual({ customerAccountId: ACCOUNT_ID });
      // An e-mail or a withdrawal recorded meanwhile waits, or is in the proof.
      expect(findOptions).toMatchObject({ lockMode: LockMode.PESSIMISTIC_WRITE });
      return options.consents ?? [];
    },
    persist: (row: unknown) => {
      if (!(row instanceof CustomerCommunicationConsentProof)) throw new Error('unexpected entity');
      proofs.push(row);
    },
    // Issue #3627 — the value store's rows, deleted in SQL.
    execute: async (statement: string, params: unknown[]) => {
      expect(statement).toMatch(/^delete from "customer_account_value_changes"/);
      expect(params).toEqual([ACCOUNT_ID]);
      steps.push('delete-values');
      const rows = Array.from({ length: storedValues }, (_, index) => ({ id: String(index) }));
      storedValues = 0;
      return rows;
    },
    nativeDelete: async (entity: unknown, where: unknown) => {
      if (entity !== CustomerCommunicationConsent) throw new Error('unexpected entity');
      expect(where).toEqual({ customerAccountId: ACCOUNT_ID });
      steps.push('delete-consents');
      return options.consents?.length ?? 0;
    },
    fork: () => em,
    transactional: async <T>(work: (tem: EntityManager) => Promise<T>): Promise<T> => {
      steps.push('begin');
      const result = await work(em);
      if (options.failCommit) {
        steps.push('rollback');
        throw new Error('commit failed');
      }
      steps.push('commit');
      return result;
    },
  } as unknown as EntityManager;
  const audit = {
    record: async (entry: { action: string }) => {
      steps.push(`audit-outside-transaction:${entry.action}`);
    },
    recordWithin: (
      tem: EntityManager,
      entry: { action: string; actorAdminUserId: string | null; stateBefore: unknown; stateAfter: unknown },
    ) => {
      steps.push(`audit:${entry.action}${tem === em ? '' : ':foreign-em'}`);
      audited.push(entry);
    },
  } as unknown as AuditPort;
  const events = { run: async <T>(fn: () => Promise<T>) => fn(), emit: () => undefined };
  const grants = sealedErasureGrants([ERASURE]);
  const commandBus = new CommandBus({ em } as never, audit, events as never, { erasureGrants: grants.registry });
  const unwired = (): never => {
    throw new Error('not used by anonymize');
  };
  const port = new CustomerAccountCommandService({
    commandBus,
    emFactory: () => em,
    twoFactorEnrolments: async () => new Set<string>(),
    organizationFacts: unwired,
    personalOrganizations: { provisionFor: unwired, assertMembershipAllowedWithin: unwired },
    sessions: { destroyAllForCustomer: unwired },
    afterCommit: unwired,
    proofAddressCodec: options.proofAddressCodec,
    proofRetentionYears: options.proofRetentionYears ?? (async () => 6),
    ...(options.withoutGrant ? {} : { anonymization: grants.grantOf(ERASURE.action) }),
    announceAnonymized: async (payload: CustomerAccountAnonymizedEventV1) => {
      steps.push('emit');
      emitted.push(payload);
    },
  });
  // The retention sweep runs in a system scope.
  const service = {
    anonymize: (id: string) => withSystemScope('customer_accounts anonymize test', () => port.anonymize(id)),
  };
  return { service, steps, emitted, account, audited, proofs };
}

describe('customer_account.anonymized — the anonymisation event', () => {
  it('runs only with its erasure grant: without it the bus refuses the scrub, which writes and announces nothing (189 D-296.12)', async () => {
    const { service, steps, emitted, account, audited } = harness({ withoutGrant: true });
    await expect(service.anonymize(ACCOUNT_ID)).rejects.toMatchObject({ code: 'COMMAND_ERASURE_UNBOUND' });
    expect(steps).toEqual([]);
    expect(audited).toEqual([]);
    expect(emitted).toEqual([]);
    expect(account.anonymizedAt).toBeNull();
  });

  it('names the event as the contract does', () => {
    expect(CUSTOMER_ACCOUNT_ANONYMIZED_EVENT).toBe('customer_account.anonymized.v1');
  });

  it('emits once on the transition, after the scrub and its audit row commit, with the account and its organisation', async () => {
    const { service, steps, emitted, audited } = harness({ consents: consents() });

    await service.anonymize(ACCOUNT_ID);

    expect(steps).toEqual([
      'begin',
      'flush',
      'delete-values',
      'flush',
      'delete-consents',
      'audit:customer_account.anonymized',
      'commit',
      'emit',
    ]);
    // The sweep's system scope: the entry names no administrator.
    expect(audited[0]!.actorAdminUserId).toBeNull();
    expect(emitted).toHaveLength(1);
    const event = CustomerAccountAnonymizedEventV1Schema.parse(emitted[0]);
    expect(event).toMatchObject({ customerAccountId: ACCOUNT_ID, organizationId: ORGANIZATION_ID });
    expect(event.eventId).not.toBe('');
  });

  it('emits nothing for an account that is already anonymised', async () => {
    const { service, emitted } = harness();

    await service.anonymize(ACCOUNT_ID);
    await service.anonymize(ACCOUNT_ID);

    expect(emitted).toHaveLength(1);
  });

  it('carries no e-mail, name or other personal data in the payload', async () => {
    const { service, emitted } = harness();
    await service.anonymize(ACCOUNT_ID);
    expect(Object.keys(emitted[0]!).sort()).toEqual(['customerAccountId', 'eventId', 'occurredAt', 'organizationId']);
  });

  it('announces nothing when the transaction does not commit (#802)', async () => {
    const { service, steps, emitted } = harness({ failCommit: true });

    await expect(service.anonymize(ACCOUNT_ID)).rejects.toThrow('commit failed');

    expect(emitted).toEqual([]);
    expect(steps).not.toContain('emit');
  });
});

describe('customer_account.anonymized — the scrub (#802)', () => {
  it('clears every custom field value (owner ruling Q1)', async () => {
    const { service, account } = harness();

    await service.anonymize(ACCOUNT_ID);

    expect(account.customFieldValues).toEqual({});
  });

  it('records no e-mail, name or custom field value in its audit row (owner ruling Q2)', async () => {
    const { service, audited } = harness();

    await service.anonymize(ACCOUNT_ID);

    expect(audited).toHaveLength(1);
    expect(audited[0]!.stateBefore).toEqual({
      anonymizedAt: null,
      customFieldKeys: ['birthday', 'nickname'],
      hadBlockReason: false,
      communicationConsentCount: 0,
    });
    const serialized = JSON.stringify([audited[0]!.stateBefore, audited[0]!.stateAfter]);
    for (const personal of ['ada@example.com', 'Ada', 'Lovelace', '1990-01-01']) {
      expect(serialized).not.toContain(personal);
    }
  });
});

describe('customer_account.anonymized — the proofs of the consents (#3020)', () => {
  const codec = () => ConsentProofAddressCodec.from(randomBytes(32).toString('base64'), []);

  it('moves each consent to the archive as it was shown, and ends an active one with the anonymisation', async () => {
    const { service, account, proofs, steps } = harness({ consents: consents() });
    await service.anonymize(ACCOUNT_ID);
    const shown = {
      purposeCode: 'product_reviews.review_invitation',
      senderName: 'Shop Ltd.',
      text: 'I agree',
      notice: 'You can withdraw',
      privacyPolicyUrl: 'https://shop.example/privacy',
      language: 'pl-PL',
      source: 'checkout',
      archivedAt: account.anonymizedAt,
    };
    expect(proofs).toMatchObject([
      { ...shown, id: consents()[0]!.id, provenanceKind: 'order', provenanceId: ORGANIZATION_ID, endedAt: account.anonymizedAt, ending: 'anonymized' },
      { ...shown, id: consents()[1]!.id, provenanceId: null, endedAt: CONSENT_ENDED, ending: 'email_link', deleteAfter: new Date('2032-01-01T12:00:00Z') },
    ]);
    expect(JSON.stringify(proofs)).not.toContain(ACCOUNT_ID);
    expect(steps).toContain('delete-consents');
  });

  it('keeps the address of the account, not of its scrub, encrypted for each proof; and the entry says so without it', async () => {
    const current = codec()!;
    const { service, account, proofs, audited } = harness({ consents: consents(), proofAddressCodec: () => current });
    account.email = 'Ada@Example.com';
    await service.anonymize(ACCOUNT_ID);
    expect(proofs.map((proof) => current.open(proof.addressEnvelope, proof.id))).toEqual(['ada@example.com', 'ada@example.com']);
    expect(audited[0]!.stateBefore).toMatchObject({ communicationConsentCount: 2, consentProofAddress: 'encrypted' });
    expect(JSON.stringify([proofs, audited]).toLowerCase()).not.toContain('ada@example.com');
  });

  it('keeps the proofs without the address when no key is configured', async () => {
    const { service, proofs, audited } = harness({ consents: consents(), proofAddressCodec: () => null });
    await service.anonymize(ACCOUNT_ID);
    expect(proofs.map((proof) => proof.addressEnvelope)).toEqual([null, null]);
    expect(audited[0]!.stateBefore).toMatchObject({ consentProofAddress: 'not_kept' });
  });

  it('changes nothing when the key cannot be used: the address could not be put back later', async () => {
    const { service, steps, proofs, emitted } = harness({
      consents: consents(),
      proofAddressCodec: () => ConsentProofAddressCodec.from('not-a-key', []),
    });
    await expect(service.anonymize(ACCOUNT_ID)).rejects.toThrow(/SETTINGS_SECRET_ENCRYPTION_KEY/);
    expect(steps).not.toContain('commit');
    expect(proofs).toEqual([]);
    expect(emitted).toEqual([]);
  });

  it('dates the proofs by the period of the shop, and changes nothing while it cannot be read (#3938)', async () => {
    const short = harness({ consents: consents(), proofRetentionYears: async () => 2 });
    await short.service.anonymize(ACCOUNT_ID);
    expect(short.proofs[1]!.deleteAfter).toEqual(new Date('2028-01-01T12:00:00Z'));

    const unreadable = harness({ consents: consents(), proofRetentionYears: () => Promise.reject(new Error('unreadable')) });
    await expect(unreadable.service.anonymize(ACCOUNT_ID)).rejects.toThrow('unreadable');
    expect(unreadable.steps).not.toContain('commit');
    expect(unreadable.proofs).toEqual([]);
  });

  it('asks for no key when the account has no consents, so one that cannot be used holds nothing up', async () => {
    const { service, steps, account } = harness({ proofAddressCodec: () => ConsentProofAddressCodec.from('not-a-key', []) });
    await service.anonymize(ACCOUNT_ID);
    expect(account.anonymizedAt).not.toBeNull();
    expect(steps).toContain('commit');
    expect(steps).not.toContain('delete-consents');
  });
});

describe('customer_account.anonymized — the block reason (#843)', () => {
  const REASON = 'Ada threatened the courier';

  it('erases the block reason and keeps the block, recording only that a reason existed', async () => {
    const { service, account, audited } = harness();
    const blockedAt = new Date('2026-03-04T05:06:07Z');
    Object.assign(account, { blockedAt, blockSource: 'staff', blockReason: REASON });

    await service.anonymize(ACCOUNT_ID);

    expect(account.blockReason).toBeNull();
    expect(account.blockedAt).toBe(blockedAt);
    expect(account.blockSource).toBe('staff');
    expect(audited).toHaveLength(1);
    expect(audited[0]!.stateBefore).toMatchObject({ hadBlockReason: true });
    expect(JSON.stringify([audited[0]!.stateBefore, audited[0]!.stateAfter])).not.toContain(REASON);
  });

  it('finishes an account anonymised before #843 once, without announcing it again', async () => {
    const { service, account, audited, emitted } = harness();
    const anonymizedAt = new Date('2026-04-05T06:07:08Z');
    Object.assign(account, { anonymizedAt, customFieldValues: {}, blockReason: REASON });

    await service.anonymize(ACCOUNT_ID);
    await service.anonymize(ACCOUNT_ID);

    expect(account.blockReason).toBeNull();
    expect(account.anonymizedAt).toBe(anonymizedAt);
    expect(audited).toHaveLength(1);
    expect(audited[0]!.stateBefore).toEqual({
      anonymizedAt: anonymizedAt.toISOString(),
      customFieldKeys: [],
      hadBlockReason: true,
    });
    expect(emitted).toEqual([]);
  });
});

describe('customer_account.anonymized — finishing an earlier scrub (#843, design #923 §2.3)', () => {
  it('U-5 — finishes an account anonymised before #802 that has custom field values and no block reason', async () => {
    const { service, account, audited, emitted, steps } = harness();
    const anonymizedAt = new Date('2026-01-02T03:04:05Z');
    Object.assign(account, { anonymizedAt, blockReason: null });

    await service.anonymize(ACCOUNT_ID);

    expect(account.customFieldValues).toEqual({});
    expect(account.anonymizedAt).toBe(anonymizedAt);
    expect(audited).toHaveLength(1);
    expect(audited[0]!.stateBefore).toEqual({
      anonymizedAt: anonymizedAt.toISOString(),
      customFieldKeys: ['birthday', 'nickname'],
      hadBlockReason: false,
    });
    expect(steps).toContain('flush');
    expect(emitted).toEqual([]);
  });

  it('U-6 — a fully scrubbed account gives no write, no row and no announcement', async () => {
    const { service, account, audited, emitted, steps } = harness();
    Object.assign(account, { anonymizedAt: new Date('2026-01-02T03:04:05Z'), customFieldValues: {}, blockReason: null });

    await service.anonymize(ACCOUNT_ID);

    expect(audited).toEqual([]);
    expect(emitted).toEqual([]);
    expect(steps).not.toContain('flush');
  });
});


describe('customer_account.anonymized — the preferred language (#652, D-292)', () => {
  it('erases the preferred language with the rest of the personal data, and records no tag', async () => {
    const { service, account, audited } = harness();
    Object.assign(account, { preferredLanguage: 'pl-PL' });

    await service.anonymize(ACCOUNT_ID);

    expect(account.preferredLanguage).toBeNull();
    expect(audited).toHaveLength(1);
    expect(JSON.stringify([audited[0]!.stateBefore, audited[0]!.stateAfter])).not.toContain('pl-PL');
  });

  it('finishes an account anonymised before #652 that still holds a language, once and unannounced', async () => {
    const { service, account, audited, emitted } = harness();
    const anonymizedAt = new Date('2026-05-06T07:08:09Z');
    Object.assign(account, { anonymizedAt, customFieldValues: {}, blockReason: null, preferredLanguage: 'en-US' });

    await service.anonymize(ACCOUNT_ID);
    await service.anonymize(ACCOUNT_ID);

    expect(account.preferredLanguage).toBeNull();
    expect(account.anonymizedAt).toBe(anonymizedAt);
    expect(audited).toHaveLength(1);
    expect(JSON.stringify([audited[0]!.stateBefore, audited[0]!.stateAfter])).not.toContain('en-US');
    expect(emitted).toEqual([]);
  });
});

describe('customer_account.anonymized — the stored values of the history (#3627)', () => {
  it('deletes them in the scrub’s own transaction', async () => {
    const { service, steps } = harness({ storedValues: 2 });
    await service.anonymize(ACCOUNT_ID);
    expect(steps.indexOf('delete-values')).toBeGreaterThan(steps.indexOf('begin'));
    expect(steps.indexOf('delete-values')).toBeLessThan(steps.indexOf('commit'));
  });

  it('finishes an account anonymised earlier that still has a row, once, without announcing it again', async () => {
    const { service, account, audited, emitted } = harness({ storedValues: 1 });
    Object.assign(account, { anonymizedAt: new Date('2026-06-01T00:00:00Z'), customFieldValues: {}, blockReason: null, preferredLanguage: null });
    await service.anonymize(ACCOUNT_ID);
    expect(audited).toHaveLength(1);
    await service.anonymize(ACCOUNT_ID);
    expect(audited).toHaveLength(1);
    expect(emitted).toEqual([]);
  });
});
