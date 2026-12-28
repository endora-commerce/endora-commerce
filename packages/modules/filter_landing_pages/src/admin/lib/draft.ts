import {
  FILTER_LANDING_PAGE_CODE_PATTERN,
  LANDING_FILTER_ATTRIBUTES_MAX,
  LANDING_FILTER_VALUES_MAX,
  type AdminFilterLandingPage,
  type CreateFilterLandingPageRequest,
  type FilterLandingPageValidateRequest,
  type UpdateFilterLandingPageRequest,
} from '@endora-commerce/contracts';

/**
 * The landing page editor's draft and the requests made of it
 * (`specs/218-filter-landing-pages/contracts/admin-api.md` §1 – §2). Pure, so the rules the screen
 * relies on — what the live check is sent, what a save is sent, what the form itself refuses — are
 * held by plain tests.
 *
 * The two Page Builder documents of each version are **not** in the draft: the host keeps them
 * apart (a canvas reports every edit, and the rest of the form must not re-render for it), and adds
 * them to the save body only. The live check never carries them.
 */

export interface FilterRow {
  /** A stable key for the row while it is edited; never sent. */
  readonly key: string;
  readonly attributeKey: string;
  readonly values: readonly string[];
}

export interface VersionDraft {
  readonly languageCode: string;
  readonly slug: string;
  readonly title: string;
  readonly metaDescription: string;
  readonly heading: string;
}

export interface LandingDraft {
  readonly salesChannelId: string;
  readonly categoryId: string;
  readonly code: string;
  readonly isActive: boolean;
  readonly position: string;
  readonly filters: readonly FilterRow[];
  readonly versions: readonly VersionDraft[];
}

export interface VersionDocuments {
  intro: unknown;
  footer: unknown;
}

export const EMPTY_DRAFT: LandingDraft = {
  salesChannelId: '',
  categoryId: '',
  code: '',
  isActive: true,
  position: '0',
  filters: [],
  versions: [],
};

let rowSequence = 0;

/** A new filter row. */
export function filterRow(attributeKey = '', values: readonly string[] = []): FilterRow {
  rowSequence += 1;
  return { key: `filter-${rowSequence}`, attributeKey, values };
}

export function emptyVersion(languageCode: string): VersionDraft {
  return { languageCode, slug: '', title: '', metaDescription: '', heading: '' };
}

/** The versions a channel offering `languages` keeps (T038 S6); a language matches without regard to case. */
export function offeredVersions(versions: readonly VersionDraft[], languages: readonly string[]): VersionDraft[] {
  const offered = new Set(languages.map((code) => code.toLowerCase()));
  return versions.filter((version) => offered.has(version.languageCode.toLowerCase()));
}

/** Whether a version holds anything the operator typed or built, so dropping it is worth a question. */
export function versionHasContent(version: VersionDraft, documents: VersionDocuments | undefined): boolean {
  const typed = [version.slug, version.title, version.metaDescription, version.heading].some((text) => text.trim() !== '');
  return typed || (documents?.intro ?? null) !== null || (documents?.footer ?? null) !== null;
}

/** The draft a stored page opens as. */
export function draftOf(page: AdminFilterLandingPage): LandingDraft {
  return {
    salesChannelId: page.salesChannelId,
    categoryId: page.categoryId,
    code: page.code,
    isActive: page.isActive,
    position: String(page.position),
    filters: page.filters.map((filter) => filterRow(filter.attributeKey, filter.values)),
    versions: page.languages.map(versionDraftOf),
  };
}

/** A stored version as the draft holds it — also what a removed version is restored to. */
export function versionDraftOf(version: AdminFilterLandingPage['languages'][number]): VersionDraft {
  return {
    languageCode: version.languageCode,
    slug: version.slug,
    title: version.title,
    metaDescription: version.metaDescription ?? '',
    heading: version.heading,
  };
}

/** The stored documents of a page, by language. */
export function documentsOf(page: AdminFilterLandingPage): Map<string, VersionDocuments> {
  return new Map(page.languages.map((version) => [version.languageCode, { intro: version.introContent ?? null, footer: version.footerContent ?? null }]));
}

/** What the draft compares by: the row keys are the screen's, not the page's. */
export function draftSignature(draft: LandingDraft): string {
  return JSON.stringify({ ...draft, filters: draft.filters.map(({ attributeKey, values }) => ({ attributeKey, values })) });
}

/** The filters as the API takes them: rows with an attribute and a value, values once each. */
export function requestFilters(rows: readonly FilterRow[]): Array<{ attributeKey: string; values: string[] }> {
  return rows
    .filter((row) => row.attributeKey !== '' && row.values.length > 0)
    .map((row) => ({ attributeKey: row.attributeKey, values: [...new Set(row.values)] }));
}

/** The keys of the rows {@link requestFilters} sends, in its order: what `filters.<i>` of an answer names. */
export function sentRowKeys(rows: readonly FilterRow[]): string[] {
  return rows.filter((row) => row.attributeKey !== '' && row.values.length > 0).map((row) => row.key);
}

/** How many values the rows hold together (FR-002: at most 8). */
export function valueCount(rows: readonly FilterRow[]): number {
  return rows.reduce((count, row) => count + new Set(row.values).size, 0);
}

function position(draft: LandingDraft): number {
  const parsed = Number.parseInt(draft.position, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.min(parsed, 100_000) : 0;
}

/** What the form refuses itself, before any request: one message key per input. */
export type ClientProblem =
  | { readonly kind: 'page'; readonly field: 'salesChannelId' | 'categoryId' | 'code' | 'filters' | 'position'; readonly key: string }
  | { readonly kind: 'version'; readonly languageCode: string; readonly field: 'slug' | 'title' | 'heading'; readonly key: string };

export function clientProblems(draft: LandingDraft): ClientProblem[] {
  const problems: ClientProblem[] = [];
  if (draft.salesChannelId === '') problems.push({ kind: 'page', field: 'salesChannelId', key: 'form.required' });
  if (draft.categoryId === '') problems.push({ kind: 'page', field: 'categoryId', key: 'form.required' });
  if (draft.code.trim() === '') problems.push({ kind: 'page', field: 'code', key: 'form.required' });
  else if (!FILTER_LANDING_PAGE_CODE_PATTERN.test(draft.code.trim())) problems.push({ kind: 'page', field: 'code', key: 'form.codeInvalid' });
  const filters = requestFilters(draft.filters);
  if (filters.length === 0) problems.push({ kind: 'page', field: 'filters', key: 'filters.required' });
  else if (filters.length > LANDING_FILTER_ATTRIBUTES_MAX || valueCount(draft.filters) > LANDING_FILTER_VALUES_MAX) {
    problems.push({ kind: 'page', field: 'filters', key: 'filters.tooMany' });
  }
  if (!/^\d{1,6}$/.test(draft.position.trim()) || Number(draft.position) > 100_000) problems.push({ kind: 'page', field: 'position', key: 'form.positionInvalid' });
  for (const version of draft.versions) {
    for (const field of ['heading', 'slug', 'title'] as const) {
      if (version[field].trim() === '') problems.push({ kind: 'version', languageCode: version.languageCode, field, key: 'form.required' });
    }
  }
  return problems;
}

/**
 * The live check's request, or `null` while the draft does not say enough to be worth asking.
 *
 * It needs the channel, the category, a code in its grammar and at least one usable filter. Only
 * versions with an address are sent, and in that order — the order `languages.<i>` in the answer
 * refers to, returned as `languages`. A title or a heading still empty is the form's own
 * required-field refusal, not the check's: the check judges addresses, filters and counts, so it
 * sends the address in their place rather than waiting for them. The documents are never sent.
 */
export function checkRequest(draft: LandingDraft, id: string | null): { body: FilterLandingPageValidateRequest; languages: string[] } | null {
  const code = draft.code.trim();
  const filters = requestFilters(draft.filters);
  if (draft.salesChannelId === '' || draft.categoryId === '' || !FILTER_LANDING_PAGE_CODE_PATTERN.test(code)) return null;
  if (filters.length === 0 || filters.length > LANDING_FILTER_ATTRIBUTES_MAX || valueCount(draft.filters) > LANDING_FILTER_VALUES_MAX) return null;
  const versions = draft.versions.filter((version) => version.slug.trim() !== '');
  if (versions.length === 0) return null;
  return {
    languages: versions.map((version) => version.languageCode),
    body: {
      ...(id === null ? {} : { id }),
      salesChannelId: draft.salesChannelId,
      categoryId: draft.categoryId,
      code,
      filters,
      isActive: draft.isActive,
      position: position(draft),
      acceptedRedirectWarnings: [],
      languages: versions.map((version) => {
        const slug = version.slug.trim();
        return {
          languageCode: version.languageCode,
          slug,
          title: version.title.trim() === '' ? slug : version.title.trim().slice(0, 160),
          metaDescription: version.metaDescription.trim() === '' ? null : version.metaDescription.trim().slice(0, 400),
          heading: version.heading.trim() === '' ? slug : version.heading.trim().slice(0, 255),
          introContent: null,
          footerContent: null,
        };
      }),
    },
  };
}

/** A document as the API stores it: an object, or nothing. */
function documentOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function versionsBody(draft: LandingDraft, documents: ReadonlyMap<string, VersionDocuments>): CreateFilterLandingPageRequest['languages'] {
  return draft.versions.map((version) => {
    const stored = documents.get(version.languageCode);
    return {
      languageCode: version.languageCode,
      slug: version.slug.trim(),
      title: version.title.trim(),
      metaDescription: version.metaDescription.trim() === '' ? null : version.metaDescription.trim(),
      heading: version.heading.trim(),
      introContent: documentOf(stored?.intro),
      footerContent: documentOf(stored?.footer),
    };
  });
}

export function createBody(
  draft: LandingDraft,
  documents: ReadonlyMap<string, VersionDocuments>,
  acceptedRedirectWarnings: readonly string[] = [],
): CreateFilterLandingPageRequest {
  return {
    salesChannelId: draft.salesChannelId,
    categoryId: draft.categoryId,
    code: draft.code.trim(),
    filters: requestFilters(draft.filters),
    isActive: draft.isActive,
    position: position(draft),
    languages: versionsBody(draft, documents),
    acceptedRedirectWarnings: [...acceptedRedirectWarnings],
  };
}

/** An update: `languages` is the complete set, so a version removed here is deleted by the save. */
export function updateBody(
  draft: LandingDraft,
  documents: ReadonlyMap<string, VersionDocuments>,
  expectedVersion: number,
  acceptedRedirectWarnings: readonly string[] = [],
): UpdateFilterLandingPageRequest {
  const { salesChannelId: _channel, categoryId: _category, ...rest } = createBody(draft, documents, acceptedRedirectWarnings);
  return { ...rest, expectedVersion };
}
