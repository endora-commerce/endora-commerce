import { useEffect, useState } from 'react';
import type { TranslationLanguageEntry } from '@endora-commerce/contracts';
import { apiClient } from '../../lib/index.js';
import { useTranslationContext } from '../../i18n/TranslationProvider.js';
import type { ContentLanguageOffer } from './channel-languages.js';

/** The language every translation falls back to, always enabled (spec 206). */
const FALLBACK_LANGUAGE = 'en';

/**
 * The languages an operator names something in when the reader is anyone who
 * reads the platform in a language — a status, a reason, a priority — rather
 * than a storefront visitor of one channel: every enabled translation language
 * of the instance, from the Languages screen (owner ruling of 2026-12-15 on
 * #2583; issue #2713 for returns).
 *
 * Unlike {@link useContentLanguageOffer}, nothing is flagged: a stored language
 * that is no longer enabled stays editable after the enabled ones, because it
 * is still a language the instance once read and its text is kept on save.
 * While the list loads or cannot be read, English (the fallback language,
 * always enabled), the admin's own language and the stored ones are offered,
 * and `degraded` says why.
 */
export function useTranslationLanguageOffer(stored: readonly string[]): ContentLanguageOffer {
  const [state, setState] = useState<{ languages: string[]; status: 'loading' | 'ready' | 'failed' }>({
    languages: [],
    status: 'loading',
  });
  const { language } = useTranslationContext();

  useEffect(() => {
    let live = true;
    // The admin language picker's list (`GET /api/v1/admin/i18n/languages`, spec 206 FR-013).
    apiClient
      .get<{ data: TranslationLanguageEntry[] }>('/api/v1/admin/i18n/languages')
      .then((res) => {
        const codes = (Array.isArray(res?.data) ? res.data : [])
          .map((entry) => entry?.code)
          .filter((code): code is string => typeof code === 'string' && code !== '');
        if (live) setState(codes.length > 0 ? { languages: codes, status: 'ready' } : { languages: [], status: 'failed' });
      })
      .catch(() => {
        if (live) setState({ languages: [], status: 'failed' });
      });
    return () => {
      live = false;
    };
  }, []);

  return translationLanguageOffer(state, stored, language);
}

/** {@link useTranslationLanguageOffer}'s rule, pure: the enabled languages, then the stored ones they miss. */
export function translationLanguageOffer(
  enabled: { languages: readonly string[]; status: 'loading' | 'ready' | 'failed' },
  stored: readonly string[],
  adminLanguage: string,
): ContentLanguageOffer {
  const unique = (codes: readonly string[]): string[] => Array.from(new Set(codes.filter(Boolean)));
  if (enabled.status !== 'ready' || enabled.languages.length === 0) {
    return {
      editable: unique([FALLBACK_LANGUAGE, adminLanguage, ...stored]),
      outside: [],
      degraded: enabled.status === 'loading' ? 'loading' : 'failed',
    };
  }
  const known = new Set(enabled.languages.map((code) => code.toLowerCase()));
  return {
    editable: unique([...enabled.languages, ...stored.filter((code) => !known.has(code.toLowerCase()))]),
    outside: [],
    degraded: null,
  };
}
