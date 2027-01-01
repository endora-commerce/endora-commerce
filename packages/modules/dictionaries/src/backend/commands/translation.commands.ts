import { ERROR_CODES, type DictionaryEntryType } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { Country } from '../entities/country.entity.js';
import { DictionaryTranslation } from '../entities/dictionary-translation.entity.js';

/**
 * The dictionary translation Commands (issue #2474, Constitution XIII). The
 * dictionary admin screen sets or removes a per-language label of a country,
 * currency or language through `PUT` / `DELETE
 * /api/v1/admin/dictionary/translations/:entryType/:entryCode/:languageCode`;
 * each runs one of these, and the Command Bus records the write's one audit
 * entry, with the actor it derives from the request, in the write's own
 * transaction. Nothing else writes a translation through them: the boot seed
 * inserts its rows directly and records no entry, as before.
 *
 * The action names, the object (`dictionary_translation`, keyed
 * `<entryType>:<entryCode>:<languageCode>`) and the recorded state are the
 * ones the service wrote by hand before. A `DictionaryTranslation` is
 * `@GlobalEntity` and is about no tenant-scoped record, so its entry may carry
 * the label (`specs/conventions/audit-state.md` §5).
 */
export const DICTIONARY_TRANSLATION_OBJECT_TYPE = 'dictionary_translation';
export const DICTIONARY_TRANSLATION_UPSERT_ACTION = 'dictionary_translation.upsert';
export const DICTIONARY_TRANSLATION_DELETE_ACTION = 'dictionary_translation.delete';

export interface UpsertTranslationInput {
  entryType: DictionaryEntryType;
  entryCode: string;
  languageCode: string;
  label: string;
}

export interface TranslationUpsertCommandDeps {
  /**
   * Whether a currency or language parent exists — read through its owner's
   * published port. A country parent is this module's row and is read on the
   * Command's transaction.
   */
  foreignParentExists(entryType: Exclude<DictionaryEntryType, 'country'>, entryCode: string): Promise<boolean>;
  /** The translation's language, read through `languages`' published port. */
  findLanguage(code: string): Promise<{ readonly isActive: boolean } | null>;
}

/** `dictionary_translation.upsert` — sets the label of a dictionary entry in one language. */
export function makeUpsertTranslationCommand(
  deps: TranslationUpsertCommandDeps,
  input: UpsertTranslationInput,
): Command<DictionaryTranslation> {
  return {
    action: DICTIONARY_TRANSLATION_UPSERT_ACTION,
    objectType: DICTIONARY_TRANSLATION_OBJECT_TYPE,
    objectId: `${input.entryType}:${input.entryCode}:${input.languageCode}`,
    run: async ({ em }) => {
      const parentExists =
        input.entryType === 'country'
          ? (await em.findOne(Country, { code: input.entryCode })) !== null
          : await deps.foreignParentExists(input.entryType, input.entryCode);
      if (!parentExists) throw translationNotFound(input.entryType, input.entryCode);
      const language = await deps.findLanguage(input.languageCode);
      if (!language) throw translationNotFound('language', input.languageCode);
      if (!language.isActive) {
        throw new HttpError(
          409,
          ERROR_CODES.DICTIONARY_ENTRY_INACTIVE,
          `Language ${input.languageCode} is inactive.`,
        );
      }

      let row = await em.findOne(DictionaryTranslation, {
        entryType: input.entryType,
        entryCode: input.entryCode,
        languageCode: input.languageCode,
      });
      if (!row) {
        row = em.create(DictionaryTranslation, {
          entryType: input.entryType,
          entryCode: input.entryCode,
          languageCode: input.languageCode,
          label: input.label,
        });
        em.persist(row);
      } else {
        row.label = input.label;
      }
      await em.flush();
      return { result: row, before: null, after: { label: input.label } };
    },
  };
}

/** `dictionary_translation.delete` — removes the label of a dictionary entry in one language. */
export function makeRemoveTranslationCommand(
  entryType: DictionaryEntryType,
  entryCode: string,
  languageCode: string,
): Command<void> {
  return {
    action: DICTIONARY_TRANSLATION_DELETE_ACTION,
    objectType: DICTIONARY_TRANSLATION_OBJECT_TYPE,
    objectId: `${entryType}:${entryCode}:${languageCode}`,
    run: async ({ em }) => {
      const row = await em.findOne(DictionaryTranslation, { entryType, entryCode, languageCode });
      if (!row) throw translationNotFound(entryType, entryCode);
      const before = { label: row.label };
      em.remove(row);
      await em.flush();
      return { result: undefined, before, after: null };
    },
  };
}

export function translationNotFound(entryType: DictionaryEntryType, entryCode: string): HttpError {
  return new HttpError(
    404,
    ERROR_CODES.DICTIONARY_ENTRY_NOT_FOUND,
    `Dictionary ${entryType} ${entryCode} not found.`,
  );
}
