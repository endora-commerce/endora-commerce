import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, type DictionaryReference } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { Currency } from '../entities/currency.entity.js';

/**
 * The currency Commands (issue #2474, Constitution XIII). Both admin surfaces —
 * `/api/v1/admin/currencies/*` and `dictionaries`'
 * `/api/v1/admin/dictionary/currencies/*`, over `currencyAdminPort` — reach
 * them through `CurrencyService`; the Command Bus records each write's one
 * audit entry, with the actor it derives from the request, in the write's own
 * transaction. A refusal throws inside the Command, so it rolls back and
 * records nothing.
 *
 * The action names, the object (`currency`, keyed by the ISO code) and the
 * recorded state are the ones the service wrote by hand before. A `Currency` is
 * `@GlobalEntity` and is about no tenant-scoped record, so its entry may carry
 * values (`specs/conventions/audit-state.md` §5): the label, and the active and
 * default flags.
 */
export const CURRENCY_CREATE_ACTION = 'currency.create';
export const CURRENCY_UPSERT_ACTION = 'currency.upsert';
export const CURRENCY_UPDATE_ACTION = 'currency.update';
export const CURRENCY_SET_DEFAULT_ACTION = 'currency.set_default';
export const CURRENCY_DELETE_ACTION = 'currency.delete';
export const CURRENCY_OBJECT_TYPE = 'currency';

export interface CurrencyCreateInput {
  code: string;
  label: string;
  symbol: string;
  symbolPosition?: 'prefix' | 'suffix';
  decimalPlaces?: number;
  isActive?: boolean;
  sortOrder?: number;
}

export interface CurrencyUpsertInput {
  code: string;
  label: string;
  symbol: string;
  isActive?: boolean;
  sortOrder?: number;
}

export interface CurrencyUpdateInput {
  label?: string;
  symbol?: string;
  symbolPosition?: 'prefix' | 'suffix';
  decimalPlaces?: number;
  isActive?: boolean;
  sortOrder?: number;
}

/** What a Command that may find nothing to write answers. */
export interface CurrencyWriteResult<T> {
  readonly value: T;
  /** False when the Command wrote nothing, so there is no cache to drop. */
  readonly changed: boolean;
}

/**
 * Refuses to deactivate the default currency or the only active one: the two
 * invariants `upsert` and `update` share.
 */
async function assertMayDeactivate(em: EntityManager, existing: Currency, isActive: boolean | undefined): Promise<void> {
  if (isActive !== false) return;
  if (existing.isDefault) {
    throw new HttpError(
      409,
      ERROR_CODES.DICTIONARY_DEFAULT_CANNOT_BE_DEACTIVATED,
      'Cannot deactivate the default currency. Promote a different currency first.',
    );
  }
  if (existing.isActive) {
    const otherActive = await em.count(Currency, { isActive: true, code: { $ne: existing.code } });
    if (otherActive === 0) {
      throw new HttpError(
        409,
        ERROR_CODES.DICTIONARY_LAST_ACTIVE_ENTRY,
        'At least one currency must remain active.',
      );
    }
  }
}

/** `currency.create` — adds a currency; a code that exists is refused. */
export function makeCreateCurrencyCommand(input: CurrencyCreateInput): Command<Currency> {
  return {
    action: CURRENCY_CREATE_ACTION,
    objectType: CURRENCY_OBJECT_TYPE,
    objectId: input.code,
    run: async ({ em }) => {
      const existing = await em.findOne(Currency, { code: input.code });
      if (existing) {
        // Issue #643 — the family's code, owned by `dictionaries`. `details.code`
        // names the dictionary; the entry's own code is `entryCode`, because the
        // envelope reads `details.code` as the refusal token.
        throw new HttpError(
          409,
          ERROR_CODES.DICTIONARY_ENTRY_CODE_TAKEN,
          `Currency ${input.code} already exists.`,
          { code: 'currency', entryCode: input.code },
        );
      }
      const row = em.create(Currency, {
        code: input.code,
        label: input.label,
        symbol: input.symbol,
        ...(input.symbolPosition !== undefined ? { symbolPosition: input.symbolPosition } : {}),
        ...(input.decimalPlaces !== undefined ? { decimalPlaces: input.decimalPlaces } : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
      });
      em.persist(row);
      await em.flush();
      return { result: row, before: null, after: { label: row.label } };
    },
  };
}

/**
 * `currency.upsert` — the legacy `PUT /api/v1/admin/currencies/:code`: creates
 * the currency, or changes its label, symbol, active flag and sort order.
 */
export function makeUpsertCurrencyCommand(input: CurrencyUpsertInput): Command<Currency> {
  return {
    action: CURRENCY_UPSERT_ACTION,
    objectType: CURRENCY_OBJECT_TYPE,
    objectId: input.code,
    run: async ({ em }) => {
      const existing = await em.findOne(Currency, { code: input.code });
      if (existing) {
        await assertMayDeactivate(em, existing, input.isActive);
        existing.label = input.label;
        existing.symbol = input.symbol;
        if (input.isActive !== undefined) existing.isActive = input.isActive;
        if (input.sortOrder !== undefined) existing.sortOrder = input.sortOrder;
        await em.flush();
        return { result: existing, before: null, after: { label: existing.label } };
      }
      const row = em.create(Currency, {
        code: input.code,
        label: input.label,
        symbol: input.symbol,
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
      });
      em.persist(row);
      await em.flush();
      return { result: row, before: null, after: { label: row.label } };
    },
  };
}

/** `currency.update` — the dictionary surface's update of any column. */
export function makeUpdateCurrencyCommand(code: string, input: CurrencyUpdateInput): Command<Currency> {
  return {
    action: CURRENCY_UPDATE_ACTION,
    objectType: CURRENCY_OBJECT_TYPE,
    objectId: code,
    run: async ({ em }) => {
      const existing = await em.findOne(Currency, { code });
      if (!existing) {
        throw new HttpError(404, ERROR_CODES.DICTIONARY_ENTRY_NOT_FOUND, `Currency ${code} not found.`);
      }
      await assertMayDeactivate(em, existing, input.isActive);
      if (input.decimalPlaces !== undefined && (input.decimalPlaces < 0 || input.decimalPlaces > 6)) {
        throw new HttpError(409, ERROR_CODES.VALIDATION_FAILED, 'decimalPlaces must be between 0 and 6.');
      }
      if (input.label !== undefined) existing.label = input.label;
      if (input.symbol !== undefined) existing.symbol = input.symbol;
      if (input.symbolPosition !== undefined) existing.symbolPosition = input.symbolPosition;
      if (input.decimalPlaces !== undefined) existing.decimalPlaces = input.decimalPlaces;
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
 * `currency.set_default` — promotes `code` to the platform default.
 *
 * Two rows change: the currency promoted and the one it replaces. This is one
 * Command and one entry, about the promoted currency (`{ isDefault: true }`, as
 * before); the previous default is demoted on the same transaction, so a
 * promotion that fails leaves it the default, and it has no entry of its own.
 * Promoting the currency that is already the default writes and records
 * nothing.
 */
export function makeSetDefaultCurrencyCommand(code: string): Command<CurrencyWriteResult<Currency>> {
  return {
    action: CURRENCY_SET_DEFAULT_ACTION,
    objectType: CURRENCY_OBJECT_TYPE,
    objectId: code,
    run: async ({ em }) => {
      const target = await em.findOne(Currency, { code });
      if (!target) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Currency ${code} not found.`);
      }
      if (!target.isActive) {
        throw new HttpError(
          409,
          ERROR_CODES.DICTIONARY_DEFAULT_ENTRY_INACTIVE,
          'Cannot mark an inactive currency as default.',
          { code: 'currency', entryCode: target.code },
        );
      }
      if (target.isDefault) return { result: { value: target, changed: false }, skipAudit: true };

      // Demote, then promote: at most one row is the default
      // (`uniq_currencies_one_default`, a partial unique index), so the order
      // matters, and both statements are on the Command's transaction.
      await em.nativeUpdate(Currency, { isDefault: true }, { isDefault: false });
      await em.nativeUpdate(Currency, { code }, { isDefault: true });
      target.isDefault = true;
      await em.flush();
      return { result: { value: target, changed: true }, before: null, after: { isDefault: true } };
    },
  };
}

export interface CurrencyDeleteCommandDeps {
  /** Every consumer reference to the code, blocking or not (`CurrencyService.countDependents`). */
  countDependents(code: string): Promise<DictionaryReference[]>;
}

/**
 * `currency.delete` — removes the currency. A code that does not exist is not
 * an error (the routes answer 204 either way): nothing is written, and nothing
 * recorded. The default currency, and one a consumer still references, are
 * refused.
 */
export function makeDeleteCurrencyCommand(
  deps: CurrencyDeleteCommandDeps,
  code: string,
): Command<CurrencyWriteResult<void>> {
  return {
    action: CURRENCY_DELETE_ACTION,
    objectType: CURRENCY_OBJECT_TYPE,
    objectId: code,
    run: async ({ em }) => {
      const row = await em.findOne(Currency, { code });
      if (!row) return { result: { value: undefined, changed: false }, skipAudit: true };
      if (row.isDefault) {
        throw new HttpError(
          409,
          ERROR_CODES.DICTIONARY_DEFAULT_CANNOT_BE_DEACTIVATED,
          'Cannot remove the default currency.',
        );
      }
      const dependents = await deps.countDependents(code);
      // A non-blocking reference is still reported — `countries.default_currency_code`
      // has `on delete set null`, so it is a column an operator is about to blank
      // rather than a delete to refuse. Which references are which is the
      // contributing module's call, carried on the descriptor.
      const blocking = dependents
        .filter((reference) => reference.blocking)
        .reduce((total, reference) => total + reference.count, 0);
      if (blocking > 0) {
        throw new HttpError(
          409,
          ERROR_CODES.DICTIONARY_ENTRY_HAS_DEPENDENTS,
          `Currency ${code} cannot be deleted because ${blocking} consumer reference(s) exist.`,
          [{ path: 'consumers', issue: JSON.stringify(dependents) }],
        );
      }
      const before = { label: row.label };
      em.remove(row);
      await em.flush();
      return { result: { value: undefined, changed: true }, before, after: null };
    },
  };
}
