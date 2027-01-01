import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { AuditLogEntry, SalesChannel } from '@endora-commerce/platform/kernel';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';
import { Currency } from '../../helpers/package-entities.js';
import { currenciesTransactionBoundCommandBus } from '../../helpers/currencies-command-bus.js';
import { CurrencyService } from '../../../../packages/modules/currencies/src/backend/services/currency-service.js';
import { CurrencyReferenceRegistry } from '../../../../packages/modules/currencies/src/backend/services/currency-reference-registry.js';

/**
 * Issue #2474 — the currency writes are Commands, against Postgres.
 *
 * The default promotion changes two rows: the currency promoted and the one it
 * replaces. It is one `currency.set_default` Command, whose one entry is about
 * the promoted currency; the previous default is demoted on the same
 * transaction and has no entry of its own, as before. Each test runs inside a
 * transaction that is rolled back, so the platform's default currency is never
 * moved for the rest of the run.
 */
describe('currency writes run as Commands, against Postgres (#2474)', () => {
  let db: TestDb;
  let em: EntityManager;
  let service: CurrencyService;

  beforeAll(async () => {
    db = await setupTestDb();
  });

  beforeEach(async () => {
    em = await db.beginTx();
    service = new CurrencyService(
      () => em,
      currenciesTransactionBoundCommandBus(() => em),
      undefined,
      () => new CurrencyReferenceRegistry(),
    );
    // Two currencies of this file's own, the first the default — inside the
    // transaction the test rolls back.
    await em.nativeUpdate(Currency, { isDefault: true }, { isDefault: false });
    em.create(Currency, { code: 'XRA', label: 'Probe A', symbol: 'A', isDefault: true });
    em.create(Currency, { code: 'XRB', label: 'Probe B', symbol: 'B' });
    await em.flush();
  });

  afterEach(async () => {
    await db.rollbackTx();
  });

  afterAll(async () => {
    await db.close();
  });

  async function entries(objectId: string): Promise<AuditLogEntry[]> {
    return em.find(AuditLogEntry, { objectType: 'currency', objectId }, { orderBy: { actedAt: 'asc' } });
  }

  it('a default promotion records one entry about the promoted currency and demotes the previous default', async () => {
    const promoted = await service.setDefault('XRB');
    expect(promoted.isDefault).toBe(true);

    em.clear();
    const defaults = await em.find(Currency, { isDefault: true });
    expect(defaults.map((c) => c.code)).toEqual(['XRB']);

    const rows = await entries('XRB');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: 'currency.set_default', stateAfter: { isDefault: true } });
    expect(rows[0]?.stateBefore ?? null).toBeNull();
    // The demoted currency is named nowhere: no entry of its own.
    expect(await entries('XRA')).toEqual([]);
  });

  it('a refused default promotion leaves the previous default and records nothing', async () => {
    // Through the entity, not `nativeUpdate`: the Command's transaction is a
    // savepoint on this same EntityManager, whose identity map it reads.
    (await em.findOneOrFail(Currency, { code: 'XRB' })).isActive = false;
    await em.flush();

    await expect(service.setDefault('XRB')).rejects.toMatchObject({
      statusCode: 409,
      code: 'DICTIONARY_DEFAULT_ENTRY_INACTIVE',
    });

    em.clear();
    expect((await em.find(Currency, { isDefault: true })).map((c) => c.code)).toEqual(['XRA']);
    expect(await entries('XRB')).toEqual([]);
  });

  it('a removal refused for a currency a channel names records nothing; an unreferenced one records one entry', async () => {
    const channel = await em.findOneOrFail(SalesChannel, { systemDefault: true });
    channel.defaultCurrency = 'XRB';
    await em.flush();

    await expect(service.remove('XRB')).rejects.toMatchObject({
      statusCode: 409,
      code: 'DICTIONARY_ENTRY_HAS_DEPENDENTS',
    });
    expect(await entries('XRB')).toEqual([]);
    expect(await em.count(Currency, { code: 'XRB' })).toBe(1);

    em.create(Currency, { code: 'XRC', label: 'Probe C', symbol: 'C' });
    await em.flush();
    await service.remove('XRC');

    const rows = await entries('XRC');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: 'currency.delete', stateBefore: { label: 'Probe C' } });
    expect(rows[0]?.stateAfter ?? null).toBeNull();
    expect(await em.count(Currency, { code: 'XRC' })).toBe(0);
  });
});
