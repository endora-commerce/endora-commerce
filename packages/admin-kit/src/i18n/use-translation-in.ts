import { useEffect, useMemo, useState } from 'react';
import { LANGUAGE_FALLBACK, translationLanguageOf } from '@endora-commerce/contracts';
import { getBundles } from './language-storage.js';
import { resolve, resolvePlural } from './resolver.js';
import { useTranslationContext } from './TranslationProvider.js';
import type { Bundle, TranslationLanguage } from './types.js';

/**
 * A module's wording in `language`, which need not be the administrator's —
 * what a document canvas draws for the tree being edited, so the canvas and the
 * PDF print the same words (issues #888, #2582).
 *
 * `language` is a BCP-47 tag or a primary subtag, read as its primary subtag
 * (`de-DE` → `de`), so any enabled translation language counts; absent or
 * unreadable, it is English. When it is the administrator's language, or
 * English, the loaded bundles already hold it. Otherwise that language's
 * bundle is fetched once per session and shared by every caller. Until it
 * arrives, when it cannot be read, and for a key it lacks, English stands in;
 * a key no bundle has answers the administrator's `t()`, whose last answer is
 * the `scope.key` placeholder.
 *
 * `answering` says whose bundle answers now, and `ready` whether it is the
 * target's. A canvas that must print what the PDF prints draws its built-in
 * wording of the target language until `ready`, so a bundle that cannot be
 * read never leaves it in English while the PDF prints another language.
 */
export interface TranslateIn {
  (key: string, params?: Record<string, string | number>): string;
  /** A counted sentence from the plural group `key.<category>`, by the rules of the language that answers. */
  plural(key: string, count: number, params?: Record<string, string | number>): string;
  /** The language whose bundle answers now: the target's, or English while it loads or when it cannot be read; `null` with no bundle at all. */
  readonly answering: TranslationLanguage | null;
  /** Whether the target language's own bundle answers. */
  readonly ready: boolean;
}

/** One read per language per session; a failed read is not remembered, so the next caller tries again. */
const bundlesByLanguage = new Map<TranslationLanguage, Promise<Bundle>>();

function bundleOf(language: TranslationLanguage): Promise<Bundle> {
  let pending = bundlesByLanguage.get(language);
  if (!pending) {
    pending = getBundles(language).then((response) => response.bundles);
    pending.catch(() => bundlesByLanguage.delete(language));
    bundlesByLanguage.set(language, pending);
  }
  return pending;
}

export function useTranslationIn(scope: string, language: string | null | undefined): TranslateIn {
  const target = translationLanguageOf(language) ?? LANGUAGE_FALLBACK;
  const { language: admin, bundle, fallbackBundle, t, tPlural } = useTranslationContext();
  const english = admin === LANGUAGE_FALLBACK ? bundle : fallbackBundle;
  const held = target === admin ? bundle : target === LANGUAGE_FALLBACK ? english : undefined;
  const [fetched, setFetched] = useState<{ language: TranslationLanguage; bundle: Bundle } | null>(null);
  useEffect(() => {
    if (held) return undefined;
    let live = true;
    bundleOf(target).then(
      (loaded) => {
        if (live) setFetched({ language: target, bundle: loaded });
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [held, target]);
  const own = held ?? (fetched?.language === target ? fetched.bundle : undefined);

  return useMemo(() => {
    // The target's bundle, or English while it is loading or could not be read.
    const reading = own
      ? { language: target, bundle: own }
      : english
        ? { language: LANGUAGE_FALLBACK, bundle: english }
        : null;
    const lookup = (key: string, params?: Record<string, string | number>): string => {
      if (reading) {
        const result = resolve({
          scope,
          key,
          language: reading.language,
          bundle: reading.bundle,
          ...(english ? { fallbackBundle: english } : {}),
          ...(params ? { params } : {}),
        });
        if (result.outcome !== 'placeholder') return result.value;
      }
      return t(scope, key, params);
    };
    const plural = (key: string, count: number, params?: Record<string, string | number>): string => {
      if (reading) {
        const result = resolvePlural({
          scope,
          key,
          count,
          language: reading.language,
          bundle: reading.bundle,
          ...(english ? { fallbackBundle: english } : {}),
          ...(params ? { params } : {}),
        });
        if (result.outcome !== 'placeholder') return result.value;
      }
      return tPlural(scope, key, count, params);
    };
    const answering = reading?.language ?? null;
    return Object.assign(lookup, { plural, answering, ready: answering === target });
  }, [own, target, english, scope, t, tPlural]);
}
