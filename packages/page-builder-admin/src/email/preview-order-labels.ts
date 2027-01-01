import { useEffect, useState } from 'react';
import { translationLanguageOf } from '@endora-commerce/contracts';
import { getBundles } from '@endora-commerce/admin-kit/i18n';
import {
  ORDER_LABEL_KEYS,
  type OrderSummaryColumnLabels,
  type OrderTotalsLabels,
} from '@endora-commerce/email-components';

/**
 * Issue #2457 — the order labels the e-mail preview draws, in the language being
 * edited: the `core` bundle of that language, which carries the instance's
 * wording (a per-channel wording is the sent message's, not the preview's). A
 * field the bundle does not carry is absent, so `email-components`' built-in
 * English or Polish answers it.
 */
export interface PreviewOrderLabels {
  summaryColumns: Partial<OrderSummaryColumnLabels>;
  totals: Partial<OrderTotalsLabels>;
}

function pick<F extends string>(
  keys: Readonly<Record<F, string>>,
  core: Readonly<Record<string, string>> | null | undefined,
): Partial<Record<F, string>> {
  const out: Partial<Record<F, string>> = {};
  if (!core) return out;
  for (const field of Object.keys(keys) as F[]) {
    const value = core[keys[field]];
    if (value) out[field] = value;
  }
  return out;
}

/** The labels `core` carries; `null` (still loading, or no bundle) carries none. */
export function previewOrderLabelsFrom(
  core: Readonly<Record<string, string>> | null | undefined,
): PreviewOrderLabels {
  return {
    summaryColumns: pick(ORDER_LABEL_KEYS.summaryColumns, core),
    totals: pick(ORDER_LABEL_KEYS.totals, core),
  };
}

const NO_MESSAGES: Readonly<Record<string, string>> = {};

/**
 * The `core` bundle of `previewLanguage`'s translation language: `null` while it
 * loads, empty when it cannot be fetched or the tag names no language.
 */
export function usePreviewCoreMessages(
  previewLanguage: string | null | undefined,
): Readonly<Record<string, string>> | null {
  const language = translationLanguageOf(previewLanguage || 'en-US');
  const [loaded, setLoaded] = useState<{
    language: string | null;
    messages: Readonly<Record<string, string>>;
  } | null>(null);

  useEffect(() => {
    if (!language) return undefined;
    let live = true;
    void getBundles(language)
      .then((res) => {
        if (live) setLoaded({ language, messages: res.bundles['core'] ?? NO_MESSAGES });
      })
      .catch(() => {
        if (live) setLoaded({ language, messages: NO_MESSAGES });
      });
    return () => {
      live = false;
    };
  }, [language]);

  if (!language) return NO_MESSAGES;
  // A bundle fetched for the previous language is not this one's.
  return loaded && loaded.language === language ? loaded.messages : null;
}
