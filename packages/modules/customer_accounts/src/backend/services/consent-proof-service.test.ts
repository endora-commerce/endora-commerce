import { randomBytes, randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it } from 'vitest';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { ConsentProofAddressCodec } from './consent-proof-address-codec.js';
import { ConsentProofService, type ConsentProofServiceDeps } from './consent-proof-service.js';

/** Issue #3020 — what the search and the daily deletion do that a small archive in a database does not show. */
const REASON = 'complaint' as const;
const inScope = <T>(work: () => Promise<T>) => withSystemScope('consent proof service test', work);

function service(own: Partial<Record<'find' | 'run', (...args: never[]) => Promise<unknown>>> & Partial<ConsentProofServiceDeps>) {
  const { find = async () => [], run = async () => undefined, ...deps } = own;
  const em = { find, count: async () => 0 } as unknown as EntityManager;
  return new ConsentProofService({
    emFactory: () => em,
    commandBus: () => ({ run }) as never,
    codec: () => ConsentProofAddressCodec.from(randomBytes(32).toString('base64'), []),
    orders: () => null,
    namesOf: async () => ({ shopName: null, label: null }),
    ...deps,
  });
}

describe('the search by address', () => {
  it('runs one at a time, asks to try again meanwhile, and is free again after one that failed', async () => {
    const waiting: Array<(error?: Error) => void> = [];
    const proofs = service({
      find: () => new Promise((resolve, reject) => waiting.push((error) => (error ? reject(error) : resolve([])))),
    });
    const search = () => inScope(() => proofs.lookup({ by: 'address', address: 'ada@example.com', reason: REASON }, 'en'));
    const first = search();
    await expect(search()).rejects.toMatchObject({ statusCode: 429, code: 'COMMUNICATION_CONSENT_PROOF_SEARCH_BUSY' });
    waiting.shift()!(new Error('the database is gone'));
    await expect(first).rejects.toThrow('the database is gone');
    const next = search();
    for (let i = 0; i < 2; i += 1) {
      await new Promise((resolve) => setImmediate(resolve));
      waiting.shift()?.();
    }
    await expect(next).resolves.toMatchObject({ proofs: [] });
  });
});

describe('the deletion', () => {
  it('goes past one batch and past a proof that fails, and says at the end that one failed', async () => {
    const ids = Array.from({ length: 1_200 }, () => randomUUID()).sort();
    const failing = ids[250]!;
    const tried: string[] = [];
    const proofs = service({
      find: async (_entity: never, where: { id?: { $gt: string } }, options: { limit: number }) =>
        ids
          .filter((id) => where.id === undefined || id > where.id.$gt)
          .slice(0, options.limit)
          .map((id) => ({ id })),
      run: async (command: { objectId: string }) => {
        tried.push(command.objectId);
        if (command.objectId === failing) throw new Error('locked');
        return true;
      },
    });
    await expect(proofs.deleteDue(new Date())).rejects.toThrow('1 consent proof(s) could not be deleted; 1199 were.');
    expect(tried).toEqual(ids);
  });
});

/** Issue #3755 — the archive holds account and newsletter proofs, and one search answers both. */
describe('a lookup over both kinds', () => {
  const orderId = randomUUID();
  const at = new Date('2026-12-31T09:00:00Z');
  const proof = (kind: 'account' | 'newsletter', own: Record<string, unknown> = {}) => ({
    id: randomUUID(),
    kind,
    purposeCode: kind === 'account' ? 'product_reviews.review_requests' : 'marketing_email',
    consentType: kind === 'account' ? null : 'marketing',
    salesChannelId: kind === 'account' ? randomUUID() : null,
    grantedAt: at,
    confirmedAt: kind === 'account' ? null : at,
    source: kind === 'account' ? 'checkout' : 'cms-block',
    language: 'pl-PL',
    senderName: kind === 'account' ? 'Acme Ltd.' : null,
    text: 'Agree',
    textRich: kind === 'account' ? null : { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Agree' }] }] },
    notice: kind === 'account' ? 'The controller is Acme Ltd.' : null,
    privacyPolicyUrl: kind === 'account' ? 'https://acme.example.test/privacy' : null,
    provenanceKind: kind === 'account' ? 'order' : null,
    provenanceId: kind === 'account' ? orderId : null,
    endedAt: at,
    ending: kind === 'account' ? 'anonymized' : 'subscriber_deleted',
    lastEmailAt: null,
    addressEnvelope: { v: 2, sentinel: 'S3755-ENVELOPE' },
    archivedAt: at,
    deleteAfter: at,
    ...own,
  });

  function lookupOver(rows: ReturnType<typeof proof>[]) {
    const wheres: unknown[] = [];
    const commands: Array<{ run: (ctx: never) => Promise<{ after: unknown }> }> = [];
    const names: string[] = [];
    const proofs = service({
      find: async (_entity: never, where: unknown) => {
        wheres.push(where);
        return rows;
      },
      run: async (command: never) => {
        commands.push(command);
        return undefined;
      },
      orders: () => ({ findIdsByBusinessId: async () => [orderId] }),
      namesOf: async (row) => {
        names.push(row.purposeCode);
        return { shopName: 'Shop A', label: 'Review requests' };
      },
    });
    return { proofs, wheres, commands, names };
  }

  it('answers each proof with its kind, type, wording and confirmation, and never the address', async () => {
    const account = proof('account');
    const newsletter = proof('newsletter');
    const { proofs, names } = lookupOver([account, newsletter]);
    const result = await inScope(() => proofs.lookup({ by: 'order', orderNumber: 'ORD-1', reason: REASON }, 'en'));
    expect(result.proofs).toEqual([
      expect.objectContaining({ id: account.id, kind: 'account', consentType: null, textRich: null, confirmedAt: null, label: 'Review requests' }),
      expect.objectContaining({
        id: newsletter.id,
        kind: 'newsletter',
        purposeCode: 'marketing_email',
        consentType: 'marketing',
        textRich: newsletter.textRich,
        confirmedAt: at.toISOString(),
        grantedAt: at.toISOString(),
        source: 'cms-block',
        salesChannelId: null,
        senderName: null,
        notice: null,
        privacyPolicyUrl: null,
        ending: 'subscriber_deleted',
        addressKept: true,
        // A newsletter consent's code names no purpose of this register.
        label: null,
        shopName: null,
      }),
    ]);
    expect(names).toEqual(['product_reviews.review_requests']);
    expect(JSON.stringify(result)).not.toContain('S3755-ENVELOPE');
  });

  it('names the shop of a newsletter proof whose sales channel is known, and no purpose label for it', async () => {
    const channel = randomUUID();
    const newsletter = proof('newsletter', { salesChannelId: channel });
    const { proofs, names } = lookupOver([newsletter]);
    const result = await inScope(() => proofs.lookup({ by: 'order', orderNumber: 'ORD-1', reason: REASON }, 'en'));
    expect(result.proofs[0]).toMatchObject({ kind: 'newsletter', salesChannelId: channel, shopName: 'Shop A', label: null });
    expect(names).toEqual(['marketing_email']);
  });

  it('finds by an order the proofs of accounts only', async () => {
    const { proofs, wheres } = lookupOver([]);
    await inScope(() => proofs.lookup({ by: 'order', orderNumber: 'ORD-1', reason: REASON }, 'en'));
    expect(wheres).toEqual([{ kind: 'account', provenanceKind: 'order', provenanceId: { $in: [orderId] } }]);
  });

  it('records how many of each kind it found', async () => {
    const { proofs, commands } = lookupOver([proof('account'), proof('newsletter'), proof('newsletter')]);
    await inScope(() => proofs.lookup({ by: 'order', orderNumber: 'ORD-1', reason: REASON }, 'en'));
    expect(commands).toHaveLength(1);
    const { after } = await commands[0]!.run({} as never);
    expect(after).toMatchObject({ counts: { account: 1, newsletter: 2 } });
  });
});
