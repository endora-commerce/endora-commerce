// Boot-time seed reconciler for the Dictionary module
// (feature 017 / R6 / T011).
//
// Responsibilities (idempotent — safe to run on every backend boot):
//
//   1. Insert any currency from CURRENCY_SEED whose `code` is missing —
//      through `currencySeedPort`, because the table belongs to `currencies`
//      (feature 077, D-87: this step used to be a raw `insert into
//      "currencies"`, a write into another module's table that named no import
//      specifier and so crossed the boundary invisibly).
//      Currencies that already exist are NEVER updated by the reconciler;
//      the migration's defaults stand and operators may edit any field
//      via Admin UI without fear of being overwritten on the next boot.
//   2. Insert any country from COUNTRY_SEED whose `code` is missing.
//   3. Languages — both through `languageSeedPort`, for the same reason step 1
//      goes through `currencySeedPort`:
//      a. insert any language of LANGUAGE_CATALOGUE (every ISO 639-1 code)
//         whose `code` is missing, **inactive**. This is how an installation
//         that predates the catalogue receives it: on its next boot. A row
//         that exists is never updated, so an operator's label, sort order and
//         above all activation survive every later boot.
//      b. backfill `languages.native_label` ONLY when it is still the empty
//         string left by migration 038. Once an operator (or this reconciler)
//         sets it to a non-empty value, future boots leave it alone.
//   4. Insert seeded translations for every (entry_type, entry_code,
//      language_code) row that doesn't already exist. Existing rows are
//      preserved verbatim (operators may edit; the reconciler will not
//      revert their changes).
//   5. Insert seeded language↔country associations for every
//      (language_code, country_code) row that doesn't already exist: the
//      shipped primaries of `language-countries.ts`, then one non-primary link
//      per catalogue language and country. A link is made only between rows
//      that both exist, so a catalogue country the dictionary does not hold is
//      skipped — and picked up on the first boot after an operator adds it.
//
// "Insert what is missing" has one consequence worth stating, and it is the
// same for all five steps: a seeded row an operator **deletes** comes back on
// the next boot. The durable way to retire a seeded entry is to leave it
// inactive, which is where every catalogue language starts.
//
// Every insert is gated by an existence check, which keeps a settled boot to a
// handful of reads — and is also idempotent on its own, with `on conflict do
// nothing`, because the check alone is not enough (issue #2130): the API and
// the worker build the same server and both run this reconciler at boot, so
// on a fresh database both find the same rows missing and both insert them.
// Each table's missing rows go in one statement, in key order, so two
// concurrent statements wait on each other's keys in the same order rather
// than deadlocking; `returning` counts what this process inserted.

import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  CurrencyReadPort,
  CurrencySeedPort,
  LanguageReadPort,
  LanguageSeedPort,
} from '@endora-commerce/contracts';
import { COUNTRY_SEED } from '../seed/countries.js';
import { CURRENCY_SEED } from '../seed/currencies.js';
import { POLISH_TRANSLATION_SEED } from '../seed/translations.pl-PL.js';
import { LANGUAGE_COUNTRY_SEED, type LanguageCountrySeedRow } from '../seed/language-countries.js';
import { languageCatalogueCountryLinks, languageCatalogueSeedRows } from '../seed/languages.js';

export interface SeedReconcilerSummary {
  countriesInserted: number;
  currenciesInserted: number;
  languagesInserted: number;
  languagesBackfilled: number;
  translationsInserted: number;
  languageCountriesInserted: number;
}

interface PresentCodes {
  countries: Set<string>;
  currencies: Set<string>;
  languages: Set<string>;
}

interface PresentTranslations {
  // Set of `${entryType}|${entryCode}|${languageCode}` keys.
  translations: Set<string>;
  // Set of `${languageCode}|${countryCode}` keys.
  languageCountries: Set<string>;
}

/**
 * The two tables this reconciler seeds that it does not own, and the read side
 * of both. Every one of them is a published port of the owning module — the
 * seam D-87's drain put where four raw statements used to be.
 */
export interface SeedReconcilerPorts {
  readonly currencySeed: CurrencySeedPort;
  readonly currencyRead: CurrencyReadPort;
  readonly languageSeed: LanguageSeedPort;
  readonly languageRead: LanguageReadPort;
}

export async function runDictionarySeedReconciler(
  emFactory: () => EntityManager,
  ports: SeedReconcilerPorts,
): Promise<SeedReconcilerSummary> {
  const em = emFactory();
  const conn = em.getConnection();
  const summary: SeedReconcilerSummary = {
    countriesInserted: 0,
    currenciesInserted: 0,
    languagesInserted: 0,
    languagesBackfilled: 0,
    translationsInserted: 0,
    languageCountriesInserted: 0,
  };

  // 1) Currencies and 3a) the language catalogue — insert missing rows, then
  // read the tables back. The order matters and is why seeding and reading are
  // not one call: step 2 only sets a country's `default_currency_code` when the
  // currency is really there, and step 5 only links a language that is.
  summary.currenciesInserted = await ports.currencySeed.ensureSeeded(CURRENCY_SEED);
  summary.languagesInserted = await ports.languageSeed.ensureSeeded(languageCatalogueSeedRows());
  const present = await loadPresentCodes(conn, ports);

  // 2) Countries — insert missing rows.
  const missingCountries = COUNTRY_SEED.filter((c) => !present.countries.has(c.code))
    .map((c) => ({
      code: c.code,
      alpha3Code: c.alpha3Code,
      numericCode: c.numericCode,
      label: c.label,
      region: c.region,
      subregion: c.subregion ?? null,
      dialCode: c.dialCode ?? null,
      isEuMember: c.isEuMember ?? false,
      // Defensive: only set defaultCurrencyCode if the currency exists.
      defaultCurrencyCode:
        c.defaultCurrencyCode && present.currencies.has(c.defaultCurrencyCode)
          ? c.defaultCurrencyCode
          : null,
      isActive: c.isActive ?? true,
      isDefault: c.isDefault ?? false,
      sortOrder: c.sortOrder ?? 0,
    }))
    .sort((a, b) => compareKeys(a.code, b.code));
  if (missingCountries.length > 0) {
    // `on conflict do nothing` names no target on purpose: a country meets
    // four unique indexes (the code, `alpha3_code`, `numeric_code` and, for
    // the seeded default, `uniq_countries_one_default`), and while two
    // identical inserts race, a target naming only the code would still let
    // one of the others raise. A seeded country one of whose other keys an
    // operator has given to another row is skipped rather than failing the
    // boot, as `language_countries` below skips a link that would be a second
    // primary.
    const inserted = (await conn.execute(
      `insert into "countries"
         ("code","alpha3_code","numeric_code","label","region","subregion",
          "dial_code","is_eu_member","default_currency_code",
          "is_active","is_default","sort_order","created_at","updated_at")
       select t."code", t."alpha3Code", t."numericCode", t."label", t."region", t."subregion",
              t."dialCode", t."isEuMember", t."defaultCurrencyCode",
              t."isActive", t."isDefault", t."sortOrder", now(), now()
         from jsonb_to_recordset(?::jsonb)
           as t("code" text, "alpha3Code" text, "numericCode" text, "label" text,
                "region" text, "subregion" text, "dialCode" text, "isEuMember" boolean,
                "defaultCurrencyCode" text, "isActive" boolean, "isDefault" boolean,
                "sortOrder" int)
       on conflict do nothing
       returning "code"`,
      [JSON.stringify(missingCountries)],
    )) as Array<{ code: string }>;
    summary.countriesInserted = inserted.length;
    // What is there now — this process's rows and the other's — is what the
    // translations and the language links below may hang off.
    present.countries = await loadCountryCodes(conn);
  }

  // 3b) Languages — backfill `native_label` ONLY when still the empty
  // string left by the migration, on the two languages migration 012 created.
  // The catalogue rows of step 3a arrive with theirs.
  summary.languagesBackfilled = await ports.languageSeed.backfillNativeLabels([
    { code: 'en-US', nativeLabel: 'English (US)' },
    { code: 'pl-PL', nativeLabel: 'Polski' },
  ]);

  // 4) Translations + 5) language↔country — load the existing keysets,
  // then insert only what's missing.
  const presentRels = await loadPresentTranslations(conn);

  const missingTranslations: Array<{
    key: string;
    entryType: string;
    entryCode: string;
    languageCode: string;
    label: string;
  }> = [];
  for (const t of POLISH_TRANSLATION_SEED) {
    const parentSet =
      t.entryType === 'country'
        ? present.countries
        : t.entryType === 'currency'
          ? present.currencies
          : present.languages;
    if (!parentSet.has(t.entryCode)) continue;
    if (!present.languages.has(t.languageCode)) continue;
    const key = `${t.entryType}|${t.entryCode}|${t.languageCode}`;
    if (presentRels.translations.has(key)) continue;
    presentRels.translations.add(key);
    missingTranslations.push({
      key,
      entryType: t.entryType,
      entryCode: t.entryCode,
      languageCode: t.languageCode,
      label: t.label,
    });
  }
  if (missingTranslations.length > 0) {
    missingTranslations.sort((a, b) => compareKeys(a.key, b.key));
    const inserted = (await conn.execute(
      `insert into "dictionary_translations"
         ("entry_type","entry_code","language_code","label","created_at","updated_at")
       select t."entryType", t."entryCode", t."languageCode", t."label", now(), now()
         from jsonb_to_recordset(?::jsonb)
           as t("entryType" text, "entryCode" text, "languageCode" text, "label" text)
       on conflict ("entry_type","entry_code","language_code") do nothing
       returning "entry_code"`,
      [
        JSON.stringify(
          missingTranslations.map((row) => ({
            entryType: row.entryType,
            entryCode: row.entryCode,
            languageCode: row.languageCode,
            label: row.label,
          })),
        ),
      ],
    )) as Array<{ entry_code: string }>;
    summary.translationsInserted = inserted.length;
  }

  // The shipped primaries first: a pair is inserted once, so where the two
  // lists ever named the same pair the primary flag would be the one kept.
  const missingLinks: LanguageCountrySeedRow[] = [];
  for (const lc of [...LANGUAGE_COUNTRY_SEED, ...languageCatalogueCountryLinks()]) {
    if (!present.languages.has(lc.languageCode)) continue;
    if (!present.countries.has(lc.countryCode)) continue;
    const key = `${lc.languageCode}|${lc.countryCode}`;
    if (presentRels.languageCountries.has(key)) continue;
    presentRels.languageCountries.add(key);
    missingLinks.push(lc);
  }
  if (missingLinks.length > 0) {
    // One statement, because the catalogue makes this a few hundred rows on
    // the boot that first sees it. `on conflict do nothing` names no target on
    // purpose, so it answers for both unique indexes: the primary key, when
    // another backend booting beside this one got there first, and
    // `uniq_language_countries_primary_per_country`, when an operator has made
    // a different language a country's primary and removed the shipped link —
    // re-inserting that link as primary used to be a unique violation at boot.
    // The operator's choice stands and the row is skipped.
    // The rows travel as one JSON parameter, so the statement is a literal a
    // text-reading check can still see as a write to `language_countries`.
    const inserted = (await conn.execute(
      `insert into "language_countries"
         ("language_code","country_code","is_primary","created_at")
       select t."languageCode", t."countryCode", t."isPrimary", now()
         from jsonb_to_recordset(?::jsonb)
           as t("languageCode" text, "countryCode" text, "isPrimary" boolean)
       on conflict do nothing
       returning "language_code"`,
      [JSON.stringify(missingLinks)],
    )) as Array<{ language_code: string }>;
    summary.languageCountriesInserted = inserted.length;
  }

  return summary;
}

type ConnectionLike = ReturnType<EntityManager['getConnection']>;

/**
 * `countries` is this module's own table and is read in SQL; the other two are
 * read through their owners' published read ports, which is what retires the
 * `select "code" from "currencies"` / `"languages"` pair D-87 seeded.
 */
async function loadPresentCodes(
  conn: ConnectionLike,
  ports: SeedReconcilerPorts,
): Promise<PresentCodes> {
  const [countries, currencies, languages] = await Promise.all([
    loadCountryCodes(conn),
    ports.currencyRead.list(),
    ports.languageRead.list(),
  ]);
  return {
    countries,
    currencies: new Set(currencies.map((r) => r.code)),
    languages: new Set(languages.map((r) => r.code)),
  };
}

async function loadCountryCodes(conn: ConnectionLike): Promise<Set<string>> {
  const rows = (await conn.execute(`select "code" from "countries"`)) as Array<{ code: string }>;
  return new Set(rows.map((r) => r.code));
}

/** A code-point order both processes agree on, whatever their locale. */
function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

async function loadPresentTranslations(conn: ConnectionLike): Promise<PresentTranslations> {
  const [translations, languageCountries] = await Promise.all([
    conn.execute(
      `select "entry_type","entry_code","language_code" from "dictionary_translations"`,
    ) as Promise<Array<{ entry_type: string; entry_code: string; language_code: string }>>,
    conn.execute(
      `select "language_code","country_code" from "language_countries"`,
    ) as Promise<Array<{ language_code: string; country_code: string }>>,
  ]);
  return {
    translations: new Set(
      translations.map((r) => `${r.entry_type}|${r.entry_code}|${r.language_code}`),
    ),
    languageCountries: new Set(
      languageCountries.map((r) => `${r.language_code}|${r.country_code}`),
    ),
  };
}
