// React Context provider for the Admin UI i18n runtime — feature 019.
//
// Holds the current language and the merged bundle for that language.
// Re-renders the entire tree without sign-out when the language flips
// (FR-005, SC-002). Boot-time fetch is on-demand: the provider issues
// a single `getBundles(language)` call when its `language` prop changes
// and caches the response in state.
//
// Missing translations log a `console.warn` in development only
// (research §R8); production stays silent. Each distinct subject is reported
// once per module registry — see `reportedSubjects` below for why a per-render
// repeat is a CI defect and not a nuisance.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { hasMessageTags } from '@endora-commerce/contracts';
import type {
  Bundle,
  GetBundlesResponse,
  ResolveOutcome,
  TranslationLanguage,
} from './types.js';
import { getBundles } from './language-storage.js';
import { renderPlainText, resolvePlural, resolveTemplate } from './resolver.js';
import { renderRichText, type RichTranslationOptions } from './rich.js';

export interface TranslationProviderProps {
  /**
   * Current language — any enabled translation language (`en`, `pl`, `de`…,
   * spec 206); flips when the user changes their preference.
   */
  language: TranslationLanguage;
  /**
   * Optional pre-supplied bundle. When provided the provider skips its
   * boot fetch and uses this value (used by interaction tests and by
   * the pre-auth login screen which has no auth to call the endpoint).
   */
  initialBundle?: Bundle;
  /** Optional pre-supplied EN bundle for cross-language fallback (FR-013). */
  initialFallbackBundle?: Bundle;
  children: ReactNode;
}

interface TranslationContextValue {
  language: TranslationLanguage;
  bundle: Bundle;
  fallbackBundle: Bundle | undefined;
  /**
   * Whether the provider has settled its first bundle (issues #1431, #1485).
   *
   * `false` from mount until the first fetch for the current language either
   * lands or fails; `true` from the start when an `initialBundle` was supplied.
   * Until then every `t()` answers with the raw `scope.key` placeholder, so a
   * consumer that renders copy — the shell above all — holds its tree behind a
   * loading frame while this is `false`.
   *
   * It never returns to `false`: a later language flip keeps the previous
   * bundle on screen until the new one arrives, which is the "keep the previous
   * screen" half of the same rule. A failed fetch settles it too, so a broken
   * bundle endpoint degrades to raw keys rather than to a frame that never ends.
   */
  ready: boolean;
  /**
   * The language of the bundle on screen (issue #3458). It trails `language`
   * while a flip's bundle is in flight, and stays behind when that fetch fails,
   * because the previous texts stay too; `null` until a first bundle landed.
   */
  shownLanguage: TranslationLanguage | null;
  /**
   * Translate a key under a module-scoped namespace (defaults to `core`), as
   * plain text. A key whose text has formatting tags answers its words with the
   * tags dropped (and warns once in development) — render it with `tRich`.
   */
  t(scope: string, key: string, params?: Record<string, string | number>): string;
  /**
   * A counted sentence from the plural group `key.<category>` (spec 206,
   * FR-015): the group of the first language that has it — the reader's, then
   * English — with the form selected by that language's rules. `count` is
   * offered as a placeholder; pass your own `count` value to format it.
   */
  tPlural(scope: string, key: string, count: number, params?: Record<string, string | number>): string;
  /**
   * A formatted message as React elements (spec 206, FR-039): `<b>` →
   * `<strong>`, `<i>` → `<em>`, `<link:name>` → `links[name](children)`.
   * Never HTML: values and text are React text nodes.
   */
  tRich(scope: string, key: string, options?: RichTranslationOptions): ReactNode;
}

const TranslationContext = createContext<TranslationContextValue | null>(null);

/**
 * Subjects the two development diagnostics below have already reported.
 *
 * Both of them state a fact about a *subject* — this language's bundle cannot be
 * fetched; this key is not in it — and both sit on a path that runs again for
 * reasons that have nothing to do with whether the fact changed. `t()` is called
 * during render, so a missing key is re-discovered on every render of every
 * component that reads it; the boot effect runs once per provider mount, so a
 * failing endpoint is re-discovered once per mount. Neither repetition is wrong
 * and neither is news.
 *
 * It was measured as a CI defect rather than a nuisance. Master pipeline 14265's
 * `test:frontend` (job 55801) failed and the reason was unobtainable: the trace
 * ends in `Job's log exceeded limit of 4194304 bytes`, vitest prints its failure
 * summary last, and the summary was past the cut. One green run of that job's
 * command is **5 509 606 bytes**, of which 3 537 037 (64.2%) are 38 201
 * missing-key lines carrying 920 distinct keys, and a further 1 406 522 (25.5%)
 * are 673 copies of one fetch failure, each with a ten-frame stack.
 * `admin/test/kit/kit-i18n-diagnostic-volume.test.tsx` holds the census and the
 * two mechanisms.
 *
 * The first occurrence keeps its full form, stack included — that is the
 * diagnostic, and one copy of it costs nothing. What is dropped is an exact
 * repeat, and deliberately without a running count: "`core.appShell.nav.home` is
 * missing" is the entire signal, and "it is missing 1 065 times" is a fact about
 * how often the tree re-rendered.
 *
 * Module scope, so the memory is one module registry: one page load in a browser,
 * one test file under vitest. That is the right granularity in both — the log
 * still attributes the key to the file that surfaced it — and it needs no reset
 * hook, which a React provider has nowhere to put. The set is bounded by the
 * number of distinct keys the application names.
 */
const reportedSubjects = new Set<string>();

/** Report `args` unless this `subject` has already been reported in this registry. */
function warnOncePerSubject(subject: string, ...args: readonly unknown[]): void {
  if (reportedSubjects.has(subject)) return;
  reportedSubjects.add(subject);
  console.warn(...args);
}

export function TranslationProvider(props: TranslationProviderProps): ReactNode {
  const { language, initialBundle, initialFallbackBundle, children } = props;
  const [bundle, setBundle] = useState<Bundle>(initialBundle ?? {});
  const [fallbackBundle, setFallbackBundle] = useState<Bundle | undefined>(
    initialFallbackBundle,
  );
  const lastFetchedRef = useRef<TranslationLanguage | null>(
    initialBundle ? language : null,
  );
  const [ready, setReady] = useState<boolean>(initialBundle !== undefined);
  const [shownLanguage, setShownLanguage] = useState<TranslationLanguage | null>(
    initialBundle ? language : null,
  );

  // Fetch the requested-language bundle whenever the language prop flips
  // (or on first mount when no initialBundle was supplied).
  useEffect(() => {
    if (lastFetchedRef.current === language) return;
    let cancelled = false;
    void (async () => {
      try {
        const res: GetBundlesResponse = await getBundles(language);
        if (cancelled) return;
        setBundle(res.bundles);
        setShownLanguage(language);
        setReady(true);
        lastFetchedRef.current = language;
        // Pre-fetch EN once for cross-language fallback (FR-013) — only
        // when the user has chosen a non-English language and we don't
        // already have it.
        if (language !== 'en' && !fallbackBundle) {
          const fb = await getBundles('en');
          if (!cancelled) setFallbackBundle(fb.bundles);
        }
      } catch (err) {
        // Logging only; the provider keeps the prior bundle so the UI
        // stays usable. The toast is the consumer's responsibility.
        // A fetch that failed after this language's bundle had landed (the EN
        // fallback) leaves `ready` as it was; one that never landed settles it,
        // so the consumer's loading frame cannot outlive the failure.
        if (!cancelled) setReady(true);
        if (import.meta.env.DEV) {
          // The subject is the language whose bundle could not be fetched, so a
          // second language failing is still reported; the same one failing on
          // the next mount is not.
          warnOncePerSubject(
            `bundle-fetch:${language}`,
            '[i18n] bundle fetch failed',
            err,
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [language, fallbackBundle]);

  // The development diagnostic for a key that did not resolve in the reader's
  // language. The subject is the key in this language, and the outcome is part
  // of it: a key that stops resolving from `en` and starts resolving to a
  // placeholder is a different fact, and says so.
  //
  // An English fallback is reported once per language, naming the first key: a
  // language no module ships (spec 206) falls back on nearly every key, and one
  // line per key would be thousands saying the same thing. A placeholder — a key
  // no language has — stays one line per key, because each is its own defect.
  const reportFallback = useCallback(
    (scope: string, key: string, outcome: ResolveOutcome): void => {
      if (!import.meta.env.DEV || outcome === 'requested') return;
      if (outcome === 'en') {
        warnOncePerSubject(
          `fallback-en:${language}`,
          `[i18n] ${language}: keys without a ${language} text fall back to English (first: ${scope}.${key})`,
        );
        return;
      }
      warnOncePerSubject(
        `missing:${language}:${scope}.${key}:placeholder`,
        `[i18n] missing ${language}: ${scope}.${key} → fell back to placeholder`,
      );
    },
    [language],
  );

  const t = useCallback(
    (scope: string, key: string, params?: Record<string, string | number>): string => {
      const { template, outcome } = resolveTemplate({
        scope,
        key,
        language,
        bundle,
        ...(fallbackBundle !== undefined ? { fallbackBundle } : {}),
      });
      reportFallback(scope, key, outcome);
      if (template === undefined) return `${scope}.${key}`;
      // `includes` keeps the second parse out of the common, untagged path.
      if (import.meta.env.DEV && template.includes('<') && hasMessageTags(template)) {
        warnOncePerSubject(
          `tagged:${scope}.${key}`,
          `[i18n] ${scope}.${key} has formatting tags; plain t() dropped them — render it with tRich()`,
        );
      }
      return renderPlainText(template, params);
    },
    [language, bundle, fallbackBundle, reportFallback],
  );

  const tPlural = useCallback(
    (scope: string, key: string, count: number, params?: Record<string, string | number>): string => {
      const result = resolvePlural({
        scope,
        key,
        language,
        bundle,
        count,
        ...(fallbackBundle !== undefined ? { fallbackBundle } : {}),
        ...(params ? { params } : {}),
      });
      reportFallback(scope, key, result.outcome);
      return result.value;
    },
    [language, bundle, fallbackBundle, reportFallback],
  );

  const tRich = useCallback(
    (scope: string, key: string, options?: RichTranslationOptions): ReactNode => {
      const { template, outcome } = resolveTemplate({
        scope,
        key,
        language,
        bundle,
        ...(fallbackBundle !== undefined ? { fallbackBundle } : {}),
      });
      reportFallback(scope, key, outcome);
      return template === undefined ? `${scope}.${key}` : renderRichText(template, options);
    },
    [language, bundle, fallbackBundle, reportFallback],
  );

  const value = useMemo<TranslationContextValue>(
    () => ({ language, bundle, fallbackBundle, ready, shownLanguage, t, tPlural, tRich }),
    [language, bundle, fallbackBundle, ready, shownLanguage, t, tPlural, tRich],
  );

  return (
    <TranslationContext.Provider value={value}>
      {children}
    </TranslationContext.Provider>
  );
}

/** Internal accessor — `useTranslation` is the public-facing wrapper. */
export function useTranslationContext(): TranslationContextValue {
  const ctx = useContext(TranslationContext);
  if (!ctx) {
    throw new Error(
      '[i18n] useTranslation called outside <TranslationProvider>; wrap your app tree first.',
    );
  }
  return ctx;
}
