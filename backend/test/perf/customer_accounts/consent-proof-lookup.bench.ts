// perf-weight: heavy — 100 000 proofs: 1.7 s a search, longest pause 24 ms (cloud container, 2026-12-28).
import { randomUUID } from 'node:crypto';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import type { CommunicationConsentProofLookupBody } from '@endora-commerce/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConsentProofAddressCodec } from '../../../../packages/modules/customer_accounts/src/backend/services/consent-proof-address-codec.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #3020, `specs/215-product-reviews/contracts/consent-proofs.md` §4 — a search by address decrypts the
 * whole archive, because nothing derived from an address is stored. Measured over `PERF_PROOFS` proofs
 * (default 100 000), with the longest pause of the event loop: the search shares the process with requests.
 *
 * Recorded, not run in CI (`PERF_RUN=true`).
 */
const shouldRun = process.env['PERF_RUN'] === 'true';
const PROOFS = Number(process.env['PERF_PROOFS'] ?? 100_000);
const INSERT_BATCH = 1_000;
const BUDGET_MS = 5_000;
const LOOP_PAUSE_BUDGET_MS = 200;

interface Lookup {
  lookup(query: CommunicationConsentProofLookupBody, language: string): Promise<{ proofs: unknown[] }>;
}

describe.skipIf(!shouldRun)('a search of the consent proofs by address', () => {
  let h: BackendServerHandle;
  const inScope = <T>(work: () => Promise<T>) => withSystemScope('consent proof bench', work);
  const sql = (query: string, params: unknown[] = []) => inScope(() => h.em().getConnection().execute(query, params));

  beforeAll(async () => {
    h = await setupBackendServer();
    const codec = ConsentProofAddressCodec.from(process.env['SETTINGS_SECRET_ENCRYPTION_KEY'], [])!;
    for (let from = 0; from < PROOFS; from += INSERT_BATCH) {
      const rows = Array.from({ length: Math.min(INSERT_BATCH, PROOFS - from) }, (_, i) => {
        const id = randomUUID();
        return { id, address: codec.seal(`customer-${from + i}@example.test`, id) };
      });
      await sql(
        `insert into customer_communication_consent_proofs
           (id, purpose_code, sales_channel_id, granted_at, source, language, sender_name, text, notice, privacy_policy_url, ended_at, ending, address_envelope, archived_at, delete_after)
         select (row->>'id')::uuid, 'newsletter.bench', gen_random_uuid(), now(), 'account', 'en-US', 'Shop', repeat('t', 400), repeat('n', 400), 'https://shop.example', now(), 'anonymized', row->'address', now(), now() + interval '6 years'
           from jsonb_array_elements(?::jsonb) row`,
        [JSON.stringify(rows)],
      );
    }
  }, 600_000);

  afterAll(async () => {
    await sql('delete from customer_communication_consent_proofs');
    await teardownBackendServer(h);
  });

  it(`answers within ${BUDGET_MS} ms over ${PROOFS} proofs, without holding the process up`, async () => {
    const service = h.container.resolve<Lookup>('consentProofService');
    const address = `customer-${PROOFS - 1}@example.test`;
    const times: number[] = [];
    let longestPause = 0;
    let last = performance.now();
    const beat = setInterval(() => {
      const now = performance.now();
      longestPause = Math.max(longestPause, now - last - 5);
      last = now;
    }, 5);
    for (let run = 0; run < 5; run += 1) {
      const started = performance.now();
      const { proofs } = await inScope(() => service.lookup({ by: 'address', address, reason: 'complaint' }, 'en-US'));
      times.push(performance.now() - started);
      expect(proofs).toHaveLength(1);
    }
    clearInterval(beat);
    console.log(
      `[bench] ${PROOFS} proofs: ${times.map((ms) => Math.round(ms)).join(' / ')} ms, longest pause ${Math.round(longestPause)} ms`,
    );
    expect(Math.max(...times)).toBeLessThan(BUDGET_MS);
    expect(longestPause).toBeLessThan(LOOP_PAUSE_BUDGET_MS);
  }, 120_000);
});
