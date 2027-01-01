import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, type DictionaryReference } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { Language } from '../entities/language.entity.js';

/**
 * The language Commands (issue #2474, Constitution XIII). The dictionary admin
 * screen writes through `languageAdminPort` (`create`, `update`, `setDefault`,
 * `remove`) and the legacy `PUT /api/v1/admin/languages/:code` through
 * `upsert`; each runs one of these, and the Command Bus records the write's one
 * audit entry, with the actor it derives from the request, in the write's own
 * transaction.
 *
 * The action names, the object (`language`, keyed by its code) and the
 * recorded state are the ones the service wrote by hand before. A `Language` is
 * `@GlobalEntity` and is about no tenant-scoped record, so its entry may carry
 * values (`specs/conventions/audit-state.md` §5): the label, and the active flag
 * on an update.
 *
 * The invariants — one default, the default stays active, at least one active
 * language, no fallback cycle, no delete while a consumer names the code — are
 * checked on the Command's transaction, so a refusal writes and records nothing.
 */
export const LANGUAGE_OBJECT_TYPE = 'language';
export const LANGUAGE_CREATE_ACTION = 'language.create';
export const LANGUAGE_UPSERT_ACTION = 'language.upsert';
export const LANGUAGE_UPDATE_ACTION = 'language.update';
export const LANGUAGE_SET_DEFAULT_ACTION = 'language.set_default';
export const LANGUAGE_DELETE_ACTION = 'language.delete';

export interface LanguageCreateInput {
  code: string;
  label: string;
  nativeLabel: string;
  isRtl?: boolean;
  fallbackCode?: string | null;
  isActive?: boolean;
  sortOrder?: number;
}

export interface LanguageUpsertInput {
  code: string;
  label: string;
  isActive?: boolean;
  sortOrder?: number;
}

export interface LanguageUpdateInput {
  label?: string;
  nativeLabel?: string;
  isRtl?: boolean;
  fallbackCode?: string | null;
  isActive?: boolean;
  sortOrder?: number;
}

/** What `language.set_default` answers: the language, and whether this write promoted it. */
export interface LanguageSetDefaultResult {
  readonly language: Language;
  readonly changed: boolean;
}

export interface LanguageRemoveCommandDeps {
  /** Every consumer reference to the code; the blocking ones refuse the delete. */
  countDependents(code: string): Promise<DictionaryReference[]>;
}

/** `language.create` — adds a language with a code no row holds yet. */
export function makeCreateLanguageCommand(input: LanguageCreateInput): Command<Language> {
  return {
    action: LANGUAGE_CREATE_ACTION,
    objectType: LANGUAGE_OBJECT_TYPE,
    objectId: input.code,
    run: async ({ em }) => {
      const existing = await em.findOne(Language, { code: input.code });
      if (existing) {
        // Issue #643 — the family's code, owned by `dictionaries`. `details.code`
        // names the dictionary; the entry's own code is `entryCode`, because the
        // envelope reads `details.code` as the refusal token.
        throw new HttpError(
          409,
          ERROR_CODES.DICTIONARY_ENTRY_CODE_TAKEN,
          `Language ${input.code} already exists.`,
          { code: 'language', entryCode: input.code },
        );
      }
      if (input.fallbackCode !== undefined && input.fallbackCode !== null) {
        if (input.fallbackCode === input.code) {
          throw new HttpError(
            409,
            ERROR_CODES.DICTIONARY_FALLBACK_CYCLE,
            'A language cannot fall back to itself.',
          );
        }
        await assertNoFallbackCycle(em, input.code, input.fallbackCode);
      }
      const row = em.create(Language, {
        code: input.code,
        label: input.label,
        nativeLabel: input.nativeLabel,
        ...(input.isRtl !== undefined ? { isRtl: input.isRtl } : {}),
        ...(input.fallbackCode !== undefined ? { fallbackCode: input.fallbackCode } : {}),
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
 * `language.upsert` — the legacy endpoint's write: creates the language, or
 * changes the label, active flag and sort order of the stored one.
 */
export function makeUpsertLanguageCommand(input: LanguageUpsertInput): Command<Language> {
  return {
    action: LANGUAGE_UPSERT_ACTION,
    objectType: LANGUAGE_OBJECT_TYPE,
    objectId: input.code,
    run: async ({ em }) => {
      const existing = await em.findOne(Language, { code: input.code });
      if (existing) {
        await assertMayDeactivate(em, existing, input.isActive);
        existing.label = input.label;
        if (input.isActive !== undefined) existing.isActive = input.isActive;
        if (input.sortOrder !== undefined) existing.sortOrder = input.sortOrder;
        await em.flush();
        return { result: existing, before: null, after: { label: existing.label } };
      }
      const row = em.create(Language, {
        code: input.code,
        label: input.label,
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
      });
      em.persist(row);
      await em.flush();
      return { result: row, before: null, after: { label: row.label } };
    },
  };
}

/** `language.update` — the dictionary screen's edit of every column but the default flag. */
export function makeUpdateLanguageCommand(code: string, input: LanguageUpdateInput): Command<Language> {
  return {
    action: LANGUAGE_UPDATE_ACTION,
    objectType: LANGUAGE_OBJECT_TYPE,
    objectId: code,
    run: async ({ em }) => {
      const existing = await em.findOne(Language, { code });
      if (!existing) {
        throw new HttpError(
          404,
          ERROR_CODES.DICTIONARY_ENTRY_NOT_FOUND,
          `Language ${code} not found.`,
        );
      }
      await assertMayDeactivate(em, existing, input.isActive);
      if (input.fallbackCode !== undefined && input.fallbackCode !== null) {
        if (input.fallbackCode === code) {
          throw new HttpError(
            409,
            ERROR_CODES.DICTIONARY_FALLBACK_CYCLE,
            'A language cannot fall back to itself.',
          );
        }
        await assertNoFallbackCycle(em, code, input.fallbackCode);
      }

      if (input.label !== undefined) existing.label = input.label;
      if (input.nativeLabel !== undefined) existing.nativeLabel = input.nativeLabel;
      if (input.isRtl !== undefined) existing.isRtl = input.isRtl;
      if (input.fallbackCode !== undefined) existing.fallbackCode = input.fallbackCode;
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
 * `language.set_default` — makes `code` the one default language.
 *
 * One write changes two rows: the previous default is demoted and `code` is
 * promoted, on the same transaction. The entry is about the new default only
 * and records nothing about the row it demoted, as before. A language that
 * already is the default is answered as it is, with nothing written or recorded.
 */
export function makeSetDefaultLanguageCommand(code: string): Command<LanguageSetDefaultResult> {
  return {
    action: LANGUAGE_SET_DEFAULT_ACTION,
    objectType: LANGUAGE_OBJECT_TYPE,
    objectId: code,
    run: async ({ em }) => {
      const target = await em.findOne(Language, { code });
      if (!target) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Language ${code} not found.`);
      }
      if (!target.isActive) {
        throw new HttpError(
          409,
          ERROR_CODES.DICTIONARY_DEFAULT_ENTRY_INACTIVE,
          'Cannot mark an inactive language as default.',
          { code: 'language', entryCode: target.code },
        );
      }
      if (target.isDefault) return { result: { language: target, changed: false }, skipAudit: true };

      // Demote, then promote: the partial unique index allows one default row.
      await em.nativeUpdate(Language, { isDefault: true }, { isDefault: false });
      await em.nativeUpdate(Language, { code }, { isDefault: true });
      target.isDefault = true;
      await em.flush();
      return { result: { language: target, changed: true }, before: null, after: { isDefault: true } };
    },
  };
}

/**
 * `language.delete` — removes a language no consumer names. A code that does
 * not exist is not an error (the route answers 204 either way): nothing is
 * written, and nothing recorded. Answers whether a row was removed.
 */
export function makeRemoveLanguageCommand(deps: LanguageRemoveCommandDeps, code: string): Command<boolean> {
  return {
    action: LANGUAGE_DELETE_ACTION,
    objectType: LANGUAGE_OBJECT_TYPE,
    objectId: code,
    run: async ({ em }) => {
      const row = await em.findOne(Language, { code });
      if (!row) return { result: false, skipAudit: true };
      if (row.isDefault) {
        throw new HttpError(
          409,
          ERROR_CODES.DICTIONARY_DEFAULT_CANNOT_BE_DEACTIVATED,
          'Cannot remove the default language.',
        );
      }
      const dependents = await deps.countDependents(code);
      // Which references refuse the delete is the contributing module's call,
      // carried on the descriptor: a column its own foreign key blanks on delete
      // is reported but does not block.
      const total = dependents
        .filter((reference) => reference.blocking)
        .reduce((sum, reference) => sum + reference.count, 0);
      if (total > 0) {
        throw new HttpError(
          409,
          ERROR_CODES.DICTIONARY_ENTRY_HAS_DEPENDENTS,
          `Language ${code} cannot be deleted because ${total} consumer reference(s) exist.`,
          [{ path: 'consumers', issue: JSON.stringify(dependents) }],
        );
      }
      const before = { label: row.label };
      em.remove(row);
      await em.flush();
      return { result: true, before, after: null };
    },
  };
}

/** The default stays active, and at least one language stays active. */
async function assertMayDeactivate(
  em: EntityManager,
  existing: Language,
  isActive: boolean | undefined,
): Promise<void> {
  if (isActive === false && existing.isDefault) {
    throw new HttpError(
      409,
      ERROR_CODES.DICTIONARY_DEFAULT_CANNOT_BE_DEACTIVATED,
      'Cannot deactivate the default language. Promote a different language first.',
    );
  }
  if (isActive === false && existing.isActive) {
    const otherActive = await em.count(Language, {
      isActive: true,
      code: { $ne: existing.code },
    });
    if (otherActive === 0) {
      throw new HttpError(
        409,
        ERROR_CODES.DICTIONARY_LAST_ACTIVE_ENTRY,
        'At least one language must remain active.',
      );
    }
  }
}

/**
 * Walks the stored graph from `proposedFallback` and refuses an arrival back
 * at `startCode`. The walk is bounded so a pathological dataset cannot loop.
 */
async function assertNoFallbackCycle(
  em: EntityManager,
  startCode: string,
  proposedFallback: string,
): Promise<void> {
  const visited = new Set<string>([startCode]);
  let cursor: string | null = proposedFallback;
  let steps = 0;
  const maxSteps = 32;
  while (cursor && steps < maxSteps) {
    if (visited.has(cursor)) {
      throw new HttpError(
        409,
        ERROR_CODES.DICTIONARY_FALLBACK_CYCLE,
        `Setting fallback_code to ${proposedFallback} would create a cycle through ${cursor}.`,
      );
    }
    visited.add(cursor);
    const next: Language | null = await em.findOne(Language, { code: cursor });
    cursor = next?.fallbackCode ?? null;
    steps += 1;
  }
}
