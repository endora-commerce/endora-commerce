import { useLayoutEffect } from 'react';

/**
 * Says on the page itself — `<html lang>` — which language its text is in
 * (issue #3458; WCAG 2.2 SC 3.1.1). Screen readers choose their pronunciation
 * by it, browsers their hyphenation and spell-checking.
 *
 * `null` leaves the attribute alone: another part of the tree answers for it.
 * A layout effect, so the page never paints in one language and says another.
 */
export function useDocumentLanguage(language: string | null): void {
  useLayoutEffect(() => {
    if (language !== null) document.documentElement.lang = language;
  }, [language]);
}
