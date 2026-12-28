import { describe, expect, it } from 'vitest';
import type { Organization } from '../entities/organization.entity.js';
import { ViesClient } from '../integrations/vies-client.js';
import { REGISTRY_BUDGETS } from './limits.js';
import { RegistryLookupStore } from './registry-lookup-store.js';
import {
  TAX_ID_RETRY_DELAYS_MS,
  TAX_ID_RETRY_MAX_ATTEMPTS,
  nextTaxIdRetryAt,
  startTaxIdRetry,
  taxIdRetryTarget,
} from './retry-schedule.js';

const HOUR = 60 * 60 * 1000;
const NOW = new Date('2026-12-28T10:20:00Z');

describe('the automatic retry of a tax-ID lookup (#1878)', () => {
  it('has a time for each attempt and none after the last or past 72 hours', () => {
    const waits = Array.from({ length: TAX_ID_RETRY_MAX_ATTEMPTS + 1 }, (_, attempts) =>
      nextTaxIdRetryAt(attempts, NOW, NOW)?.getTime(),
    );
    expect(waits).toEqual([...TAX_ID_RETRY_DELAYS_MS.map((ms) => NOW.getTime() + ms), undefined]);
    expect(nextTaxIdRetryAt(3, new Date(NOW.getTime() - 61 * HOUR), NOW)).toBeNull();
  });

  it('asks the White List for a Polish number and VIES for another, a number without its prefix included', () => {
    expect(taxIdRetryTarget('PL5260250995', 'PL', 'gus_mf')).toEqual({ provider: 'mf_pl', country: 'PL', number: '5260250995' });
    expect(taxIdRetryTarget('811128135', 'DE', 'gus')).toEqual({ provider: 'vies', country: 'DE', number: '811128135' });
    expect(taxIdRetryTarget('094259216', 'GR', null)).toEqual({ provider: 'vies', country: 'EL', number: '094259216' });
    expect(taxIdRetryTarget('CHE123456789', 'CH', null)).toBeNull();
    // The operator excluded the White List.
    expect(taxIdRetryTarget('PL5260250995', 'PL', 'gus')).toBeNull();
    expect(taxIdRetryTarget(null, 'PL', null)).toBeNull();
  });

  it('schedules nothing for a rejected or blocked Organization', () => {
    for (const status of ['rejected', 'blocked'] as const) {
      const org = { status, taxId: 'DE811128135', registeredAddress: { country: 'DE' }, taxIdRetryAttempts: 2 } as unknown as Organization;
      startTaxIdRetry(org, { errorKind: 'network_timeout', plSources: null }, NOW);
      expect(org).toMatchObject({ taxIdRetryAt: null, taxIdRetrySince: null, taxIdRetryAttempts: 0 });
    }
  });

  it('schedules nothing when the composition has no client for the registry', () => {
    const org = () => ({ status: 'active', taxId: 'DE811128135', registeredAddress: { country: 'DE' } }) as unknown as Organization;
    const [notWired, silent] = [org(), org()];
    startTaxIdRetry(notWired, { errorKind: 'provider_not_wired', plSources: null }, NOW);
    startTaxIdRetry(silent, { errorKind: 'network_error', plSources: null }, NOW);
    expect([notWired.taxIdRetryAt, silent.taxIdRetryAt]).toEqual([null, new Date(NOW.getTime() + TAX_ID_RETRY_DELAYS_MS[0])]);
  });

  it('takes at most a third of a registry budget, counts towards the whole, and says when the window ends', async () => {
    const counters = new Map<string, number>();
    const redis = {
      get: async () => null, set: async () => 'OK', del: async () => 0, expire: async () => 1,
      incr: async (key: string) => (counters.set(key, (counters.get(key) ?? 0) + 1), counters.get(key)!),
    };
    const store = new RegistryLookupStore(redis, { now: () => NOW.getTime() });
    for (let i = 0; i < REGISTRY_BUDGETS.vies.limit / 3; i += 1) expect(await store.consumeRetryBudget('vies')).toEqual({ ok: true });
    expect(await store.consumeRetryBudget('vies')).toEqual({ ok: false, until: new Date('2026-12-28T11:00:00Z') });
    // Registrations keep the other two thirds.
    let left = 0;
    while (await store.consumeBudget('vies')) left += 1;
    expect(left).toBe((REGISTRY_BUDGETS.vies.limit / 3) * 2);
    // The White List's window is the Warsaw day.
    expect(store.budgetWindowEnd('mf_pl')).toEqual(new Date('2026-12-28T23:00:00Z'));
  });

  it('reads which countries VIES cannot ask, and takes no answer for "all can be asked"', async () => {
    const client = (fetchImpl: () => Promise<Response>) => new ViesClient({ fetchImpl: fetchImpl as unknown as typeof fetch });
    const body = { vow: { available: true }, countries: [{ countryCode: 'DE', availability: 'Unavailable' }, { countryCode: 'FR', availability: 'Available' }] };
    expect([...(await client(async () => Response.json(body)).unavailableCountries())]).toEqual(['DE']);
    expect((await client(async () => new Response('', { status: 503 })).unavailableCountries()).size).toBe(0);
    expect((await client(async () => Response.json({ odd: 1 })).unavailableCountries()).size).toBe(0);
    expect((await client(async () => Promise.reject(new Error('down'))).unavailableCountries()).size).toBe(0);
  });
});
