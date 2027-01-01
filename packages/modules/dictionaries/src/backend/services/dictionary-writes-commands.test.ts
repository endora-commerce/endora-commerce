/**
 * Issue #2474 — a dictionary write is a Command (Constitution XIII).
 *
 * The writes the dictionary admin screen makes on this module's own tables —
 * a country's create, update, default change and removal, a language ↔
 * country link's upsert and removal, and a translation's upsert and removal —
 * run through the **real** `CommandBus` here, with a recording audit port and
 * an in-memory EntityManager. The bus writes the one entry, naming the
 * operator, in the write's own transaction; the services write none by hand.
 *
 * `Country`, `LanguageCountry` and `DictionaryTranslation` are `@GlobalEntity`
 * and are about no tenant-scoped record, so an entry may carry values
 * (`specs/conventions/audit-state.md` §5). The action names, the objects and
 * the recorded state are the ones written by hand before.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { CommandBus } from '@endora-commerce/platform/commands';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { Country } from '../entities/country.entity.js';
import { DictionaryTranslation } from '../entities/dictionary-translation.entity.js';
import { LanguageCountry } from '../entities/language-country.entity.js';
import { CountryService } from './country-service.js';
import { LanguageCountryService } from './language-country-service.js';
import { TranslationService } from './translation-service.js';

const ADMIN_USER = randomUUID();

type Row = Record<string, unknown>;

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (value !== null && typeof value === 'object' && '$ne' in value) {
      return row[key] !== (value as { $ne: unknown }).$ne;
    }
    return row[key] === value;
  });
}

/**
 * Two views of the three tables: the Command's transactional `em` (what the
 * bus forks) and the service's own `emFactory()`. Every write made through the
 * second is counted, so a write outside the Command's transaction shows.
 */
function memoryEms(stored: { countries?: Row[]; links?: Row[]; translations?: Row[] }) {
  const tables = new Map<unknown, Row[]>([
    [Country, [...(stored.countries ?? [])]],
    [LanguageCountry, [...(stored.links ?? [])]],
    [DictionaryTranslation, [...(stored.translations ?? [])]],
  ]);
  const writesOutside: string[] = [];
  const table = (entity: unknown): Row[] => tables.get(entity) ?? [];
  const tableOf = (row: Row): Row[] => table(row.constructor);
  const reads = {
    findOne: async (entity: unknown, where: Row): Promise<Row | null> =>
      table(entity).find((row) => matches(row, where)) ?? null,
    find: async (entity: unknown, where: Row) => table(entity).filter((row) => matches(row, where)),
    count: async (entity: unknown, where: Row) =>
      table(entity).filter((row) => matches(row, where)).length,
  };
  const write = {
    create: (entity: new () => object, data: Row) => Object.assign(new entity(), data) as Row,
    persist(row: Row) {
      const rows = tableOf(row);
      if (!rows.includes(row)) rows.push(row);
      return this;
    },
    remove(row: Row) {
      const rows = tableOf(row);
      const at = rows.indexOf(row);
      if (at >= 0) rows.splice(at, 1);
      return this;
    },
    nativeUpdate: async (entity: unknown, where: Row, data: Row) => {
      const hit = table(entity).filter((row) => matches(row, where));
      for (const row of hit) Object.assign(row, data);
      return hit.length;
    },
    flush: async () => undefined,
  };
  const tx = {
    ...reads,
    ...write,
    fork() {
      return this;
    },
    transactional: async <T>(fn: (em: unknown) => Promise<T>): Promise<T> => fn(tx),
  };
  const outside = {
    ...reads,
    create: (entity: new () => object, data: Row) => {
      writesOutside.push('create');
      return write.create(entity, data);
    },
    persist(row: Row) {
      writesOutside.push('persist');
      write.persist.call(this, row);
      return this;
    },
    remove(row: Row) {
      writesOutside.push('remove');
      write.remove.call(this, row);
      return this;
    },
    nativeUpdate: async (entity: unknown, where: Row, data: Row) => {
      writesOutside.push('nativeUpdate');
      return write.nativeUpdate(entity, where, data);
    },
    flush: async () => {
      writesOutside.push('flush');
    },
  };
  return {
    countryRows: table(Country),
    linkRows: table(LanguageCountry),
    translationRows: table(DictionaryTranslation),
    tx,
    outside,
    writesOutside,
  };
}

function storedCountry(code: string, extra: Row = {}): Row {
  return Object.assign(new Country(), {
    code,
    alpha3Code: `${code}X`,
    numericCode: '999',
    label: `${code} label`,
    region: 'Europe',
    subregion: null,
    dialCode: null,
    isEuMember: false,
    defaultCurrencyCode: null,
    isDefault: false,
    isActive: true,
    sortOrder: 0,
    ...extra,
  }) as unknown as Row;
}

function storedLink(languageCode: string, countryCode: string, isPrimary = false): Row {
  return Object.assign(new LanguageCountry(), { languageCode, countryCode, isPrimary }) as unknown as Row;
}

function storedTranslation(entryType: string, entryCode: string, languageCode: string, label: string): Row {
  return Object.assign(new DictionaryTranslation(), { entryType, entryCode, languageCode, label }) as unknown as Row;
}

/** One read port answering both `CurrencyReadPort.findByCode` and `LanguageReadPort.findByCode`. */
function readPort(rows: Record<string, { isActive: boolean }>) {
  return { findByCode: async (code: string) => rows[code] ?? null };
}

function harness(stored: Parameters<typeof memoryEms>[0] = {}) {
  const ems = memoryEms(stored);
  const entries: RecordAuditInput[] = [];
  const handWritten: RecordAuditInput[] = [];
  const auditPort = {
    recordWithin: (_em: unknown, input: RecordAuditInput) => {
      entries.push(structuredClone(input));
      return input as never;
    },
    record: async (input: RecordAuditInput) => {
      handWritten.push(structuredClone(input));
      return {} as never;
    },
  };
  // A writer that still records by hand reaches this port, not the bus's, so
  // its rows are counted in `handWritten` rather than as the Command's entry.
  const handPort = {
    recordWithin: (_em: unknown, input: RecordAuditInput) => {
      handWritten.push(structuredClone(input));
      return input as never;
    },
    record: auditPort.record,
  };
  const events = { run: async <T>(fn: () => Promise<T>) => fn(), emit: vi.fn() };
  const bus = new CommandBus({ em: ems.tx } as never, auditPort as never, events as never);
  const invalidate = vi.fn(async () => undefined);
  const parents = readPort({ 'en-US': { isActive: true }, 'pl-PL': { isActive: true }, 'de-DE': { isActive: false }, EUR: { isActive: true } });
  const em = () => ems.outside as unknown as EntityManager;

  // Each argument answers both the shape it has now and the shape it had in
  // that position before the Commands, so a service still built the old way
  // fails on what it records rather than on a missing method.
  const run = bus.run.bind(bus);
  const countries = new CountryService(
    em,
    Object.assign(async () => undefined, { run }) as never,
    Object.assign(invalidate, handPort) as never,
  );
  const links = new LanguageCountryService(
    em,
    { ...parents, run } as never,
    Object.assign(async () => undefined, parents) as never,
    Object.assign(invalidate, handPort) as never,
  );
  const translations = new TranslationService(
    em,
    { ...parents, run } as never,
    parents as never,
    Object.assign(async () => undefined, parents) as never,
    Object.assign(invalidate, handPort) as never,
  );
  return { countries, links, translations, entries, handWritten, invalidate, ...ems };
}

function asAdmin<T>(fn: () => Promise<T>): Promise<T> {
  return withSystemScopeActingFor(ADMIN_USER, 'dictionaries command test', fn);
}

describe('a country write is a Command (#2474)', () => {
  it('create records one `country.create` entry naming the operator, on the transaction', async () => {
    const h = harness({ countries: [storedCountry('PL', { isDefault: true })] });

    await asAdmin(() =>
      h.countries.create({ code: 'XQ', alpha3Code: 'XQQ', numericCode: '901', label: 'Probe', region: 'Europe' }),
    );

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'country.create',
      objectType: 'country',
      objectId: 'XQ',
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: { label: 'Probe' },
    });
    expect(h.writesOutside).toEqual([]);
    expect(h.countryRows.map((r) => r['code'])).toEqual(['PL', 'XQ']);
    expect(h.invalidate).toHaveBeenCalledTimes(1);
  });

  it('a refused create (the code is taken) writes nothing and records nothing', async () => {
    const h = harness({ countries: [storedCountry('PL', { isDefault: true })] });

    await expect(
      asAdmin(() =>
        h.countries.create({ code: 'PL', alpha3Code: 'POL', numericCode: '616', label: 'Poland', region: 'Europe' }),
      ),
    ).rejects.toMatchObject({ statusCode: 409 });

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.countryRows).toHaveLength(1);
  });

  it('update records one `country.update` entry with the label and the active flag', async () => {
    const h = harness({ countries: [storedCountry('PL', { isDefault: true }), storedCountry('DE')] });

    await asAdmin(() => h.countries.update('DE', { label: 'Germany', isActive: false, isEuMember: true }));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'country.update',
      objectType: 'country',
      objectId: 'DE',
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: { label: 'Germany', isActive: false },
    });
    expect(h.writesOutside).toEqual([]);
    expect(h.countryRows.find((r) => r['code'] === 'DE')).toMatchObject({ isActive: false, isEuMember: true });
  });

  it('a refused update (deactivating the default) writes nothing and records nothing', async () => {
    const h = harness({ countries: [storedCountry('PL', { isDefault: true }), storedCountry('DE')] });

    await expect(asAdmin(() => h.countries.update('PL', { isActive: false }))).rejects.toMatchObject({
      statusCode: 409,
    });

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.countryRows.find((r) => r['code'] === 'PL')).toMatchObject({ isActive: true });
  });

  it('setDefault records one `country.set_default` entry about the new default, and demotes the old one on the transaction', async () => {
    const previous = storedCountry('PL', { isDefault: true });
    const h = harness({ countries: [previous, storedCountry('DE')] });

    const row = await asAdmin(() => h.countries.setDefault('DE'));

    expect(row.code).toBe('DE');
    expect(row.isDefault).toBe(true);
    expect(previous['isDefault']).toBe(false);
    expect(h.countryRows.filter((r) => r['isDefault']).map((r) => r['code'])).toEqual(['DE']);
    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'country.set_default',
      objectType: 'country',
      objectId: 'DE',
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: { isDefault: true },
    });
    expect(h.writesOutside).toEqual([]);
    expect(h.invalidate).toHaveBeenCalledTimes(1);
  });

  it('setDefault on the country that already is the default writes and records nothing', async () => {
    const h = harness({ countries: [storedCountry('PL', { isDefault: true }), storedCountry('DE')] });

    const row = await asAdmin(() => h.countries.setDefault('PL'));

    expect(row.code).toBe('PL');
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.writesOutside).toEqual([]);
    expect(h.invalidate).not.toHaveBeenCalled();
  });

  it('setDefault on an inactive country is refused and leaves the default where it was', async () => {
    const h = harness({ countries: [storedCountry('PL', { isDefault: true }), storedCountry('DE', { isActive: false })] });

    await expect(asAdmin(() => h.countries.setDefault('DE'))).rejects.toMatchObject({ statusCode: 409 });

    expect(h.countryRows.filter((r) => r['isDefault']).map((r) => r['code'])).toEqual(['PL']);
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
  });

  it('remove records one `country.delete` entry with the label, on the transaction', async () => {
    const h = harness({ countries: [storedCountry('PL', { isDefault: true }), storedCountry('DE', { label: 'Germany' })] });

    await asAdmin(() => h.countries.remove('DE'));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'country.delete',
      objectType: 'country',
      objectId: 'DE',
      actorAdminUserId: ADMIN_USER,
      stateBefore: { label: 'Germany' },
      stateAfter: null,
    });
    expect(h.countryRows.map((r) => r['code'])).toEqual(['PL']);
    expect(h.writesOutside).toEqual([]);
    expect(h.invalidate).toHaveBeenCalledTimes(1);
  });

  it('removing the default country, or one that does not exist, is refused and records nothing', async () => {
    const h = harness({ countries: [storedCountry('PL', { isDefault: true })] });

    await expect(asAdmin(() => h.countries.remove('PL'))).rejects.toMatchObject({ statusCode: 409 });
    await expect(asAdmin(() => h.countries.remove('XX'))).rejects.toMatchObject({ statusCode: 404 });

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.countryRows).toHaveLength(1);
  });
});

describe('a language ↔ country link write is a Command (#2474)', () => {
  it('upsert of a new link records one `language_country.upsert` entry, on the transaction', async () => {
    const h = harness({ countries: [storedCountry('PL')] });

    await asAdmin(() => h.links.upsert({ languageCode: 'pl-PL', countryCode: 'PL' }));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'language_country.upsert',
      objectType: 'language_country',
      objectId: 'pl-PL:PL',
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: { isPrimary: false },
    });
    expect(h.writesOutside).toEqual([]);
    expect(h.linkRows.map((r) => `${r['languageCode']}:${r['countryCode']}`)).toEqual(['pl-PL:PL']);
    expect(h.invalidate).toHaveBeenCalledTimes(1);
  });

  it('a primary link demotes the previous primary on the transaction, with one entry about the new link only', async () => {
    const previous = storedLink('en-US', 'PL', true);
    const h = harness({ countries: [storedCountry('PL')], links: [previous] });

    const row = await asAdmin(() => h.links.upsert({ languageCode: 'pl-PL', countryCode: 'PL', isPrimary: true }));

    expect(row.isPrimary).toBe(true);
    expect(previous['isPrimary']).toBe(false);
    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'language_country.upsert',
      objectId: 'pl-PL:PL',
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: { isPrimary: true },
    });
    expect(h.writesOutside).toEqual([]);
  });

  it('upsert of a stored link records one entry with its primary flag', async () => {
    const h = harness({ countries: [storedCountry('PL')], links: [storedLink('pl-PL', 'PL', true)] });

    await asAdmin(() => h.links.upsert({ languageCode: 'pl-PL', countryCode: 'PL', isPrimary: false }));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'language_country.upsert',
      objectId: 'pl-PL:PL',
      stateAfter: { isPrimary: false },
    });
    expect(h.linkRows[0]).toMatchObject({ isPrimary: false });
    expect(h.writesOutside).toEqual([]);
  });

  it('a link to a country that does not exist is refused and records nothing', async () => {
    const h = harness({ countries: [storedCountry('PL')], links: [storedLink('en-US', 'PL', true)] });

    await expect(
      asAdmin(() => h.links.upsert({ languageCode: 'pl-PL', countryCode: 'XX', isPrimary: true })),
    ).rejects.toMatchObject({ statusCode: 404 });

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.linkRows).toHaveLength(1);
  });

  it('remove records one `language_country.delete` entry, on the transaction', async () => {
    const h = harness({ countries: [storedCountry('PL')], links: [storedLink('pl-PL', 'PL')] });

    await asAdmin(() => h.links.remove('pl-PL', 'PL'));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'language_country.delete',
      objectType: 'language_country',
      objectId: 'pl-PL:PL',
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: null,
    });
    expect(h.linkRows).toEqual([]);
    expect(h.writesOutside).toEqual([]);
    expect(h.invalidate).toHaveBeenCalledTimes(1);
  });

  it('removing a link that does not exist writes nothing and records nothing', async () => {
    const h = harness({ countries: [storedCountry('PL')] });

    await asAdmin(() => h.links.remove('pl-PL', 'PL'));

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.invalidate).not.toHaveBeenCalled();
  });
});

describe('a translation write is a Command (#2474)', () => {
  it('upsert of a new translation records one `dictionary_translation.upsert` entry, on the transaction', async () => {
    const h = harness({ countries: [storedCountry('DE')] });

    await asAdmin(() =>
      h.translations.upsert({ entryType: 'country', entryCode: 'DE', languageCode: 'pl-PL', label: 'Niemcy' }),
    );

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'dictionary_translation.upsert',
      objectType: 'dictionary_translation',
      objectId: 'country:DE:pl-PL',
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: { label: 'Niemcy' },
    });
    expect(h.writesOutside).toEqual([]);
    expect(h.translationRows).toHaveLength(1);
    expect(h.invalidate).toHaveBeenCalledTimes(1);
  });

  it('upsert of a stored translation changes its label and records one entry', async () => {
    const h = harness({ translations: [storedTranslation('currency', 'EUR', 'pl-PL', 'Euro')] });

    await asAdmin(() =>
      h.translations.upsert({ entryType: 'currency', entryCode: 'EUR', languageCode: 'pl-PL', label: 'Euro (PL)' }),
    );

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'dictionary_translation.upsert',
      objectId: 'currency:EUR:pl-PL',
      stateAfter: { label: 'Euro (PL)' },
    });
    expect(h.translationRows[0]).toMatchObject({ label: 'Euro (PL)' });
    expect(h.writesOutside).toEqual([]);
  });

  it('a translation into an inactive language is refused and records nothing', async () => {
    const h = harness({ countries: [storedCountry('DE')] });

    await expect(
      asAdmin(() =>
        h.translations.upsert({ entryType: 'country', entryCode: 'DE', languageCode: 'de-DE', label: 'Deutschland' }),
      ),
    ).rejects.toMatchObject({ statusCode: 409 });

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.translationRows).toEqual([]);
  });

  it('remove records one `dictionary_translation.delete` entry with the label, on the transaction', async () => {
    const h = harness({ translations: [storedTranslation('language', 'en-US', 'pl-PL', 'Angielski')] });

    await asAdmin(() => h.translations.remove('language', 'en-US', 'pl-PL'));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'dictionary_translation.delete',
      objectType: 'dictionary_translation',
      objectId: 'language:en-US:pl-PL',
      actorAdminUserId: ADMIN_USER,
      stateBefore: { label: 'Angielski' },
      stateAfter: null,
    });
    expect(h.translationRows).toEqual([]);
    expect(h.writesOutside).toEqual([]);
    expect(h.invalidate).toHaveBeenCalledTimes(1);
  });

  it('removing a translation that does not exist is refused and records nothing', async () => {
    const h = harness();

    await expect(asAdmin(() => h.translations.remove('country', 'DE', 'pl-PL'))).rejects.toMatchObject({
      statusCode: 404,
    });

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
  });
});
