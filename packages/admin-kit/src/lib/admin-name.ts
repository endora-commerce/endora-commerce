import { useCallback } from 'react';
import { pickOperatorText } from '@endora-commerce/contracts';
import { useTranslationContext } from '../i18n/TranslationProvider.js';

/**
 * Issue #2597 — a record's per-language name (a category's, a product's, a
 * sales channel's) as an admin screen identifies the record by it, in the
 * admin's language, which is any enabled language and never reduced to
 * `en` / `pl` first.
 *
 * The order is `pickOperatorText`'s (exact tag, same primary language, the
 * record's own default, English) with one rung more before `fallback`: any
 * non-empty name (architect ruling Q1 (b) of 2026-12-17). A picker shows a
 * Polish-only category to a German admin under its Polish name rather than
 * under its slug. Buyer-facing and printed text keeps the strict
 * `pickOperatorText` order and does not use this.
 *
 * Kit-internal: the published surface is {@link useAdminName}.
 */
export function adminNameIn(
  texts: Readonly<Record<string, string>> | string | null | undefined,
  language: string,
  fallback: string,
  recordDefault?: string | null,
): string {
  // A legacy row stores one string rather than a map.
  if (typeof texts === 'string') return texts.trim() ? texts : fallback;
  return pickOperatorText(texts, language, recordDefault) || anyName(texts) || fallback;
}

function anyName(texts: Readonly<Record<string, string>> | null | undefined): string {
  if (!texts) return '';
  return Object.values(texts).find((value) => typeof value === 'string' && value.trim() !== '') ?? '';
}

/** A per-language name in the admin's language: exact tag, same primary language,
 *  then the record's default, then en-US/en, then any non-empty value, then `fallback`. */
export function useAdminName(): (
  texts: Readonly<Record<string, string>> | string | null | undefined,
  fallback: string,
  recordDefault?: string | null,
) => string {
  const { language } = useTranslationContext();
  return useCallback(
    (texts, fallback, recordDefault) => adminNameIn(texts, language, fallback, recordDefault),
    [language],
  );
}

/** The first `codes` entry whose primary subtag is `adminLanguage`'s, else `codes[0]`, else null. */
export function preferredContentLanguage(codes: readonly string[], adminLanguage: string): string | null {
  const primary = primaryOf(adminLanguage);
  return codes.find((code) => primaryOf(code) === primary) ?? codes[0] ?? null;
}

function primaryOf(tag: string): string {
  return tag.split(/[-_]/, 1)[0]!.toLowerCase();
}
