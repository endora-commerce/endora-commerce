/**
 * The pure half of Settings → Translations (spec 206 WP-4): the list request,
 * the fields a key gets in a language, the counts its preview uses, the tokens
 * the chips insert, and the validation the editor shows before a save.
 *
 * Every rule about the message format is the shared toolkit's
 * (`@endora-commerce/contracts`, `translation-messages.ts`): the admin runs the
 * same validator and the same plural selection as the backend, so what the
 * editor accepts is what the API accepts (`contracts/message-format.md` § 4).
 */
import {
  pluralCategoryOf,
  requiredCategories,
  validateOverride,
  type PluralCategory,
  type TranslationEntry,
  type TranslationFinding,
  type TranslationForms,
  type TranslationLayer,
  type TranslationShape,
  type ValidateOverrideResult,
} from '@endora-commerce/contracts';

/** What the list asks `GET /api/v1/admin/i18n/translations` for. */
export interface ListQueryState {
  readonly surface: 'platform' | 'storefront';
  /** One module id, or `''` for every module. */
  readonly namespace: string;
  readonly q: string;
  /** The languages shown as columns. */
  readonly languages: readonly string[];
  /** `instance`, or a sales channel id. */
  readonly scope: string;
  /** One `TranslationListFilterSchema` value, or `''`. */
  readonly filter: string;
  readonly page: number;
  readonly pageSize: number;
}

/** The query string, in the contract's spelling; what is not set is left out. */
export function buildListQuery(state: ListQueryState): string {
  const params = new URLSearchParams();
  params.set('surface', state.surface);
  if (state.namespace !== '') params.append('namespace', state.namespace);
  const q = state.q.trim();
  if (q !== '') params.set('q', q);
  for (const language of new Set(state.languages)) params.append('languages', language);
  params.set('scope', state.scope);
  if (state.filter !== '') params.set('filter', state.filter);
  params.set('page', String(state.page));
  params.set('pageSize', String(state.pageSize));
  return params.toString();
}

/** The list's filters without its page — what the CSV export downloads (WP-9). */
export type ExportQueryState = Omit<ListQueryState, 'page' | 'pageSize'>;

/** The export's query: the list's, every row rather than one page. */
export function buildExportQuery(state: ExportQueryState): string {
  const params = new URLSearchParams(buildListQuery({ ...state, page: 1, pageSize: 1 }));
  params.delete('page');
  params.delete('pageSize');
  return params.toString();
}

/**
 * The fields a key gets in `language` (FR-024): `other` alone for a message;
 * for a plural group the categories the server says the language requires,
 * else the shared toolkit's answer — CLDR's, or `other` for a language `Intl`
 * does not know.
 */
export function editableCategories(
  shape: TranslationShape,
  language: string,
  fromServer?: readonly PluralCategory[],
): PluralCategory[] {
  if (shape === 'message') return ['other'];
  if (fromServer !== undefined && fromServer.length > 0) return [...fromServer];
  return requiredCategories(language);
}

/**
 * Candidate counts, in the order they are offered: small integers first, the
 * teens and twenties that separate Slavic forms next, a fraction last.
 */
const PREVIEW_COUNT_CANDIDATES = [1, 2, 3, 5, 11, 12, 21, 22, 0, 100, 101, 102, 1.5] as const;

export interface PreviewCounts {
  readonly category: PluralCategory;
  /** Up to three counts that select `category` in the language — the first is previewed. */
  readonly examples: readonly number[];
}

/** Counts that exercise every form of a plural group in `language` (FR-024). */
export function previewCounts(language: string, categories: readonly PluralCategory[]): PreviewCounts[] {
  return categories.map((category) => ({
    category,
    examples: PREVIEW_COUNT_CANDIDATES.filter((count) => pluralCategoryOf(count, language) === category).slice(0, 3),
  }));
}

/**
 * What the fields open with: the override held at this scope; else the text
 * the reader gets, when it is in the language being edited; else nothing — a
 * language that falls back to English opens empty, with the English text shown
 * as the source (FR-011).
 */
export function initialForms(
  entry: TranslationEntry,
  language: string,
  categories: readonly PluralCategory[],
): Record<string, string> {
  const state = entry.perLanguage[language];
  const own = state?.override?.forms;
  const inherited =
    state?.effective != null && state.inheritedFrom?.language === language ? state.effective : undefined;
  const source: TranslationForms | undefined = own ?? inherited;
  return Object.fromEntries(categories.map((category) => [category, source?.[category] ?? '']));
}

export type ScopeKind = 'instance' | 'channel';

export interface InheritedText {
  readonly layer: TranslationLayer;
  readonly language: string;
  readonly forms: TranslationForms;
  /** Set when `layer` is `overlay` and exactly one overlay module wrote the text. */
  readonly moduleId?: string | undefined;
}

/**
 * What an override at this scope sits on: the first step of the key's chain
 * below the scope — the instance text under a channel, the overlay or module
 * text under the instance.
 */
export function inheritedForms(entry: TranslationEntry, language: string, scope: ScopeKind): InheritedText | undefined {
  const above: readonly TranslationLayer[] = scope === 'channel' ? ['channel'] : ['channel', 'instance'];
  return entry.perLanguage[language]?.chain.find((step) => !above.includes(step.layer));
}

/** The `core` key of the badge saying where a text comes from (FR-022). */
export function inheritanceLabelKey(
  from: { readonly layer: TranslationLayer; readonly language: string } | null | undefined,
  language: string,
): string {
  if (from == null) return 'translations.inherited.missing';
  if (from.language !== language) return 'translations.inherited.englishFallback';
  return `translations.inherited.${from.layer}`;
}

type BadgeTranslate = (key: string, params?: Record<string, string | number>) => string;

/**
 * The inheritance badge. An overlay step with a module id uses
 * `translations.inherited.overlay` (`Overlay text {module}`); without one, the
 * pre-#2479 wording, so an older response still reads as it did.
 */
export function inheritanceBadgeText(
  t: BadgeTranslate,
  from: { readonly layer: TranslationLayer; readonly language: string; readonly moduleId?: string | undefined } | null | undefined,
  language: string,
): string {
  const key = inheritanceLabelKey(from, language);
  if (key !== 'translations.inherited.overlay') return t(key);
  return from?.moduleId ? t(key, { module: from.moduleId }) : t('translations.inherited.overlayUnnamed');
}

/**
 * Source-badge sentences for an overlay key. One per module id
 * (`Overlay {module}`); the unnamed wording when none was recorded.
 */
export function overlaySourceBadgeTexts(t: BadgeTranslate, moduleIds: readonly string[] | undefined): string[] {
  if (moduleIds === undefined || moduleIds.length === 0) return [t('translations.source.overlayUnnamed')];
  return moduleIds.map((module) => t('translations.source.overlay', { module }));
}

export interface Insertion {
  readonly value: string;
  readonly caret: number;
}

/** A placeholder chip: the token replaces the selection, the caret lands after it. */
export function insertToken(value: string, start: number, end: number, token: string): Insertion {
  return { value: value.slice(0, start) + token + value.slice(end), caret: start + token.length };
}

/**
 * A tag chip: the selection is wrapped in the pair; with nothing selected an
 * empty pair is inserted and the caret lands inside it.
 */
export function insertTag(value: string, start: number, end: number, tag: string): Insertion {
  const open = `<${tag}>`;
  const close = `</${tag}>`;
  const selected = value.slice(start, end);
  const next = value.slice(0, start) + open + selected + close + value.slice(end);
  const caret = selected === '' ? start + open.length : start + open.length + selected.length + close.length;
  return { value: next, caret };
}

function formatCount(count: number, language: string): string {
  try {
    return new Intl.NumberFormat(language).format(count);
  } catch {
    return String(count);
  }
}

/**
 * The preview's values: `count` is the example count, formatted for the
 * language as a caller formats it; every other placeholder shows its own name.
 */
export function sampleValues(placeholders: readonly string[], count: number | undefined, language: string): Record<string, string> {
  return Object.fromEntries(
    placeholders.map((name) => [name, name === 'count' && count !== undefined ? formatCount(count, language) : name]),
  );
}

/**
 * The shared validator over the key's reference for `language` — English and,
 * when shipped, the language itself (`contracts/message-format.md` § 4).
 */
export function validateForms(entry: TranslationEntry, language: string, forms: Readonly<Record<string, string>>): ValidateOverrideResult {
  const relevant = entry.reference.filter((r) => r.language === 'en' || r.language === language);
  return validateOverride({
    language,
    shape: entry.shape,
    forms,
    reference: relevant.length > 0 ? relevant : entry.reference,
  });
}

/** One finding per line, errors and warnings apart, in the order the validator gave them. */
export function splitFindings(findings: readonly TranslationFinding[]): ValidateOverrideResult {
  return {
    errors: findings.filter((f) => f.severity === 'error'),
    warnings: findings.filter((f) => f.severity === 'warning'),
  };
}
