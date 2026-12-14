// Tiny context shared between App and ProfilePage so the user's
// language selector in Profile flips the whole admin tree without
// going through React-Query / global state. Feature 019.

import { createContext, useContext } from 'react';
import type { TranslationLanguage } from './types.js';

export interface AppLanguageContextValue {
  /** Any enabled translation language (spec 206), not only `en` / `pl`. */
  language: TranslationLanguage;
  setLanguage(next: TranslationLanguage): void;
}

export const AppLanguageContext = createContext<AppLanguageContextValue | null>(
  null,
);

export function useAppLanguage(): AppLanguageContextValue {
  const ctx = useContext(AppLanguageContext);
  if (!ctx) {
    throw new Error(
      'useAppLanguage must be used inside <AppLanguageContext.Provider>; check App.tsx wiring.',
    );
  }
  return ctx;
}
