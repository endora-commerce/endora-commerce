import { createHash } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { CommandBus } from '@endora-commerce/platform/commands';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import type { CommunicationConsentTextScope } from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CustomerAccount } from '../entities/customer-account.entity.js';
import { CustomerCommunicationConsent } from '../entities/customer-communication-consent.entity.js';
import { CommunicationConsentPurposeRegistry } from './communication-consent-purpose-registry.js';
import { CommunicationConsentService } from './communication-consent-service.js';
import { createConsentWithdrawalLinks, type ConsentLinkSeal } from './consent-withdrawal-links.js';

/**
 * The register's port and its two Commands on the real `CommandBus` over in-memory rows
 * (`specs/215-product-reviews/contracts/communication-consents.md` §§1, 2, 5; T112, T113). The locks, the
 * indexes and the tenant filter are Postgres' and the contract tests' to show.
 */
const ACCOUNT = '00000000-0000-4000-8000-0000000c0a01';
const OTHER_ACCOUNT = '00000000-0000-4000-8000-0000000c0a02';
const CHANNEL = '00000000-0000-4000-8000-0000000c0a03';
const ORDER = '00000000-0000-4000-8000-0000000c0a04';
const CODE = 'product_reviews.review_requests';
const SHOWN = { language: 'en-US', salesChannelId: CHANNEL };
const TEXT = 'SENTINEL-TEXT ask me for a review';
const hashOf = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

/** Keeps a purpose apart from another, as the platform's seal does; it hides nothing. */
const seal: ConsentLinkSeal = {
  seal: (purpose, payload) => Buffer.from(JSON.stringify([purpose, payload])).toString('base64url'),
  open: (purpose, token) => {
    try {
      const [sealedFor, payload] = JSON.parse(Buffer.from(token, 'base64url').toString('utf8')) as [string, string];
      return sealedFor === purpose ? payload : null;
    } catch {
      return null;
    }
  },
};

type Where = Record<string, unknown>;
function matches(row: object, where: Where): boolean {
  return Object.entries(where).every(([key, want]) => {
    const has = (row as Record<string, unknown>)[key] ?? null;
    if (want !== null && typeof want === 'object' && !(want instanceof Date)) {
      const op = want as { $in?: unknown[]; $ne?: unknown };
      if (op.$in !== undefined) return op.$in.includes(has);
      if ('$ne' in op) return has !== op.$ne;
    }
    return has === want;
  });
}

function harness() {
  const accounts = [ACCOUNT, OTHER_ACCOUNT].map((id) =>
    Object.assign(Object.create(CustomerAccount.prototype) as CustomerAccount, { id, deletedAt: null, anonymizedAt: null }),
  );
  const rows: CustomerCommunicationConsent[] = [];
  const reads: unknown[] = [];
  const pool = (entity: unknown): object[] => {
    reads.push(entity);
    if (entity === CustomerAccount) return accounts;
    if (entity === CustomerCommunicationConsent) return rows;
    throw new Error('unexpected entity');
  };
  const em: EntityManager = {
    findOne: async (entity: unknown, where: Where) => pool(entity).find((row) => matches(row, where)) ?? null,
    find: async (entity: unknown, where: Where) => pool(entity).filter((row) => matches(row, where)),
    count: async (entity: unknown, where: Where) => pool(entity).filter((row) => matches(row, where)).length,
    create: (_entity: unknown, data: object) => Object.assign(new CustomerCommunicationConsent(), data),
    persist: (row: CustomerCommunicationConsent) => {
      rows.push(row);
      return em;
    },
    flush: async () => undefined,
    fork: () => em,
    transactional: async <T>(work: (tem: EntityManager) => Promise<T>): Promise<T> => work(em),
  } as unknown as EntityManager;
  const audited: Array<{ action: string; objectId: string; stateBefore: unknown; stateAfter: unknown }> = [];
  const audit = {
    record: async () => {
      throw new Error('audited outside the transaction');
    },
    recordWithin: (_tem: EntityManager, entry: (typeof audited)[number]) => {
      audited.push(entry);
    },
  } as unknown as AuditPort;
  const events = { run: async <T>(fn: () => Promise<T>) => fn(), emit: () => undefined };
  let present = true;
  let text = TEXT;
  const resolveText = vi.fn(async (_shown: CommunicationConsentTextScope) => text);
  const translate = vi.fn(async () => 'Review requests');
  const registry = new CommunicationConsentPurposeRegistry(() => present);
  registry.register({
    code: CODE,
    contributorModuleId: 'product_reviews',
    resolveText,
    labelMessage: { scope: 'product_reviews', key: 'consentPurpose.reviewRequests.label' },
  });
  const links = createConsentWithdrawalLinks(seal);
  const service = new CommunicationConsentService({
    emFactory: () => em,
    commandBus: () => new CommandBus({ em } as never, audit, events as never),
    purposes: registry,
    links,
    translate,
  });
  const inScope = <T>(work: () => Promise<T>) => withSystemScope('customer_accounts consent test', work);
  const grant = (overrides: Record<string, unknown> = {}) =>
    inScope(() =>
      service.grant({
        customerAccountId: ACCOUNT,
        purposeCode: CODE,
        source: 'checkout',
        language: 'pl-PL',
        salesChannelId: CHANNEL,
        textHash: hashOf(TEXT),
        provenance: { kind: 'order', id: ORDER },
        ...overrides,
      }),
    );
  return {
    service,
    rows,
    accounts,
    audited,
    reads,
    resolveText,
    translate,
    links,
    inScope,
    grant,
    setPresent: (value: boolean) => {
      present = value;
    },
    setText: (value: string) => {
      text = value;
    },
  };
}

describe('the communication-consent register', () => {
  let h: ReturnType<typeof harness>;
  beforeEach(() => {
    h = harness();
  });

  it('asks for the text of the channel it is shown on, the same when it is read and when it is granted', async () => {
    h.resolveText.mockImplementation(async ({ language, salesChannelId }) => `${language} on ${salesChannelId}`);
    const shown = { language: 'pl-PL', salesChannelId: CHANNEL };
    const { text, textHash } = await h.inScope(() => h.service.state(ACCOUNT, CODE, shown));
    expect(text).toBe(`pl-PL on ${CHANNEL}`);
    await expect(h.grant({ ...shown, textHash })).resolves.toMatchObject({ active: true });
    await expect(h.grant({ ...shown, salesChannelId: ORDER, textHash })).rejects.toMatchObject({ code: 'COMMUNICATION_CONSENT_TEXT_CHANGED' });
  });

  describe('grant', () => {
    it('stores the text as the contributor resolved it, its hash and where the consent came from', async () => {
      h.setText('A wording this deployment wrote');
      const state = await h.grant({ textHash: hashOf('A wording this deployment wrote') });
      expect(h.resolveText).toHaveBeenCalledWith({ language: 'pl-PL', salesChannelId: CHANNEL });
      expect(h.rows).toHaveLength(1);
      expect(h.rows[0]).toMatchObject({
        customerAccountId: ACCOUNT,
        purposeCode: CODE,
        source: 'checkout',
        salesChannelId: CHANNEL,
        provenanceKind: 'order',
        provenanceId: ORDER,
        language: 'pl-PL',
        text: 'A wording this deployment wrote',
        textHash: hashOf('A wording this deployment wrote'),
        withdrawnAt: null,
        withdrawalSource: null,
      });
      expect(state).toMatchObject({ purposeCode: CODE, active: true, source: 'checkout' });
      expect(state.grantedAt).toEqual(h.rows[0]?.grantedAt);
    });

    it('refuses a text other than the one shown, and writes nothing', async () => {
      h.setText('Changed since');
      await expect(h.grant()).rejects.toMatchObject({ statusCode: 409, code: 'COMMUNICATION_CONSENT_TEXT_CHANGED' });
      expect(h.rows).toEqual([]);
      expect(h.audited).toEqual([]);
    });

    it('writes nothing while one is active, whatever the source', async () => {
      const first = await h.grant();
      const second = await h.grant({ source: 'account', provenance: undefined });
      expect(h.rows).toHaveLength(1);
      expect(h.audited).toHaveLength(1);
      expect(second).toEqual(first);
    });

    it('is a new row after a withdrawal, and both stay', async () => {
      await h.grant();
      await h.inScope(() => h.service.withdraw(ACCOUNT, CODE, 'account'));
      await h.grant({ source: 'account', provenance: undefined });
      expect(h.rows).toHaveLength(2);
      expect(h.rows[0]?.withdrawnAt).toBeInstanceOf(Date);
      expect(h.rows[1]).toMatchObject({ withdrawnAt: null, provenanceKind: null, provenanceId: null });
    });

    it('refuses a language no tag of which fits the column, before anything is read', async () => {
      h.reads.length = 0;
      await expect(h.grant({ language: 'x'.repeat(36) })).rejects.toMatchObject({ statusCode: 422, code: 'VALIDATION_FAILED' });
      expect(h.reads).toEqual([]);
      expect(h.resolveText).not.toHaveBeenCalled();
    });

    it('refuses an account that is gone or deleted', async () => {
      const account = h.accounts[0] as CustomerAccount;
      account.deletedAt = new Date();
      await expect(h.grant()).rejects.toMatchObject({ statusCode: 404, code: 'CUSTOMER_NOT_FOUND' });
      expect(h.rows).toEqual([]);
    });

    it('offers no empty text and no longer one than the register stores', async () => {
      for (const text of ['', '   ', 'a'.repeat(2_001)]) {
        h.setText(text);
        await expect(h.grant({ textHash: hashOf(text) }), JSON.stringify(text.slice(0, 5))).rejects.toMatchObject({
          code: 'COMMUNICATION_CONSENT_PURPOSE_UNAVAILABLE',
        });
      }
      expect(h.rows).toEqual([]);
    });
  });

  describe('a purpose whose module is off, or that nobody declares', () => {
    it.each([
      ['off', CODE],
      ['undeclared', 'gone.purpose'],
    ])('%s: state and grant refuse, and nothing of the contributor is read', async (_name, purposeCode) => {
      h.setPresent(false);
      const refusal = { statusCode: 422, code: 'COMMUNICATION_CONSENT_PURPOSE_UNAVAILABLE' };
      await expect(h.inScope(() => h.service.state(ACCOUNT, purposeCode, SHOWN))).rejects.toMatchObject(refusal);
      await expect(h.grant({ purposeCode })).rejects.toMatchObject(refusal);
      expect(h.resolveText).not.toHaveBeenCalled();
      expect(h.rows).toEqual([]);
    });

    it('is still listed with the stored text and no label, still active for senders, still withdrawable', async () => {
      await h.grant();
      h.resolveText.mockClear();
      h.setPresent(false);
      expect(await h.inScope(() => h.service.listOwn(ACCOUNT, 'en-US'))).toEqual({
        consents: [
          { purposeCode: CODE, label: null, grantedAt: h.rows[0]?.grantedAt.toISOString(), source: 'checkout', text: TEXT },
        ],
        offered: false,
      });
      expect(await h.inScope(() => h.service.activeAmong([ACCOUNT], CODE))).toEqual(new Set([ACCOUNT]));
      await h.inScope(() => h.service.withdraw(ACCOUNT, CODE, 'account'));
      expect(h.rows[0]?.withdrawnAt).toBeInstanceOf(Date);
      expect(h.resolveText).not.toHaveBeenCalled();
      expect(h.translate).not.toHaveBeenCalled();
    });
  });

  it('state answers the current text and hash, and the active grant if there is one', async () => {
    const before = await h.inScope(() => h.service.state(ACCOUNT, CODE, SHOWN));
    expect(before).toEqual({ purposeCode: CODE, active: false, grantedAt: null, source: null, text: TEXT, textHash: hashOf(TEXT) });
    await h.grant();
    const after = await h.inScope(() => h.service.state(ACCOUNT, CODE, SHOWN));
    expect(after).toMatchObject({ active: true, source: 'checkout', grantedAt: h.rows[0]?.grantedAt });
  });

  it('lists only the caller’s active consents, with the label in the language asked for', async () => {
    await h.grant();
    await h.grant({ customerAccountId: OTHER_ACCOUNT });
    await h.inScope(() => h.service.withdraw(OTHER_ACCOUNT, CODE, 'account'));
    const mine = await h.inScope(() => h.service.listOwn(ACCOUNT, 'pl-PL'));
    expect(mine.consents.map((consent) => consent.label)).toEqual(['Review requests']);
    expect(mine.offered).toBe(true);
    expect(h.translate).toHaveBeenCalledWith('product_reviews', 'consentPurpose.reviewRequests.label', 'pl-PL');
    expect((await h.inScope(() => h.service.listOwn(OTHER_ACCOUNT, 'pl-PL'))).consents).toEqual([]);
  });

  it('lists a consent whose label cannot be read without it, and the others whole', async () => {
    await h.grant();
    h.translate.mockRejectedValueOnce(new Error('bundle unreadable'));
    const mine = await h.inScope(() => h.service.listOwn(ACCOUNT, 'pl-PL'));
    expect(mine.consents).toMatchObject([{ purposeCode: CODE, label: null, text: TEXT }]);
  });

  it('withdraw records the time and the source once, and nothing when none is active', async () => {
    await h.inScope(() => h.service.withdraw(ACCOUNT, CODE, 'account'));
    expect(h.audited).toEqual([]);
    await h.grant();
    await h.inScope(() => h.service.withdraw(ACCOUNT, CODE, 'account'));
    await h.inScope(() => h.service.withdraw(ACCOUNT, CODE, 'account'));
    expect(h.rows[0]).toMatchObject({ withdrawalSource: 'account' });
    expect(h.audited.map((entry) => entry.action)).toEqual(['communication_consent.grant', 'communication_consent.withdraw']);
  });

  it('activeAmong answers exactly the accounts with an active consent for that purpose', async () => {
    await h.grant();
    await h.grant({ customerAccountId: OTHER_ACCOUNT });
    await h.inScope(() => h.service.withdraw(OTHER_ACCOUNT, CODE, 'account'));
    const nobody = '00000000-0000-4000-8000-0000000c0aff';
    expect(await h.inScope(() => h.service.activeAmong([ACCOUNT, OTHER_ACCOUNT, nobody], CODE))).toEqual(new Set([ACCOUNT]));
    expect(await h.inScope(() => h.service.activeAmong([ACCOUNT], 'crm.follow_up'))).toEqual(new Set());
    h.reads.length = 0;
    expect(await h.inScope(() => h.service.activeAmong([], CODE))).toEqual(new Set());
    expect(h.reads).toEqual([]);
  });

  it('activeAmong leaves out an account that was deleted, whose consent comes back with a restore', async () => {
    await h.grant();
    await h.grant({ customerAccountId: OTHER_ACCOUNT });
    const account = h.accounts[0] as CustomerAccount;
    account.deletedAt = new Date();
    const active = () => h.inScope(() => h.service.activeAmong([ACCOUNT, OTHER_ACCOUNT], CODE));
    expect(await active()).toEqual(new Set([OTHER_ACCOUNT]));
    account.deletedAt = null;
    expect(await active()).toEqual(new Set([ACCOUNT, OTHER_ACCOUNT]));
  });

  describe('the withdrawal link', () => {
    it('is one token per consent, null with none active, another after a renewal, and is never stored', async () => {
      const tokenOf = () => h.inScope(() => h.service.withdrawalToken(ACCOUNT, CODE));
      expect(await tokenOf()).toBeNull();
      await h.grant();
      const first = await tokenOf();
      expect(await tokenOf()).toEqual(first);
      expect(JSON.stringify(h.rows)).not.toContain(first?.token);
      await h.inScope(() => h.service.withdraw(ACCOUNT, CODE, 'account'));
      expect(await tokenOf()).toBeNull();
      await h.grant();
      expect((await tokenOf())?.token).not.toBe(first?.token);
    });

    it('names each reason a link cannot be used, and reads nothing before the seal opens', async () => {
      const verdict = (body: unknown) => h.service.checkLink(body);
      await h.grant();
      h.reads.length = 0;
      expect(await verdict(undefined)).toBe('unreadable');
      expect(await verdict({ token: 'a'.repeat(513) })).toBe('unreadable');
      expect(await verdict({ token: 'AbC' })).toBe('not_opened');
      expect(await verdict({ token: seal.seal('returns.guest-tracking.v1', h.rows[0]?.id as string) })).toBe('not_opened');
      expect(h.reads).toEqual([]);

      const old = h.links.token(h.rows[0]?.id as string);
      expect(await verdict({ token: old })).toBe('usable');
      await h.inScope(() => h.service.withdraw(ACCOUNT, CODE, 'account'));
      expect(await verdict({ token: old })).toBe('usable');
      await h.grant();
      expect(await verdict({ token: old })).toBe('superseded');
      expect(await verdict({ token: h.links.token('00000000-0000-4000-8000-0000000c0afe') })).toBe('usable');
    });

    it('withdraws the consent it was issued for, once, and never a later one', async () => {
      await h.grant();
      const token = h.links.token(h.rows[0]?.id as string);
      expect(await h.service.withdrawByLink({ token })).toBe('usable');
      expect(h.rows[0]).toMatchObject({ withdrawalSource: 'email_link' });
      const withdrawnAt = h.rows[0]?.withdrawnAt;
      expect(await h.service.withdrawByLink({ token })).toBe('usable');
      expect(h.rows[0]?.withdrawnAt).toBe(withdrawnAt);
      expect(h.audited).toHaveLength(2);
      await h.grant();
      expect(await h.service.withdrawByLink({ token })).toBe('superseded');
      expect(h.rows[1]?.withdrawnAt).toBeNull();
      expect(h.audited).toHaveLength(3);
    });
  });

  it('audits names and codes only: no text, hash, token, language or account', async () => {
    await h.grant();
    const token = h.links.token(h.rows[0]?.id as string);
    await h.service.withdrawByLink({ token });
    expect(h.audited).toHaveLength(2);
    expect(h.audited[0]).toMatchObject({
      objectId: h.rows[0]?.id,
      stateBefore: null,
      stateAfter: { purposeCode: CODE, source: 'checkout', salesChannelId: CHANNEL, provenanceKind: 'order' },
    });
    expect(h.audited[1]).toMatchObject({
      objectId: h.rows[0]?.id,
      stateAfter: { purposeCode: CODE, withdrawalSource: 'email_link' },
    });
    const states = JSON.stringify(h.audited.map((entry) => [entry.stateBefore, entry.stateAfter]));
    for (const value of ['SENTINEL', hashOf(TEXT), token, ACCOUNT, 'pl-PL']) expect(states).not.toContain(value);
  });
});
