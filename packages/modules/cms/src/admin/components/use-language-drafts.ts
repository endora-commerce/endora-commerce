import { useCallback, useEffect, useState } from 'react';
import type { Data } from '@puckeditor/core';
import { hasUnsavedCanvas } from '@endora-commerce/page-builder-admin';

/** Where a canvas drawn before any language is chosen keeps its draft. */
const NO_LANGUAGE = '';

type Drafts = Readonly<Record<string, Data>>;

/**
 * Issue #3829 — the unsaved canvases of a page, block or template, each under the language it was
 * made in. A draft never moves to another language: not when the operator changes the tab, and not
 * when they untick its language — it then waits, and is there again should they tick it back. Only
 * a canvas drawn before any language was chosen goes to the first one chosen.
 */
export function useLanguageDrafts(languages: readonly string[], saved: (language: string | null) => Data | null) {
  const [activeLanguage, setActiveLanguage] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Drafts>({});

  useEffect(() => {
    if (activeLanguage && languages.includes(activeLanguage)) return;
    const next = languages[0] ?? null;
    if (next === activeLanguage) return;
    setActiveLanguage(next);
    if (activeLanguage === null && next !== null) {
      setDrafts(({ [NO_LANGUAGE]: unplaced, ...rest }) => (unplaced ? { [next]: unplaced, ...rest } : rest));
    }
  }, [activeLanguage, languages]);

  const dataIn = (language: string | null): Data | null => drafts[language ?? NO_LANGUAGE] ?? saved(language);

  return {
    activeLanguage,
    setActiveLanguage,
    /** What the canvas shows: the language's draft, else what is saved for it. */
    dataIn,
    onChange: (data: Data): void => setDrafts((prev) => ({ ...prev, [activeLanguage ?? NO_LANGUAGE]: data })),
    dirty: hasUnsavedCanvas({
      draft: drafts[NO_LANGUAGE] ?? null,
      activeLanguage: null,
      overrides: Object.fromEntries(languages.flatMap((tag) => (drafts[tag] ? [[tag, drafts[tag]]] : []))),
      saved,
    }),
    /** The bodies a save stores: the canvas on screen first, then every other language's draft. */
    toSave: (): Array<{ language: string; data: Data }> => {
      const shown = activeLanguage && languages.includes(activeLanguage) ? activeLanguage : null;
      const order = [...(shown ? [shown] : []), ...languages.filter((tag) => tag !== shown)];
      return order.flatMap((language) => {
        const data = language === shown ? dataIn(language) : drafts[language];
        return data ? [{ language, data }] : [];
      });
    },
    /** After a save: drops what was stored. What was drawn while it ran, and the draft of an unticked language, stay. */
    dropSaved: (stored: ReadonlyArray<{ language: string; data: Data }>): void =>
      setDrafts((prev) =>
        Object.fromEntries(
          Object.entries(prev).filter(([language, data]) => !stored.some((s) => s.language === language && s.data === data)),
        ),
      ),
    clear: useCallback((): void => setDrafts({}), []),
  };
}
