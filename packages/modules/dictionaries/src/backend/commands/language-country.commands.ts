import { ERROR_CODES } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { Country } from '../entities/country.entity.js';
import { LanguageCountry } from '../entities/language-country.entity.js';

/**
 * The language ↔ country link Commands (issue #2474, Constitution XIII). The
 * dictionary admin screen links a language to a country, or unlinks it,
 * through `PUT` / `DELETE /api/v1/admin/dictionary/languages/:languageCode/countries/:countryCode`;
 * each runs one of these, and the Command Bus records the write's one audit
 * entry, with the actor it derives from the request, in the write's own
 * transaction.
 *
 * The action names, the object (`language_country`, keyed
 * `<languageCode>:<countryCode>`) and the recorded state are the ones the
 * service wrote by hand before. A `LanguageCountry` is `@GlobalEntity` and is
 * about no tenant-scoped record (`specs/conventions/audit-state.md` §5).
 */
export const LANGUAGE_COUNTRY_OBJECT_TYPE = 'language_country';
export const LANGUAGE_COUNTRY_UPSERT_ACTION = 'language_country.upsert';
export const LANGUAGE_COUNTRY_DELETE_ACTION = 'language_country.delete';

export interface UpsertLanguageCountryInput {
  languageCode: string;
  countryCode: string;
  isPrimary?: boolean;
}

export interface LanguageCountryUpsertCommandDeps {
  /** Whether `languages` holds the code — read through its published port. */
  languageExists(code: string): Promise<boolean>;
}

/**
 * `language_country.upsert` — links a language to a country, or changes the
 * primary flag of the stored link.
 *
 * Making a link primary changes more than one row: any other primary link of
 * the same country is demoted on the same transaction, which the partial
 * unique index `uniq_language_countries_primary_per_country` requires. The
 * entry is about the link written only and records nothing about a link it
 * demoted, as before.
 */
export function makeUpsertLanguageCountryCommand(
  deps: LanguageCountryUpsertCommandDeps,
  input: UpsertLanguageCountryInput,
): Command<LanguageCountry> {
  return {
    action: LANGUAGE_COUNTRY_UPSERT_ACTION,
    objectType: LANGUAGE_COUNTRY_OBJECT_TYPE,
    objectId: `${input.languageCode}:${input.countryCode}`,
    run: async ({ em }) => {
      // Validate parent rows exist — the FK enforces this too, but a clear
      // error message is more operator-friendly.
      const [languageExists, country] = await Promise.all([
        deps.languageExists(input.languageCode),
        em.findOne(Country, { code: input.countryCode }),
      ]);
      if (!languageExists) {
        throw new HttpError(
          404,
          ERROR_CODES.DICTIONARY_ENTRY_NOT_FOUND,
          `Language ${input.languageCode} not found.`,
        );
      }
      if (!country) {
        throw new HttpError(
          404,
          ERROR_CODES.DICTIONARY_ENTRY_NOT_FOUND,
          `Country ${input.countryCode} not found.`,
        );
      }

      const wantsPrimary = input.isPrimary === true;
      if (wantsPrimary) {
        await em.nativeUpdate(
          LanguageCountry,
          {
            countryCode: input.countryCode,
            isPrimary: true,
            languageCode: { $ne: input.languageCode },
          },
          { isPrimary: false },
        );
      }

      const existing = await em.findOne(LanguageCountry, {
        languageCode: input.languageCode,
        countryCode: input.countryCode,
      });
      if (existing) {
        if (input.isPrimary !== undefined) existing.isPrimary = wantsPrimary;
        await em.flush();
        return { result: existing, before: null, after: { isPrimary: existing.isPrimary } };
      }
      const row = em.create(LanguageCountry, {
        languageCode: input.languageCode,
        countryCode: input.countryCode,
        ...(input.isPrimary !== undefined ? { isPrimary: wantsPrimary } : {}),
      });
      em.persist(row);
      await em.flush();
      return { result: row, before: null, after: { isPrimary: row.isPrimary } };
    },
  };
}

/**
 * `language_country.delete` — unlinks a language from a country. A link that
 * does not exist is not an error (the route answers 204 either way): nothing
 * is written, and nothing recorded. Answers whether a row was removed.
 */
export function makeRemoveLanguageCountryCommand(languageCode: string, countryCode: string): Command<boolean> {
  return {
    action: LANGUAGE_COUNTRY_DELETE_ACTION,
    objectType: LANGUAGE_COUNTRY_OBJECT_TYPE,
    objectId: `${languageCode}:${countryCode}`,
    run: async ({ em }) => {
      const row = await em.findOne(LanguageCountry, { languageCode, countryCode });
      if (!row) return { result: false, skipAudit: true };
      em.remove(row);
      await em.flush();
      return { result: true, before: null, after: null };
    },
  };
}
