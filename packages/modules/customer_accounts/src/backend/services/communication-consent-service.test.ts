import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { EntityManager } from '@mikro-orm/postgresql';
import { CommandBus } from '@endora-commerce/platform/commands';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import type { CommunicationConsentTextScope } from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CustomerAccount } from '../entities/customer-account.entity.js';
import { CustomerCommunicationConsent } from '../entities/customer-communication-consent.entity.js';
import { CommunicationConsentPurposeRegistry } from './communication-consent-purpose-registry.js';
import { CommunicationConsentService, consentWordingHash } from './communication-consent-service.js';
import { createConsentWithdrawalLinks, type ConsentLinkSeal } from './consent-withdrawal-links.js';
import { ConsentProofAddressCodec } from './consent-proof-address-codec.js';
import { consentProofRetentionYears } from './consent-proof-retention.js';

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
const OTHER_CHANNEL = '00000000-0000-4000-8000-0000000c0a05';
const SHOWN = { language: 'en-US', salesChannelId: CHANNEL };
const SENDER = 'Acme Trading Ltd.';
const PRIVACY = 'https://acme.example.test/privacy';
const TEXT = `SENTINEL-TEXT ${SENDER} may ask me for a review`;
const NOTICE = `SENTINEL-NOTICE The controller is ${SENDER}`;
const hashOf = (text: string, notice = NOTICE) => consentWordingHash({ text, notice, privacyPolicyUrl: PRIVACY });
const consentOf = (customerAccountId = ACCOUNT, salesChannelId = CHANNEL, purposeCode = CODE) => ({
  customerAccountId,
  purposeCode,
  salesChannelId,
});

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
    nativeUpdate: async (entity: unknown, where: Where, data: object) => {
      for (const row of pool(entity).filter((each) => matches(each, where))) Object.assign(row, data);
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
  let codec: () => ConsentProofAddressCodec | null = () => null;
  const resolveText = vi.fn(async (_shown: CommunicationConsentTextScope) => text);
  const translate = vi.fn(async (_moduleId: string, key: string, _language: string) =>
    key === 'communicationConsents.notice' ? 'SENTINEL-NOTICE The controller is {company}' : 'Review requests',
  );
  const senders = new Map<string, { senderName: string; privacyPolicyUrl: string }>(
    [CHANNEL, OTHER_CHANNEL].map((id) => [id, { senderName: SENDER, privacyPolicyUrl: PRIVACY }]),
  );
  const shopNameOf = (id: string) => (id === CHANNEL ? 'Shop A' : 'Shop B');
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
    senders: {
      of: async (id) => {
        const sender = senders.get(id);
        return sender ? { ...sender, shopName: () => shopNameOf(id) } : null;
      },
      shopNameOf: async (id) => shopNameOf(id),
    },
    links,
    translate,
    proofAddressCodec: () => codec(),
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
    senders,
    setPresent: (value: boolean) => {
      present = value;
    },
    setText: (value: string) => {
      text = value;
    },
    setCodec: (value: () => ConsentProofAddressCodec | null) => {
      codec = value;
    },
  };
}

describe('the communication-consent register', () => {
  let h: ReturnType<typeof harness>;
  beforeEach(() => {
    h = harness();
  });

  it('asks for the text of the channel it is shown on, the same when it is read and when it is granted', async () => {
    h.resolveText.mockImplementation(async ({ language, salesChannelId, senderName, shopName }) =>
      [language, salesChannelId, senderName, shopName].join(' | '),
    );
    const shown = { language: 'pl-PL', salesChannelId: CHANNEL };
    const { wording } = await h.inScope(() => h.service.state(ACCOUNT, CODE, shown));
    expect(wording).toEqual({
      text: `pl-PL | ${CHANNEL} | ${SENDER} | Shop A`,
      notice: NOTICE,
      privacyPolicyUrl: PRIVACY,
      textHash: hashOf(`pl-PL | ${CHANNEL} | ${SENDER} | Shop A`),
    });
    const textHash = wording!.textHash;
    await expect(h.grant({ ...shown, textHash })).resolves.toMatchObject({ active: true });
    await expect(h.grant({ ...shown, salesChannelId: OTHER_CHANNEL, textHash })).rejects.toMatchObject({
      code: 'COMMUNICATION_CONSENT_TEXT_CHANGED',
    });
  });

  describe('one consent per sales channel', () => {
    it('given on one channel it allows nothing on another, and ends on its own', async () => {
      const activeOn = (channelId: string) => h.inScope(() => h.service.activeAmong([ACCOUNT], CODE, channelId));
      await h.grant();
      expect(await activeOn(CHANNEL)).toEqual(new Set([ACCOUNT]));
      expect(await activeOn(OTHER_CHANNEL)).toEqual(new Set());
      expect((await h.inScope(() => h.service.state(ACCOUNT, CODE, { ...SHOWN, salesChannelId: OTHER_CHANNEL }))).active).toBe(false);
      expect(await h.inScope(() => h.service.withdrawalToken(consentOf(ACCOUNT, OTHER_CHANNEL)))).toBeNull();
      await h.grant({ salesChannelId: OTHER_CHANNEL });
      expect(h.rows).toHaveLength(2);
      await h.inScope(() => h.service.withdraw(consentOf(), 'account'));
      expect(await activeOn(CHANNEL)).toEqual(new Set());
      expect(await activeOn(OTHER_CHANNEL)).toEqual(new Set([ACCOUNT]));
    });

    it('the link ends the consent of its own channel, and still confirms while the other is active', async () => {
      await h.grant();
      await h.grant({ salesChannelId: OTHER_CHANNEL });
      const token = h.links.token(h.rows[0]!.id);
      expect(await h.service.withdrawByLink({ token })).toBe('usable');
      expect(await h.service.withdrawByLink({ token })).toBe('usable');
      expect(h.rows.map((row) => row.withdrawalSource)).toEqual(['email_link', null]);
    });

    it('the list names the shop of each', async () => {
      await h.grant();
      await h.grant({ salesChannelId: OTHER_CHANNEL });
      const { consents } = await h.inScope(() => h.service.listOwn(ACCOUNT, 'en-US'));
      expect(consents.map(({ id, shopName }) => [id, shopName])).toEqual([
        [h.rows[0]!.id, 'Shop A'],
        [h.rows[1]!.id, 'Shop B'],
      ]);
    });

    it('its own row is withdrawn by its id; another customer’s, or none, is not found', async () => {
      await h.grant();
      const own = (account: string, id: string) => h.inScope(() => h.service.withdrawOwn(account, id));
      expect(await own(OTHER_ACCOUNT, h.rows[0]!.id)).toBe(false);
      expect(await own(ACCOUNT, ORDER)).toBe(false);
      expect(await own(ACCOUNT, 'not-an-id')).toBe(false);
      expect(h.rows[0]!.withdrawnAt).toBeNull();
      expect(await own(ACCOUNT, h.rows[0]!.id)).toBe(true);
      expect(await own(ACCOUNT, h.rows[0]!.id)).toBe(true);
      expect(h.audited).toHaveLength(2);
    });
  });

  describe('the sender a consent names', () => {
    it('without one the channel offers nothing, and a consent given before allows no e-mail', async () => {
      await h.grant();
      h.senders.delete(CHANNEL);
      expect(await h.service.offeredOn(CHANNEL)).toBe(false);
      expect(await h.service.offeredOn(OTHER_CHANNEL)).toBe(true);
      expect(await h.inScope(() => h.service.state(ACCOUNT, CODE, SHOWN))).toMatchObject({ active: false, wording: null });
      await expect(h.grant()).rejects.toMatchObject({ statusCode: 422, code: 'COMMUNICATION_CONSENT_PURPOSE_UNAVAILABLE' });
      expect(await h.inScope(() => h.service.activeAmong([ACCOUNT], CODE, CHANNEL))).toEqual(new Set());
      expect(await h.inScope(() => h.service.withdrawalToken(consentOf()))).toBeNull();
      // The customer can still see it and end it.
      expect((await h.inScope(() => h.service.listOwn(ACCOUNT, 'en-US'))).consents).toHaveLength(1);
      await h.inScope(() => h.service.withdraw(consentOf(), 'account'));
      expect(h.rows[0]!.withdrawalSource).toBe('account');
    });

    it('a changed legal name stops the consents given to the former one, and the name put back brings them back', async () => {
      const active = async () => (await h.inScope(() => h.service.activeAmong([ACCOUNT], CODE, CHANNEL))).size;
      await h.grant();
      const before = structuredClone({ ...h.rows[0] });
      h.senders.set(CHANNEL, { senderName: 'Other Trading Ltd.', privacyPolicyUrl: PRIVACY });
      h.setText('Other Trading Ltd. may ask me');
      expect(await active()).toBe(0);
      expect((await h.inScope(() => h.service.state(ACCOUNT, CODE, SHOWN))).active).toBe(false);
      expect(h.rows[0]).toMatchObject(before);
      h.senders.set(CHANNEL, { senderName: SENDER, privacyPolicyUrl: PRIVACY });
      h.setText(TEXT);
      expect(await active()).toBe(1);
      expect(h.rows).toHaveLength(1);
    });

    it('agreeing to the new name ends the former consent and keeps it as proof', async () => {
      await h.grant();
      h.senders.set(CHANNEL, { senderName: 'Other Trading Ltd.', privacyPolicyUrl: PRIVACY });
      h.setText('Other Trading Ltd. may ask me');
      const { wording } = await h.inScope(() => h.service.state(ACCOUNT, CODE, SHOWN));
      await h.grant({ textHash: wording!.textHash });
      expect(h.rows).toMatchObject([
        { senderName: SENDER, withdrawalSource: 'sender_changed', withdrawnAt: expect.any(Date) as Date },
        { senderName: 'Other Trading Ltd.', withdrawnAt: null },
      ]);
      expect(h.audited).toHaveLength(2);
      expect(h.audited[1]!.stateAfter).toMatchObject({ replacedConsentId: h.rows[0]!.id });
    });

    it('a new address of the privacy policy leaves the consents given before as they are', async () => {
      await h.grant();
      h.senders.set(CHANNEL, { senderName: SENDER, privacyPolicyUrl: 'https://acme.example.test/new' });
      expect((await h.inScope(() => h.service.activeAmong([ACCOUNT], CODE, CHANNEL))).size).toBe(1);
      expect(h.rows[0]!.privacyPolicyUrl).toBe(PRIVACY);
    });

    it('a text that names no sender is not offered, and leaves the consents given before', async () => {
      await h.grant();
      expect(await h.inScope(() => h.service.canBeAgreedTo(CODE, SHOWN))).toBe(true);
      h.setText('Somebody may ask me');
      expect(await h.inScope(() => h.service.canBeAgreedTo(CODE, SHOWN))).toBe(false);
      expect(await h.inScope(() => h.service.state(ACCOUNT, CODE, SHOWN))).toMatchObject({ active: true, wording: null });
      await expect(h.grant({ salesChannelId: OTHER_CHANNEL, textHash: hashOf('Somebody may ask me') })).rejects.toMatchObject({
        statusCode: 422,
        code: 'COMMUNICATION_CONSENT_PURPOSE_UNAVAILABLE',
      });
      await h.inScope(() => h.service.withdraw(consentOf(), 'account'));
      expect(await h.inScope(() => h.service.state(ACCOUNT, CODE, SHOWN))).toMatchObject({ active: false, wording: null });
    });
  });

  it('keeps the time of the last e-mail on the consent it was sent under, without an audit entry', async () => {
    await h.grant();
    await h.grant({ salesChannelId: OTHER_CHANNEL });
    const entries = h.audited.length;
    await h.inScope(() => h.service.emailSent(h.rows[0]!.id));
    expect(h.rows[0]!.lastEmailAt).toBeInstanceOf(Date);
    expect(h.rows[1]!.lastEmailAt ?? null).toBeNull();
    expect(h.audited).toHaveLength(entries);
  });

  describe('grant', () => {
    it('stores the text as the contributor resolved it, its hash and where the consent came from', async () => {
      h.setText(`A wording of ${SENDER}`);
      const state = await h.grant({ textHash: hashOf(`A wording of ${SENDER}`) });
      expect(h.resolveText).toHaveBeenCalledWith({ language: 'pl-PL', salesChannelId: CHANNEL, senderName: SENDER, shopName: 'Shop A' });
      expect(h.rows).toHaveLength(1);
      expect(h.rows[0]).toMatchObject({
        customerAccountId: ACCOUNT,
        purposeCode: CODE,
        source: 'checkout',
        salesChannelId: CHANNEL,
        provenanceKind: 'order',
        provenanceId: ORDER,
        language: 'pl-PL',
        text: `A wording of ${SENDER}`,
        senderName: SENDER,
        notice: NOTICE,
        privacyPolicyUrl: PRIVACY,
        textHash: hashOf(`A wording of ${SENDER}`),
        withdrawnAt: null,
        withdrawalSource: null,
      });
      expect(state).toMatchObject({ purposeCode: CODE, active: true, source: 'checkout' });
      expect(state.grantedAt).toEqual(h.rows[0]?.grantedAt);
    });

    it('refuses a text other than the one shown, and writes nothing', async () => {
      h.setText(`${SENDER} changed since`);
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
      await h.inScope(() => h.service.withdraw(consentOf(), 'account'));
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
      for (const text of ['', '   ', `${SENDER}${'a'.repeat(2_000)}`]) {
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
      h.translate.mockClear();
      h.setPresent(false);
      expect(await h.inScope(() => h.service.listOwn(ACCOUNT, 'en-US'))).toEqual({
        consents: [
          { id: h.rows[0]?.id, shopName: 'Shop A', purposeCode: CODE, label: null, grantedAt: h.rows[0]?.grantedAt.toISOString(), source: 'checkout', text: TEXT },
        ],
        offered: false,
        proofKeeping: { years: consentProofRetentionYears(), addressKept: false },
      });
      expect(await h.inScope(() => h.service.activeAmong([ACCOUNT], CODE, CHANNEL))).toEqual(new Set([ACCOUNT]));
      await h.inScope(() => h.service.withdraw(consentOf(), 'account'));
      expect(h.rows[0]?.withdrawnAt).toBeInstanceOf(Date);
      expect(h.resolveText).not.toHaveBeenCalled();
      expect(h.translate).not.toHaveBeenCalled();
    });
  });

  it('state answers the current text and hash, and the active grant if there is one', async () => {
    const before = await h.inScope(() => h.service.state(ACCOUNT, CODE, SHOWN));
    expect(before).toEqual({ purposeCode: CODE, active: false, grantedAt: null, source: null, wording: { text: TEXT, notice: NOTICE, privacyPolicyUrl: PRIVACY, textHash: hashOf(TEXT) } });
    await h.grant();
    const after = await h.inScope(() => h.service.state(ACCOUNT, CODE, SHOWN));
    expect(after).toMatchObject({ active: true, source: 'checkout', grantedAt: h.rows[0]?.grantedAt });
  });

  it('lists only the caller’s active consents, with the label in the language asked for', async () => {
    await h.grant();
    await h.grant({ customerAccountId: OTHER_ACCOUNT });
    await h.inScope(() => h.service.withdraw(consentOf(OTHER_ACCOUNT), 'account'));
    const mine = await h.inScope(() => h.service.listOwn(ACCOUNT, 'pl-PL'));
    expect(mine.consents.map((consent) => consent.label)).toEqual(['Review requests']);
    expect(mine.offered).toBe(true);
    expect(h.translate).toHaveBeenCalledWith('product_reviews', 'consentPurpose.reviewRequests.label', 'pl');
    expect((await h.inScope(() => h.service.listOwn(OTHER_ACCOUNT, 'pl-PL'))).consents).toEqual([]);
  });

  /** Issue #3755 — what the account page and the delete dialog say about the proof kept after a deletion. */
  describe('how the proof of the consents is kept', () => {
    it('lasts the years the archive dates its proofs by, and keeps the address only under a key', async () => {
      await h.grant();
      expect((await h.inScope(() => h.service.listOwn(ACCOUNT, 'en-US'))).proofKeeping).toEqual({
        years: consentProofRetentionYears(),
        addressKept: false,
      });
      h.setCodec(() => ConsentProofAddressCodec.from(randomBytes(32).toString('base64'), []));
      expect((await h.inScope(() => h.service.listOwn(ACCOUNT, 'en-US'))).proofKeeping).toEqual({
        years: consentProofRetentionYears(),
        addressKept: true,
      });
      expect(await h.service.proofKeeping()).toEqual({ years: consentProofRetentionYears(), addressKept: true });
    });

    it('claims no address under a key that cannot be used, and still answers', async () => {
      h.setCodec(() => ConsentProofAddressCodec.from('too-short', []));
      expect(await h.service.proofKeeping()).toEqual({ years: consentProofRetentionYears(), addressKept: false });
    });
  });

  it('gives an administrator the whole proof, withdrawn consents included, whether the module is on or off', async () => {
    await h.grant();
    await h.inScope(() => h.service.withdraw(consentOf(), 'email_link'));
    await h.grant({ salesChannelId: OTHER_CHANNEL, source: 'account', provenance: undefined });
    await h.grant({ customerAccountId: OTHER_ACCOUNT });
    const history = () => h.inScope(() => h.service.history(ACCOUNT, 'pl'));
    const [first, second] = h.rows;
    const records = await history();
    expect(records).toHaveLength(2);
    expect(records).toEqual(
      expect.arrayContaining([
        {
          id: first!.id,
          purposeCode: CODE,
          label: 'Review requests',
          grantedAt: first!.grantedAt.toISOString(),
          source: 'checkout',
          salesChannelId: CHANNEL,
          shopName: 'Shop A',
          language: 'pl-PL',
          text: TEXT,
          notice: NOTICE,
          senderName: SENDER,
          privacyPolicyUrl: PRIVACY,
          withdrawnAt: first!.withdrawnAt!.toISOString(),
          withdrawalSource: 'email_link',
          lastEmailAt: null,
        },
        expect.objectContaining({ id: second!.id, shopName: 'Shop B', source: 'account', withdrawnAt: null, withdrawalSource: null }),
      ]),
    );
    h.setPresent(false);
    expect((await history()).map(({ label, text }) => [label, text])).toEqual([[null, TEXT], [null, TEXT]]);
  });

  it('gives no history of an account the caller does not see, or of an id that names none', async () => {
    await h.grant();
    h.accounts.splice(0, 1);
    expect(await h.inScope(() => h.service.history(ACCOUNT, 'en'))).toEqual([]);
    expect(await h.inScope(() => h.service.history('not-an-id', 'en'))).toEqual([]);
  });

  it('lists a consent whose label cannot be read without it, and the others whole', async () => {
    await h.grant();
    h.translate.mockRejectedValueOnce(new Error('bundle unreadable'));
    const mine = await h.inScope(() => h.service.listOwn(ACCOUNT, 'pl-PL'));
    expect(mine.consents).toMatchObject([{ purposeCode: CODE, label: null, text: TEXT }]);
  });

  it('withdraw records the time and the source once, and nothing when none is active', async () => {
    await h.inScope(() => h.service.withdraw(consentOf(), 'account'));
    expect(h.audited).toEqual([]);
    await h.grant();
    await h.inScope(() => h.service.withdraw(consentOf(), 'account'));
    await h.inScope(() => h.service.withdraw(consentOf(), 'account'));
    expect(h.rows[0]).toMatchObject({ withdrawalSource: 'account' });
    expect(h.audited.map((entry) => entry.action)).toEqual(['communication_consent.grant', 'communication_consent.withdraw']);
  });

  it('activeAmong answers exactly the accounts with an active consent for that purpose', async () => {
    await h.grant();
    await h.grant({ customerAccountId: OTHER_ACCOUNT });
    await h.inScope(() => h.service.withdraw(consentOf(OTHER_ACCOUNT), 'account'));
    const nobody = '00000000-0000-4000-8000-0000000c0aff';
    expect(await h.inScope(() => h.service.activeAmong([ACCOUNT, OTHER_ACCOUNT, nobody], CODE, CHANNEL))).toEqual(new Set([ACCOUNT]));
    expect(await h.inScope(() => h.service.activeAmong([ACCOUNT], 'crm.follow_up', CHANNEL))).toEqual(new Set());
    h.reads.length = 0;
    expect(await h.inScope(() => h.service.activeAmong([], CODE, CHANNEL))).toEqual(new Set());
    expect(h.reads).toEqual([]);
  });

  it('activeAmong leaves out an account that was deleted, whose consent comes back with a restore', async () => {
    await h.grant();
    await h.grant({ customerAccountId: OTHER_ACCOUNT });
    const account = h.accounts[0] as CustomerAccount;
    account.deletedAt = new Date();
    const active = () => h.inScope(() => h.service.activeAmong([ACCOUNT, OTHER_ACCOUNT], CODE, CHANNEL));
    expect(await active()).toEqual(new Set([OTHER_ACCOUNT]));
    account.deletedAt = null;
    expect(await active()).toEqual(new Set([ACCOUNT, OTHER_ACCOUNT]));
  });

  describe('the withdrawal link', () => {
    it('is one token per consent, null with none active, another after a renewal, and is never stored', async () => {
      const tokenOf = () => h.inScope(() => h.service.withdrawalToken(consentOf()));
      expect(await tokenOf()).toBeNull();
      await h.grant();
      const first = await tokenOf();
      expect(await tokenOf()).toEqual(first);
      expect(JSON.stringify(h.rows)).not.toContain(first?.token);
      await h.inScope(() => h.service.withdraw(consentOf(), 'account'));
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
      await h.inScope(() => h.service.withdraw(consentOf(), 'account'));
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
    for (const value of ['SENTINEL', SENDER, PRIVACY, hashOf(TEXT), token, ACCOUNT, 'pl-PL']) expect(states).not.toContain(value);
  });
});

describe('the notice under a consent', () => {
  it.each(['en', 'pl'])('reads well with a company whose name ends in a full stop (%s)', (language) => {
    const bundle = JSON.parse(readFileSync(new URL(`../../../i18n/${language}.json`, import.meta.url), 'utf8')) as Record<string, string>;
    const notice = bundle['communicationConsents.notice']!.replaceAll('{company}', 'Przykład sp. z o.o.');
    expect(notice).toContain('Przykład sp. z o.o. ');
    expect(notice).not.toContain('..');
  });
});
