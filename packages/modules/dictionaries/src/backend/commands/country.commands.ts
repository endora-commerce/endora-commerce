import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, type DictionaryReference } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { Country } from '../entities/country.entity.js';

/**
 * The country Commands (issue #2474, Constitution XIII). The dictionary admin
 * screen's country writes — create, update, default change and removal — each
 * run one of these, and the Command Bus records the write's one audit entry,
 * with the actor it derives from the request, in the write's own transaction.
 *
 * The action names, the object (`country`, keyed by its ISO alpha-2 code) and
 * the recorded state are the ones the service wrote by hand before. A
 * `Country` is `@GlobalEntity` and is about no tenant-scoped record, so its
 * entry may carry values (`specs/conventions/audit-state.md` §5): the label,
 * and the active flag on an update.
 *
 * The invariants — one default, the default stays active, at least one active
 * country, no delete while a consumer names the code — are checked on the
 * Command's transaction, so a refusal writes and records nothing.
 */
export const COUNTRY_OBJECT_TYPE = 'country';
export const COUNTRY_CREATE_ACTION = 'country.create';
export const COUNTRY_UPDATE_ACTION = 'country.update';
export const COUNTRY_SET_DEFAULT_ACTION = 'country.set_default';
export const COUNTRY_DELETE_ACTION = 'country.delete';

export type CountryRegion = 'Africa' | 'Americas' | 'Asia' | 'Europe' | 'Oceania' | 'Antarctic';

export interface CreateCountryInput {
  code: string;
  alpha3Code: string;
  numericCode: string;
  label: string;
  region: CountryRegion;
  subregion?: string | null;
  dialCode?: string | null;
  isEuMember?: boolean;
  defaultCurrencyCode?: string | null;
  isActive?: boolean;
  sortOrder?: number;
}

export interface UpdateCountryInput {
  alpha3Code?: string;
  numericCode?: string;
  label?: string;
  region?: CountryRegion;
  subregion?: string | null;
  dialCode?: string | null;
  isEuMember?: boolean;
  defaultCurrencyCode?: string | null;
  isActive?: boolean;
  sortOrder?: number;
}

/** What `country.set_default` answers: the country, and whether this write promoted it. */
export interface CountrySetDefaultResult {
  readonly country: Country;
  readonly changed: boolean;
}

export interface CountryRemoveCommandDeps {
  /** Every consumer reference to the code; the blocking ones refuse the delete. */
  countDependents(code: string): Promise<DictionaryReference[]>;
}

/** `country.create` — adds a country with a code no row holds yet. */
export function makeCreateCountryCommand(input: CreateCountryInput): Command<Country> {
  return {
    action: COUNTRY_CREATE_ACTION,
    objectType: COUNTRY_OBJECT_TYPE,
    objectId: input.code,
    run: async ({ em }) => {
      const existing = await em.findOne(Country, { code: input.code });
      if (existing) {
        // Issue #643 — the family's code, owned by `dictionaries`. `details.code`
        // names the dictionary; the entry's own code is `entryCode`, because the
        // envelope reads `details.code` as the refusal token.
        throw new HttpError(
          409,
          ERROR_CODES.DICTIONARY_ENTRY_CODE_TAKEN,
          `Country ${input.code} already exists.`,
          { code: 'country', entryCode: input.code },
        );
      }
      const row = em.create(Country, {
        code: input.code,
        alpha3Code: input.alpha3Code,
        numericCode: input.numericCode,
        label: input.label,
        region: input.region,
        ...(input.subregion !== undefined ? { subregion: input.subregion } : {}),
        ...(input.dialCode !== undefined ? { dialCode: input.dialCode } : {}),
        ...(input.isEuMember !== undefined ? { isEuMember: input.isEuMember } : {}),
        ...(input.defaultCurrencyCode !== undefined
          ? { defaultCurrencyCode: input.defaultCurrencyCode }
          : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
      });
      em.persist(row);
      await em.flush();
      return { result: row, before: null, after: { label: row.label } };
    },
  };
}

/** `country.update` — the dictionary screen's edit of every column but the code and the default flag. */
export function makeUpdateCountryCommand(code: string, input: UpdateCountryInput): Command<Country> {
  return {
    action: COUNTRY_UPDATE_ACTION,
    objectType: COUNTRY_OBJECT_TYPE,
    objectId: code,
    run: async ({ em }) => {
      const existing = await em.findOne(Country, { code });
      if (!existing) {
        throw new HttpError(404, ERROR_CODES.DICTIONARY_ENTRY_NOT_FOUND, `Country ${code} not found.`);
      }
      await assertMayDeactivate(em, existing, input.isActive);

      if (input.alpha3Code !== undefined) existing.alpha3Code = input.alpha3Code;
      if (input.numericCode !== undefined) existing.numericCode = input.numericCode;
      if (input.label !== undefined) existing.label = input.label;
      if (input.region !== undefined) existing.region = input.region;
      if (input.subregion !== undefined) existing.subregion = input.subregion;
      if (input.dialCode !== undefined) existing.dialCode = input.dialCode;
      if (input.isEuMember !== undefined) existing.isEuMember = input.isEuMember;
      if (input.defaultCurrencyCode !== undefined) {
        existing.defaultCurrencyCode = input.defaultCurrencyCode;
      }
      if (input.isActive !== undefined) existing.isActive = input.isActive;
      if (input.sortOrder !== undefined) existing.sortOrder = input.sortOrder;
      await em.flush();
      return {
        result: existing,
        before: null,
        after: { label: existing.label, isActive: existing.isActive },
      };
    },
  };
}

/**
 * `country.set_default` — makes `code` the one default country.
 *
 * One write changes two rows: the previous default is demoted and `code` is
 * promoted, on the same transaction. The entry is about the new default only
 * and records nothing about the row it demoted, as before. A country that
 * already is the default is answered as it is, with nothing written or recorded.
 */
export function makeSetDefaultCountryCommand(code: string): Command<CountrySetDefaultResult> {
  return {
    action: COUNTRY_SET_DEFAULT_ACTION,
    objectType: COUNTRY_OBJECT_TYPE,
    objectId: code,
    run: async ({ em }) => {
      const target = await em.findOne(Country, { code });
      if (!target) {
        throw new HttpError(404, ERROR_CODES.DICTIONARY_ENTRY_NOT_FOUND, `Country ${code} not found.`);
      }
      if (!target.isActive) {
        throw new HttpError(
          409,
          ERROR_CODES.DICTIONARY_DEFAULT_ENTRY_INACTIVE,
          'Cannot mark an inactive country as default.',
          { code: 'country', entryCode: target.code },
        );
      }
      if (target.isDefault) return { result: { country: target, changed: false }, skipAudit: true };

      // Demote, then promote: the partial unique index allows one default row.
      await em.nativeUpdate(Country, { isDefault: true }, { isDefault: false });
      await em.nativeUpdate(Country, { code }, { isDefault: true });
      target.isDefault = true;
      await em.flush();
      return { result: { country: target, changed: true }, before: null, after: { isDefault: true } };
    },
  };
}

/** `country.delete` — removes a country that is not the default and that no consumer names. */
export function makeRemoveCountryCommand(deps: CountryRemoveCommandDeps, code: string): Command<void> {
  return {
    action: COUNTRY_DELETE_ACTION,
    objectType: COUNTRY_OBJECT_TYPE,
    objectId: code,
    run: async ({ em }) => {
      const row = await em.findOne(Country, { code });
      if (!row) {
        throw new HttpError(404, ERROR_CODES.DICTIONARY_ENTRY_NOT_FOUND, `Country ${code} not found.`);
      }
      if (row.isDefault) {
        throw new HttpError(
          409,
          ERROR_CODES.DICTIONARY_DEFAULT_CANNOT_BE_DEACTIVATED,
          'Cannot delete the default country. Promote a different country first.',
        );
      }
      const dependents = await deps.countDependents(code);
      // Which references refuse the delete is the contributing module's call,
      // carried on the descriptor.
      const total = dependents
        .filter((reference) => reference.blocking)
        .reduce((sum, reference) => sum + reference.count, 0);
      if (total > 0) {
        throw new HttpError(
          409,
          ERROR_CODES.DICTIONARY_ENTRY_HAS_DEPENDENTS,
          `Country ${code} cannot be deleted because ${total} consumer reference(s) exist.`,
          [{ path: 'consumers', issue: JSON.stringify(dependents) }],
        );
      }
      const before = { label: row.label };
      em.remove(row);
      await em.flush();
      return { result: undefined, before, after: null };
    },
  };
}

/** The default stays active, and at least one country stays active. */
async function assertMayDeactivate(
  em: EntityManager,
  existing: Country,
  isActive: boolean | undefined,
): Promise<void> {
  if (isActive === false && existing.isDefault) {
    throw new HttpError(
      409,
      ERROR_CODES.DICTIONARY_DEFAULT_CANNOT_BE_DEACTIVATED,
      'Cannot deactivate the default country. Promote a different country first.',
    );
  }
  if (isActive === false && existing.isActive) {
    const otherActive = await em.count(Country, { isActive: true, code: { $ne: existing.code } });
    if (otherActive === 0) {
      throw new HttpError(
        409,
        ERROR_CODES.DICTIONARY_LAST_ACTIVE_ENTRY,
        'At least one country must remain active.',
      );
    }
  }
}
