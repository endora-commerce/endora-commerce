/**
 * Issue #1328 — a language tag by name, in the admin's language: `en-US` reads
 * "English (US)" to an English-speaking operator and "Angielski (USA)" to a
 * Polish-speaking one. `null` when no name is known for the tag's language, so
 * the row shows the tag alone rather than the tag echoed back as a "name".
 */
export function languageName(tag: string, adminLanguage: string): string | null {
  try {
    const names = new Intl.DisplayNames([adminLanguage], {
      type: 'language',
      languageDisplay: 'standard',
      style: 'short',
    });
    const base = tag.split('-')[0] ?? tag;
    if ((names.of(base) ?? base).toLowerCase() === base.toLowerCase()) return null;
    const name = names.of(tag);
    if (!name) return null;
    return name.charAt(0).toLocaleUpperCase(adminLanguage) + name.slice(1);
  } catch {
    return null;
  }
}
