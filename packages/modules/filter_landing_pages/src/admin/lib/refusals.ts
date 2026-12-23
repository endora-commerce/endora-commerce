import { ApiError } from '@endora-commerce/admin-kit/lib';
import type { FilterLandingPageRefusal } from '@endora-commerce/contracts';

/**
 * Where a refusal belongs on the editor, and what it says
 * (`specs/218-filter-landing-pages/contracts/admin-api.md` §2).
 *
 * The live check answers every refusal with the request path of the input it concerns
 * (`field`: `code`, `filters.1.values.0`, `languages.0.slug`, `languages.1.introContent`); a save
 * answers its first refusal with the same path in `details.field`. A `languages.<i>` path names the
 * index **in the request that was sent**, so the caller passes that request's language order and
 * the place carries the language instead of the index.
 */

export type PageField = 'salesChannelId' | 'categoryId' | 'code' | 'filters' | 'position';
export type VersionField = 'languageCode' | 'slug' | 'title' | 'metaDescription' | 'heading' | 'introContent' | 'footerContent';

export type RefusalPlace =
  | { readonly kind: 'page'; readonly field: PageField }
  | { readonly kind: 'filter'; readonly index: number }
  | { readonly kind: 'version'; readonly languageCode: string; readonly field: VersionField };

/** A refusal as the editor shows it, from the check or from a save. */
export interface PlacedRefusal {
  readonly code: string;
  readonly details: Readonly<Record<string, unknown>>;
  /** `null`: it concerns the page as a whole and is shown with the form. */
  readonly place: RefusalPlace | null;
  /** The server's sentence, for a save refusal this module has no words of its own for. */
  readonly message?: string;
}

const PAGE_FIELDS = new Set<string>(['salesChannelId', 'categoryId', 'code', 'filters', 'position']);
const VERSION_FIELDS = new Set<string>(['languageCode', 'slug', 'title', 'metaDescription', 'heading', 'introContent', 'footerContent']);

/** The place of `field` in a request whose versions were sent in `languages` order. */
export function placeOf(field: string | undefined, languages: readonly string[], details: Readonly<Record<string, unknown>> = {}): RefusalPlace | null {
  if (field === undefined || field === '') return null;
  if (PAGE_FIELDS.has(field)) return { kind: 'page', field: field as PageField };
  const filter = /^filters\.(\d+)(\.|$)/.exec(field);
  if (filter !== null) return { kind: 'filter', index: Number(filter[1]) };
  const version = /^languages\.(\d+)\.([A-Za-z]+)$/.exec(field);
  if (version !== null && VERSION_FIELDS.has(version[2] as string)) {
    const sent = languages[Number(version[1])];
    const languageCode = sent ?? (typeof details['languageCode'] === 'string' ? details['languageCode'] : undefined);
    if (languageCode === undefined) return null;
    return { kind: 'version', languageCode, field: version[2] as VersionField };
  }
  return null;
}

/** The live check's refusals, placed. */
export function placeCheckRefusals(refusals: readonly FilterLandingPageRefusal[], languages: readonly string[]): PlacedRefusal[] {
  return refusals.map((refusal) => ({ code: refusal.code, details: refusal.details, place: placeOf(refusal.field, languages, refusal.details) }));
}

/**
 * A save's failure, placed: a refusal envelope with its `details.field`, or `null` when the request
 * failed for a reason that is not a refusal of the page (a network failure, a server error).
 */
export function placeSaveError(error: unknown, languages: readonly string[]): PlacedRefusal | null {
  if (!(error instanceof ApiError)) return null;
  const { code, message, details } = error.envelope.error;
  if (error.status >= 500) return null;
  const record = details !== null && typeof details === 'object' && !Array.isArray(details) ? (details as Record<string, unknown>) : {};
  const field = typeof record['field'] === 'string' ? record['field'] : undefined;
  return { code, details: record, place: placeOf(field, languages, record), message };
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
 * refusals say what the document holds.
 */
export function refusalMessage(t: Translate, refusal: PlacedRefusal, names: RefusalNames = RAW_NAMES): string {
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
      return refusal.message ?? t('refusal.generic');
    default:
      return refusal.message ?? t('refusal.generic');
  }
}
