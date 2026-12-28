import type { AdminUserRecord, TranslationLanguage } from '@endora-commerce/contracts';

type Named = Pick<AdminUserRecord, 'firstName' | 'lastName'>;

/** A person's name as they gave it; empty when they gave none. */
export function givenName(person: Named): string {
  return `${person.firstName} ${person.lastName}`.trim();
}

/**
 * How a reader is shown the people of a Task (issue #3464): by name, and
 * somebody without one by the same neutral label everywhere, in the reader's
 * language. The label is read only when one of `people` needs it.
 */
export async function personNamer(
  people: Iterable<Named>,
  language: TranslationLanguage,
  translate: (key: string, language: TranslationLanguage) => Promise<string>,
): Promise<(person: Named) => string> {
  const unnamed = [...people].some((person) => givenName(person) === '') ? await translate('person.unnamed', language) : '';
  return (person) => givenName(person) || unnamed;
}
