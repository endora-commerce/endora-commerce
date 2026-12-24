import { ApiError } from '@endora-commerce/admin-kit/lib';
import { filterLandingPageRedirectConfirmationDetailsSchema, type FilterLandingPageRedirectConfirmationDetails, type FilterLandingPageRefusal } from '@endora-commerce/contracts';
import { requestFilters, type LandingDraft } from './draft.js';

/**
 * Where a refusal belongs on the editor, and what it says
 * (`specs/218-filter-landing-pages/contracts/admin-api.md` §2).
 *
 * The live check answers every refusal with the request path of the input it concerns
 * (`field`: `code`, `filters.1.values.0`, `languages.0.slug`, `languages.1.introContent`); a save
 * answers its first refusal with the same path in `details.field`. A `languages.<i>` path names the
 * index **in the request that was sent**, and so does a `filters.<i>` path, so the caller passes that
 * request's order and the place carries the language, or the filter row's key, instead of the index.
 */

export type PageField = 'salesChannelId' | 'categoryId' | 'code' | 'filters' | 'position';
export type VersionField = 'languageCode' | 'slug' | 'title' | 'metaDescription' | 'heading' | 'introContent' | 'footerContent';

export type RefusalPlace =
  | { readonly kind: 'page'; readonly field: PageField }
  | { readonly kind: 'filter'; readonly rowKey: string }
  | { readonly kind: 'version'; readonly languageCode: string; readonly field: VersionField };

/** A refusal as the editor shows it, from the check or from a save. */
export interface PlacedRefusal {
  readonly code: string;
  readonly details: Readonly<Record<string, unknown>>;
  /** `null`: it concerns the page as a whole and is shown with the form. */
  readonly place: RefusalPlace | null;
}

/** The order of what a request carried. */
export interface SentOrder {
  readonly languages: readonly string[];
  /** The keys of the filter rows, in the order they were sent. */
  readonly rowKeys: readonly string[];
}

const PAGE_FIELDS = new Set<string>(['salesChannelId', 'categoryId', 'code', 'filters', 'position']);
const VERSION_FIELDS = new Set<string>(['languageCode', 'slug', 'title', 'metaDescription', 'heading', 'introContent', 'footerContent']);

/** The place of `field` in a request sent in `order`. */
export function placeOf(field: string | undefined, order: SentOrder, details: Readonly<Record<string, unknown>> = {}): RefusalPlace | null {
  if (field === undefined || field === '') return null;
  if (PAGE_FIELDS.has(field)) return { kind: 'page', field: field as PageField };
  const filter = /^filters\.(\d+)(\.|$)/.exec(field);
  if (filter !== null) {
    const rowKey = order.rowKeys[Number(filter[1])];
    return rowKey === undefined ? { kind: 'page', field: 'filters' } : { kind: 'filter', rowKey };
  }
  const version = /^languages\.(\d+)\.([A-Za-z]+)$/.exec(field);
  if (version !== null && VERSION_FIELDS.has(version[2] as string)) {
    const sent = order.languages[Number(version[1])];
    const languageCode = sent ?? (typeof details['languageCode'] === 'string' ? details['languageCode'] : undefined);
    if (languageCode === undefined) return null;
    return { kind: 'version', languageCode, field: version[2] as VersionField };
  }
  return null;
}

/** The live check's refusals, placed. */
export function placeCheckRefusals(refusals: readonly FilterLandingPageRefusal[], order: SentOrder): PlacedRefusal[] {
  return refusals.map((refusal) => ({ code: refusal.code, details: refusal.details, place: placeOf(refusal.field, order, refusal.details) }));
}

/**
 * Whether what a refusal concerns is still as it was sent: the input itself, and for an address, a
 * filter set or a code also what it had to be unique within. A refusal of a corrected input is no
 * longer said. A document is not in the draft; the editor drops its refusal on the canvas' report.
 */
export function placeStands(place: RefusalPlace, sent: LandingDraft, now: LandingDraft): boolean {
  const sameChannel = sent.salesChannelId === now.salesChannelId;
  const sameCategory = sent.categoryId === now.categoryId;
  switch (place.kind) {
    case 'page':
      if (place.field === 'filters') return sameChannel && sameCategory && JSON.stringify(requestFilters(sent.filters)) === JSON.stringify(requestFilters(now.filters));
      if (place.field === 'code') return sameChannel && sent.code === now.code;
      return sent[place.field] === now[place.field];
    case 'filter': {
      const row = (draft: LandingDraft): string => JSON.stringify(draft.filters.find((candidate) => candidate.key === place.rowKey) ?? null);
      return row(now) !== 'null' && row(sent) === row(now);
    }
    case 'version': {
      const version = (draft: LandingDraft) => draft.versions.find((candidate) => candidate.languageCode.toLowerCase() === place.languageCode.toLowerCase());
      const before = version(sent);
      const after = version(now);
      if (before === undefined || after === undefined) return false;
      if (place.field === 'languageCode') return sameChannel;
      if (place.field === 'introContent' || place.field === 'footerContent') return true;
      if (place.field === 'slug' && !(sameChannel && sameCategory)) return false;
      return before[place.field] === after[place.field];
    }
  }
}

/**
 * A save's failure, placed: a refusal envelope with its `details.field`, or `null` when the request
 * failed for a reason that is not a refusal of the page (a network failure, a server error).
 */
export function placeSaveError(error: unknown, order: SentOrder = { languages: [], rowKeys: [] }): PlacedRefusal | null {
  if (!(error instanceof ApiError)) return null;
  const { code, details } = error.envelope.error;
  if (error.status >= 500) return null;
  const record = details !== null && typeof details === 'object' && !Array.isArray(details) ? (details as Record<string, unknown>) : {};
  const field = typeof record['field'] === 'string' ? record['field'] : undefined;
  return { code, details: record, place: placeOf(field, order, record) };
}

/**
 * A failure this module has no words for: the sentence of what failed and, for support, the
 * server's error code. The server's own text is not shown: it is not in the operator's language.
 */
export function failureMessage(t: Translate, sentence: string, code: string | undefined): string {
  return code === undefined || code === '' ? t(sentence) : `${t(sentence)} (${code})`;
}

/** The server's error code, when the failure carries one. */
export function errorCodeOf(error: unknown): string | undefined {
  return error instanceof ApiError ? error.envelope.error.code : undefined;
}

/** One address of a `428 FILTER_LANDING_PAGE_REDIRECT_CONFIRMATION_REQUIRED`: where a URL redirects rule starts. */
export type RedirectShadow = FilterLandingPageRedirectConfirmationDetails['shadows'][number];

/**
 * T073 (FR-031) — the addresses of a `428 FILTER_LANDING_PAGE_REDIRECT_CONFIRMATION_REQUIRED`, each
 * with the rule that starts there and whether it applies always or only when no page is found.
 * `null` for any other answer, and for details that are not the documented shape (the editor then
 * says the server's message), as catalog's `redirectShadowsOf` does for a category key.
 */
export function redirectShadowsOf(error: unknown): RedirectShadow[] | null {
  if (!(error instanceof ApiError) || error.status !== 428) return null;
  const body = error.envelope.error as { code: string; details?: unknown };
  if (body.code !== 'FILTER_LANDING_PAGE_REDIRECT_CONFIRMATION_REQUIRED') return null;
  const parsed = filterLandingPageRedirectConfirmationDetailsSchema.safeParse(body.details);
  return parsed.success && parsed.data.shadows.length > 0 ? parsed.data.shadows : null;
}

type Translate = (key: string, params?: Record<string, string | number>) => string;

/**
 * How the screen names an attribute and one of its values: by the labels its fields show. A key
 * or a value the catalogue no longer offers reads as itself.
 */
export interface RefusalNames {
  attribute(attributeKey: string): string;
  value(attributeKey: string, value: string): string;
}

const RAW_NAMES: RefusalNames = { attribute: (attributeKey) => attributeKey, value: (_attributeKey, value) => value };

/**
 * A refusal in the operator's language. The module's own codes read `errors.<CODE>` — the same
 * sentences the server answers with — with the holder's code when the details carry it; a filter
 * refusal says which value and why, by the labels the filter fields show; the Page Builder
 * refusals say what the document holds. Any other code reads as `sentence` with the code.
 */
export function refusalMessage(t: Translate, refusal: PlacedRefusal, names: RefusalNames = RAW_NAMES, sentence = 'form.saveFailed'): string {
  const { code, details } = refusal;
  const text = (key: string): string => String(details[key] ?? '');
  switch (code) {
    case 'FILTER_LANDING_PAGE_DUPLICATE_FILTERS':
    case 'FILTER_LANDING_PAGE_SLUG_TAKEN':
      return typeof details['holderCode'] === 'string' ? t(`errors.${code}`, { holderCode: text('holderCode') }) : t(`errors.${code}.holder_unknown`);
    case 'FILTER_LANDING_PAGE_FILTER_INVALID': {
      const reason = text('reason');
      const known = ['attribute_missing', 'attribute_not_filterable', 'attribute_type_unsupported', 'value_missing'].includes(reason);
      const attributeKey = text('attributeKey');
      return known
        ? t(`refusal.filter.${reason}`, { attribute: names.attribute(attributeKey), value: names.value(attributeKey, text('value')) })
        : t(`errors.${code}`);
    }
    case 'FILTER_LANDING_PAGE_LIMIT_REACHED':
      return t(`errors.${code}`, { limit: text('limit') });
    case 'FILTER_LANDING_PAGE_CODE_TAKEN':
    case 'FILTER_LANDING_PAGE_SLUG_INVALID':
    case 'FILTER_LANDING_PAGE_LANGUAGE_NOT_OFFERED':
    case 'FILTER_LANDING_PAGE_CATEGORY_UNKNOWN':
    case 'FILTER_LANDING_PAGE_VERSION_CONFLICT':
    case 'FILTER_LANDING_PAGE_NOT_FOUND':
      return t(`errors.${code}`);
    case 'PAGE_BUILDER_BLOCK_CSS_INVALID':
      return t('refusal.blockCss', { blockType: text('blockType'), reason: text('reason'), construct: text('construct') });
    case 'ASSET_NOT_FOUND':
      return t('refusal.assetNotFound');
    case 'UNKNOWN_SALES_CHANNEL':
      return t('refusal.unknownChannel');
    case 'VALIDATION_FAILED':
      if (refusal.place?.kind === 'version' && (refusal.place.field === 'introContent' || refusal.place.field === 'footerContent')) {
        return t('refusal.contentTooLarge', { limit: text('limit') });
      }
      return failureMessage(t, sentence, code);
    default:
      return failureMessage(t, sentence, code);
  }
}
