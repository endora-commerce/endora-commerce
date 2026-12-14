// Pure i18n resolver — feature 019 / research §R7, spec 206 (WP-5).
//
// Three-step fallback chain: requested-language entry → English entry →
// `${scope}.${key}` placeholder. The `outcome` field lets callers
// observe whether a fallback fired so the diagnostic surface
// (TranslationProvider's dev-mode console.warn) can log it.
//
// Text is rendered with the shared message format
// (`specs/206-module-translation-overrides/contracts/message-format.md`):
// a plain answer drops formatting tags and keeps their text. A plural group
// falls back between languages as a whole and its form is selected with the
// rules of the language that answers (FR-015).

import {
  PLURAL_CATEGORIES,
  formatPlain,
  isSourcePluralGroup,
  resolvePluralGroup,
  type PluralCategory,
  type PluralForms,
} from '@endora-commerce/contracts';
import type { Bundle, ResolveOutcome, TranslationLanguage } from './types.js';

const FALLBACK_LANGUAGE: TranslationLanguage = 'en';

export interface ResolveArgs {
  scope: string;
  key: string;
  language: TranslationLanguage;
  bundle: Bundle;
  /** Optional EN bundle pre-fetched separately. When undefined, no
   *  cross-language fallback is attempted (useful when the SPA already
   *  fetched only the user's preferred bundle and is in a degraded
   *  rendering state — see research §R7). */
  fallbackBundle?: Bundle;
  params?: Record<string, string | number>;
}

export interface ResolveResult {
  value: string;
  outcome: ResolveOutcome;
}

export interface ResolveTemplateResult {
  /** The unrendered text, or `undefined` when no language has the key. */
  template: string | undefined;
  outcome: ResolveOutcome;
}

/** The text of a key before rendering, with the step of the chain that answered. */
export function resolveTemplate(args: Omit<ResolveArgs, 'params'>): ResolveTemplateResult {
  const { scope, key, language, bundle, fallbackBundle } = args;
  const requested = bundle[scope]?.[key];
  if (requested != null) return { template: requested, outcome: 'requested' };
  if (language !== FALLBACK_LANGUAGE) {
    const englishValue = fallbackBundle?.[scope]?.[key];
    if (englishValue != null) return { template: englishValue, outcome: 'en' };
  }
  return { template: undefined, outcome: 'placeholder' };
}

const PLACEHOLDER = /\{(\w+)\}/g;

/**
 * Plain text of a template: {@link formatPlain}, with a fast path for the
 * common text that holds no `<` and so no tag — one regex pass, the same
 * result (placeholders filled once, values never re-scanned, a missing one
 * left visible). `t()` runs during render, so the parse stays off that path.
 */
export function renderPlainText(template: string, params?: Record<string, string | number>): string {
  if (template.includes('<')) return formatPlain(template, params);
  if (params === undefined) return template;
  return template.replace(PLACEHOLDER, (token, name: string) => (params[name] != null ? String(params[name]) : token));
}

export function resolve(args: ResolveArgs): ResolveResult {
  const { template, outcome } = resolveTemplate(args);
  if (template === undefined) return { value: `${args.scope}.${args.key}`, outcome };
  return { value: renderPlainText(template, args.params), outcome };
}

export interface ResolvePluralArgs extends ResolveArgs {
  count: number;
}

/**
 * A counted sentence: the plural group `key.<category>` of the first language
 * that has it (`key.other` present) — the reader's, then English — with the
 * form selected by **that** language's rules. Whether `key` is a plural group
 * at all is the English source's to say (`isSourcePluralGroup`: `key.other`
 * and at least one other category): a lone `key.other`, such as the label of
 * an enum value `other`, is a message and answers the `scope.key` placeholder.
 * Without an English bundle (a degraded load) the reader's bundle decides. Forms are never mixed across
 * languages. `count` is offered as a placeholder; a caller-supplied `count`
 * (a number formatted for the reader) wins.
 */
export function resolvePlural(args: ResolvePluralArgs): ResolveResult {
  const { scope, key, language, bundle, fallbackBundle, count, params } = args;
  const english = language === FALLBACK_LANGUAGE ? bundle : (fallbackBundle ?? bundle);
  if (!isSourcePluralGroup(english[scope] ?? {}, key)) return { value: `${scope}.${key}`, outcome: 'placeholder' };
  const chain = language === FALLBACK_LANGUAGE ? [language] : [language, FALLBACK_LANGUAGE];
  const lookup = (candidate: string): PluralForms | undefined => {
    const source = candidate === language ? bundle : fallbackBundle;
    const entries = source?.[scope];
    if (entries === undefined) return undefined;
    const forms: Partial<Record<PluralCategory, string>> = {};
    for (const category of PLURAL_CATEGORIES) {
      const text = entries[`${key}.${category}`];
      if (text != null) forms[category] = text;
    }
    return forms;
  };
  const resolved = resolvePluralGroup(chain, lookup, count);
  if (resolved === undefined) return { value: `${scope}.${key}`, outcome: 'placeholder' };
  return {
    value: renderPlainText(resolved.text, { count: String(count), ...params }),
    outcome: resolved.language === language ? 'requested' : 'en',
  };
}
