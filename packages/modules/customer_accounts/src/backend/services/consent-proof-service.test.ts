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

describe('the search by order number', () => {
  it('is not offered when the order port cannot answer it', async () => {
    await expect(inScope(async () => service({ orders: () => ({}) }).searchOptions())).resolves.toMatchObject({ byOrder: false });
    await expect(
      inScope(() => service({ orders: () => ({}) }).lookup({ by: 'order', orderNumber: 'ZAM-12', reason: REASON }, 'en')),
    ).rejects.toMatchObject({ code: 'COMMUNICATION_CONSENT_PROOF_ORDER_SEARCH_UNAVAILABLE' });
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
