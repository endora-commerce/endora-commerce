'use client';

import { createContext, useCallback, useContext, useMemo, type ReactElement, type ReactNode } from 'react';
import { contentDefaultFor, type ContentDefault } from './content-defaults-table.js';

// Issue #1684 — the table and the pure helpers sit in `content-defaults-table.ts`,
// with no `'use client'`, so a server render can call them.

interface ContentLocaleValue {
  locale: string | null;
  contentDefault: ContentDefault | undefined;
}

const ContentLocaleContext = createContext<ContentLocaleValue>({ locale: null, contentDefault: undefined });

/**
 * Names the content locale the page builder below is editing — the language
 * the host's `ContentLanguageTabs` selected. Outside one, content defaults are
 * English. `contentDefault` is the host's lookup of the content defaults in
 * that locale, the `core` bundle read through `contentDefaultsFromBundle`
 * (issue #2557); without one, the per-language table answers.
 */
export function PageBuilderContentLocaleProvider({
  locale,
  contentDefault,
  children,
}: {
  locale: string | null | undefined;
  contentDefault?: ContentDefault | undefined;
  children: ReactNode;
}): ReactElement {
  const value = useMemo(() => ({ locale: locale ?? null, contentDefault }), [locale, contentDefault]);
  return <ContentLocaleContext.Provider value={value}>{children}</ContentLocaleContext.Provider>;
}

/**
 * The content locale the nearest `PageBuilderContentLocaleProvider` names, or
 * `null` outside one. For a module that seeds content from its own table:
 * `contentDefaultsIn(table, useContentLocale())`.
 */
export function useContentLocale(): string | null {
  return useContext(ContentLocaleContext).locale;
}

/**
 * The content defaults in the edited content locale: the host's lookup when it
 * gave one, otherwise the table (see `PAGE_BUILDER_CONTENT_DEFAULTS`).
 */
export function useContentDefault(): ContentDefault {
  const { locale, contentDefault } = useContext(ContentLocaleContext);
  const fromTable = useCallback<ContentDefault>((key) => contentDefaultFor(locale, key), [locale]);
  return contentDefault ?? fromTable;
}

