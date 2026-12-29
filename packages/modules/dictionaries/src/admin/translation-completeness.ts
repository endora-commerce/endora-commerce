import type { DictionaryEntryType, DictionaryLanguage } from '@endora-commerce/contracts';
import { dictionaryClient } from './api/client.js';

/** Whether each entry has a translation in every active language: one request for the whole list (issue #3838). */
export async function loadTranslationCompleteness(
  entryType: DictionaryEntryType,
  entryCodes: readonly string[],
  languages: readonly DictionaryLanguage[],
): Promise<Record<string, boolean>> {
  const active = languages.filter((language) => language.isActive).map((language) => language.code);
  const { data } = await dictionaryClient.listTranslatedLanguages(entryType);
  return Object.fromEntries(
    entryCodes.map((code) => [code, active.every((languageCode) => data[code]?.includes(languageCode) ?? false)]),
  );
}
