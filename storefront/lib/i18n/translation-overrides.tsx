'use client';

import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { tForLocale, type TranslationOverrides, type Translator } from './messages';

/**
 * The client half of the operator's storefront wording (spec 206, FR-054).
 *
 * The root layout renders `TranslationOverridesProvider` with what `loadTranslationOverrides()`
 * answered for the page's language and channel — the overridden entries only, so the page's
 * payload grows by the delta and never by a second copy of the catalogue. Client components
 * translate through `useTranslator(locale)`, which lays that delta over the catalogue exactly as
 * `tForLocale` does in a server component, so the server-rendered HTML and the hydrated
 * component agree.
 *
 * A context rather than a module-level store: during server rendering one process renders many
 * requests — many channels — at once, and only the React tree knows which request it belongs to.
 *
 * Without the provider (a test, a component rendered outside the layout) the shipped text shows.
 */

const TranslationOverridesContext = createContext<TranslationOverrides | null>(null);

export function TranslationOverridesProvider({
  value,
  children,
}: {
  value: TranslationOverrides;
  children: ReactNode;
}): ReactNode {
  return <TranslationOverridesContext.Provider value={value}>{children}</TranslationOverridesContext.Provider>;
}

/** `tForLocale(locale)` with the provider's overrides applied — the translator of client components. */
export function useTranslator(locale: string): Translator {
  const overrides = useContext(TranslationOverridesContext);
  return useMemo(() => tForLocale(locale, overrides ?? { locale, entries: {}, fallback: {} }), [locale, overrides]);
}
