import { randomUUID } from 'node:crypto';
import {
  FILTER_LANDING_PAGES_PER_CHANNEL_MAX,
  FILTER_LANDING_PAGE_CODE_PATTERN,
  LANDING_FILTER_ATTRIBUTES_MAX,
  LANDING_FILTER_VALUES_MAX,
  LandingFilterSyntaxError,
  isLandingSlug,
  landingFilterSignature,
  normalizeLandingSlug,
  parseLandingFilters,
  type CanonicalLandingFilter,
  type CatalogAttributeView,
  type FilterLandingPageCsvRow,
  type FilterLandingPageImportRefusal,
  type FilterLandingPageImportWarning,
} from '@endora-commerce/contracts';
import { landingFilterProblems } from './landing-page-validity.js';

/**
 * What an import file comes to over the stored landing pages
 * (`specs/218-filter-landing-pages/contracts/csv-format.md` §2 – §3). The dry run and the
 * `filter_landing_page.import` Command both decide with {@link planLandingImport}; it writes nothing.
 *
 * Uniqueness — a slug per channel, category and language, a filter set per channel and category — is
 * judged on the state **after** the file, so two pages may exchange slugs in one file.
 */

export interface ImportChannel {
  readonly id: string;
  readonly languages: readonly string[];
}

/** What the file refers to outside this module, read once for the whole file. */
export interface LandingImportReferences {
  readonly channels: ReadonlyMap<string, ImportChannel>;
  /** The `category` cells that name a live category the caller may read, by the cell as written. */
  readonly categories: ReadonlyMap<string, string>;
  readonly attributes: readonly CatalogAttributeView[];
}

export interface StoredImportVersion {
  readonly id: string;
  readonly languageCode: string;
  readonly slug: string;
  readonly title: string;
  readonly metaDescription: string | null;
  readonly heading: string;
}

export interface StoredImportPage {
  readonly id: string;
  readonly salesChannelId: string;
  readonly categoryId: string;
  readonly code: string;
  readonly filters: CanonicalLandingFilter[];
  readonly filterSignature: string;
  readonly isActive: boolean;
  readonly position: number;
  readonly versions: readonly StoredImportVersion[];
}

export interface SlugAddress {
  readonly channelId: string;
  readonly categoryId: string;
  readonly languageCode: string;
  readonly slug: string;
}
export interface SignatureAddress {
  readonly channelId: string;
  readonly categoryId: string;
  readonly signature: string;
}
export interface ImportHolder {
  readonly pageId: string;
  readonly code: string;
}

/** The stored landing pages, as the plan asks about them. */
export interface LandingImportStore {
  pages(keys: ReadonlyArray<{ channelId: string; code: string }>): Promise<StoredImportPage[]>;
  holdersOfSlugs(addresses: readonly SlugAddress[]): Promise<Array<SlugAddress & ImportHolder>>;
  holdersOfSignatures(addresses: readonly SignatureAddress[]): Promise<Array<SignatureAddress & ImportHolder>>;
  countInChannels(channelIds: readonly string[]): Promise<Map<string, number>>;
}

export interface PlannedVersion {
  readonly id: string;
  readonly isNew: boolean;
  readonly slugChanged: boolean;
  readonly languageCode: string;
  readonly slug: string;
  readonly title: string;
  readonly metaDescription: string | null;
  readonly heading: string;
}

/** One landing page the import writes, with its created and changed versions only. */
export interface PlannedPage {
  readonly id: string;
  readonly isNew: boolean;
  readonly salesChannelId: string;
  readonly categoryId: string;
  readonly code: string;
  readonly filters: CanonicalLandingFilter[];
  readonly filterSignature: string;
  readonly isActive: boolean;
  readonly position: number;
  readonly signatureChanged: boolean;
  /** The filters or the active flag changed: every version's content did. */
  readonly touchesEveryVersion: boolean;
  readonly versions: PlannedVersion[];
}

export interface PlannedRow {
  readonly line: number;
  readonly outcome: 'created' | 'updated' | 'unchanged' | 'refused';
  readonly code?: FilterLandingPageImportRefusal;
  readonly details?: Readonly<Record<string, unknown>>;
  readonly warnings: FilterLandingPageImportWarning[];
  /** The listing the row makes or changes, for the empty-listing warning; `null` when neither. */
  readonly listing: { channelId: string; categoryId: string; filters: CanonicalLandingFilter[]; signature: string; languageCode: string } | null;
}

export interface LandingImportPlan {
  readonly rows: PlannedRow[];
  readonly pages: PlannedPage[];
}

interface Row {
  readonly line: number;
  readonly cells: FilterLandingPageCsvRow;
  group: Group | null;
  refusal: { code: FilterLandingPageImportRefusal; details: Record<string, unknown> } | null;
  languageCode: string;
  offered: boolean;
  slug: string;
  stored: StoredImportVersion | null;
}

interface Group {
  readonly channel: ImportChannel;
  readonly code: string;
  readonly rows: Row[];
  stored: StoredImportPage | null;
  categoryId: string;
  filters: CanonicalLandingFilter[];
  signature: string;
  isActive: boolean;
  position: number;
  /** Rows not refused. */
  live: number;
}

const pageKey = (channelId: string, code: string): string => `${channelId}\n${code}`;
const slugKey = (a: SlugAddress): string => `slug\n${a.channelId}\n${a.categoryId}\n${a.languageCode.toLowerCase()}\n${a.slug}`;
const signatureKey = (a: SignatureAddress): string => `filters\n${a.channelId}\n${a.categoryId}\n${a.signature}`;

/** One unique value and who wants it: a fixed holder keeps it, else the first claim in file order does. */
interface Claim {
  readonly holderCode: string;
  live(): boolean;
  refuse(holderCode: string): void;
}

class Claims {
  readonly #fixed = new Map<string, string>();
  readonly #claims = new Map<string, Claim[]>();
  readonly #unsettled: string[] = [];

  /** The value stays with a page the file does not move it from. */
  fix(key: string, holderCode: string): void {
    this.#fixed.set(key, holderCode);
    this.#unsettled.push(key);
  }

  claim(key: string, claim: Claim): void {
    const claims = this.#claims.get(key);
    if (claims === undefined) this.#claims.set(key, [claim]);
    else claims.push(claim);
    this.#unsettled.push(key);
  }

  /** Refuses every claim that loses. A refused claim gives its stored value back, which may make another one lose. */
  settle(): void {
    for (let key = this.#unsettled.pop(); key !== undefined; key = this.#unsettled.pop()) {
      const claims = this.#claims.get(key);
      if (claims === undefined) continue;
      const live = claims.filter((claim) => claim.live());
      const fixed = this.#fixed.get(key);
      const winner = fixed === undefined ? live.shift() : undefined;
      const holderCode = fixed ?? winner?.holderCode;
      this.#claims.set(key, winner === undefined ? [] : [winner]);
      for (const claim of live) claim.refuse(holderCode!);
    }
  }
}

/** The one value the rows of a page give a shared column; empty cells say nothing. */
function agreed<T>(rows: readonly Row[], read: (cells: FilterLandingPageCsvRow) => T | undefined): { conflict: boolean; value: T | undefined } {
  let value: T | undefined;
  for (const { cells } of rows) {
    const next = read(cells);
    if (next === undefined) continue;
    if (value !== undefined && next !== value) return { conflict: true, value };
    value = next;
  }
  return { conflict: false, value };
}

export async function planLandingImport(
  cells: readonly FilterLandingPageCsvRow[],
  references: LandingImportReferences,
  store: LandingImportStore,
  newId: () => string = randomUUID,
): Promise<LandingImportPlan> {
  const claims = new Claims();

  const refuse = (row: Row, code: FilterLandingPageImportRefusal, details: Record<string, unknown> = {}): void => {
    if (row.refusal !== null) return;
    row.refusal = { code, details };
    const { group } = row;
    if (group === null) return;
    group.live -= 1;
    if (group.stored === null) return;
    // What the refused row was to change stays as it is stored, and so keeps its place.
    const at = { channelId: group.channel.id, categoryId: group.stored.categoryId };
    if (row.stored !== null) claims.fix(slugKey({ ...at, ...row.stored }), group.code);
    if (group.live === 0) claims.fix(signatureKey({ ...at, signature: group.stored.filterSignature }), group.code);
  };
  const refuseGroup = (group: Group, code: FilterLandingPageImportRefusal, details: Record<string, unknown> = {}): void => {
    for (const row of group.rows) refuse(row, code, details);
  };

  // --- Which page each row is ---------------------------------------------------------------------
  const groups = new Map<string, Group>();
  const rows: Row[] = cells.map((row, index) => ({
    line: index + 1,
    cells: row,
    group: null,
    refusal: null,
    languageCode: row.language,
    offered: false,
    slug: normalizeLandingSlug(row.slug),
    stored: null,
  }));
  for (const row of rows) {
    const channel = references.channels.get(row.cells.channel);
    if (channel === undefined) {
      refuse(row, 'unknown_channel', { channel: row.cells.channel });
      continue;
    }
    if (!FILTER_LANDING_PAGE_CODE_PATTERN.test(row.cells.code)) {
      refuse(row, 'code_invalid', { code: row.cells.code });
      continue;
    }
    const key = pageKey(channel.id, row.cells.code);
    let group = groups.get(key);
    if (group === undefined) {
      group = { channel, code: row.cells.code, rows: [], stored: null, categoryId: '', filters: [], signature: '', isActive: true, position: 0, live: 0 };
      groups.set(key, group);
    }
    group.rows.push(row);
    group.live += 1;
    row.group = group;
  }
  const storedPages = await store.pages([...groups.values()].map((group) => ({ channelId: group.channel.id, code: group.code })));
  for (const page of storedPages) groups.get(pageKey(page.salesChannelId, page.code))!.stored = page;
  const named = new Set(storedPages.map((page) => page.id));

  // --- Each page's shared columns, then each of its versions ----------------------------------------
  for (const group of groups.values()) {
    const { stored } = group;
    for (const row of group.rows) {
      const same = (language: string): boolean => language.toLowerCase() === row.cells.language.toLowerCase();
      row.stored = stored?.versions.find((version) => same(version.languageCode)) ?? null;
      const offered = group.channel.languages.find(same);
      row.offered = offered !== undefined;
      row.languageCode = offered ?? row.stored?.languageCode ?? row.cells.language;
    }
    settleSharedColumns(group, references, refuseGroup);

    const lineOf = new Map<string, number>();
    for (const row of group.rows) {
      if (row.refusal !== null) continue;
      if (!row.offered && row.stored === null) {
        refuse(row, 'language_not_offered', { language: row.cells.language });
        continue;
      }
      const language = row.languageCode.toLowerCase();
      const first = lineOf.get(language);
      if (first !== undefined) {
        // The first row of the version stands; this one must not give the version's place back.
        row.stored = null;
        refuse(row, 'duplicate_row', { line: first });
        continue;
      }
      lineOf.set(language, row.line);
      if (row.slug !== row.stored?.slug && !isLandingSlug(row.slug)) refuse(row, 'slug_invalid', { slug: row.cells.slug });
    }
  }

  // --- Slugs and filter sets, on the state after the file -------------------------------------------
  const slugs: SlugAddress[] = [];
  const signatures: SignatureAddress[] = [];
  for (const group of groups.values()) {
    const { stored } = group;
    const at = { channelId: group.channel.id, categoryId: group.categoryId };
    const moving = new Set<StoredImportVersion>();
    if (group.live > 0) {
      for (const row of group.rows) {
        if (row.refusal !== null || row.slug === row.stored?.slug) continue;
        if (row.stored !== null) moving.add(row.stored);
        const address = { ...at, languageCode: row.languageCode, slug: row.slug };
        slugs.push(address);
        claims.claim(slugKey(address), {
          holderCode: group.code,
          live: () => row.refusal === null,
          refuse: (holderCode) => refuse(row, 'slug_taken', { slug: row.slug, holderCode }),
        });
      }
      if (group.signature !== stored?.filterSignature) {
        const address = { ...at, signature: group.signature };
        signatures.push(address);
        claims.claim(signatureKey(address), {
          holderCode: group.code,
          live: () => group.live > 0,
          refuse: (holderCode) => refuseGroup(group, 'duplicate_filters', { holderCode }),
        });
      }
    }
    if (stored === null) continue;
    const storedAt = { channelId: stored.salesChannelId, categoryId: stored.categoryId };
    for (const version of stored.versions) if (!moving.has(version)) claims.fix(slugKey({ ...storedAt, ...version }), stored.code);
    if (group.live === 0 || group.signature === stored.filterSignature) claims.fix(signatureKey({ ...storedAt, signature: stored.filterSignature }), stored.code);
  }
  for (const holder of await store.holdersOfSlugs(slugs)) if (!named.has(holder.pageId)) claims.fix(slugKey(holder), holder.code);
  for (const holder of await store.holdersOfSignatures(signatures)) if (!named.has(holder.pageId)) claims.fix(signatureKey(holder), holder.code);
  claims.settle();

  // --- The channel's limit, new pages in file order --------------------------------------------------
  const created = [...groups.values()].filter((group) => group.stored === null && group.live > 0);
  const counts = await store.countInChannels([...new Set(created.map((group) => group.channel.id))]);
  for (const group of created) {
    const count = counts.get(group.channel.id) ?? 0;
    if (count >= FILTER_LANDING_PAGES_PER_CHANNEL_MAX) refuseGroup(group, 'limit_reached', { limit: FILTER_LANDING_PAGES_PER_CHANNEL_MAX });
    else counts.set(group.channel.id, count + 1);
  }

  // --- What is written -------------------------------------------------------------------------------
  const pages: PlannedPage[] = [];
  const outcomes = new Map<Row, { outcome: PlannedRow['outcome']; listing: PlannedRow['listing'] }>();
  for (const group of groups.values()) {
    if (group.live === 0) continue;
    const { stored } = group;
    const signatureChanged = stored !== null && group.signature !== stored.filterSignature;
    const touchesEveryVersion = stored !== null && (signatureChanged || group.isActive !== stored.isActive);
    const sharedChanged = stored !== null && (touchesEveryVersion || group.position !== stored.position);
    const versions: PlannedVersion[] = [];
    for (const row of group.rows) {
      if (row.refusal !== null) continue;
      const before = row.stored;
      const metaDescription = (row.cells.metaDescription === undefined ? before?.metaDescription : row.cells.metaDescription) || null;
      const slugChanged = before !== null && row.slug !== before.slug;
      const changed =
        before === null ||
        slugChanged ||
        row.cells.title !== before.title ||
        metaDescription !== (before.metaDescription || null) ||
        row.cells.heading !== before.heading;
      if (changed) {
        versions.push({
          id: before?.id ?? newId(),
          isNew: before === null,
          slugChanged,
          languageCode: row.languageCode,
          slug: row.slug,
          title: row.cells.title,
          metaDescription,
          heading: row.cells.heading,
        });
      }
      outcomes.set(row, {
        outcome: before === null ? 'created' : changed || sharedChanged ? 'updated' : 'unchanged',
        listing:
          before === null || signatureChanged
            ? { channelId: group.channel.id, categoryId: group.categoryId, filters: group.filters, signature: group.signature, languageCode: row.languageCode }
            : null,
      });
    }
    if (stored !== null && !sharedChanged && versions.length === 0) continue;
    pages.push({
      id: stored?.id ?? newId(),
      isNew: stored === null,
      salesChannelId: group.channel.id,
      categoryId: group.categoryId,
      code: group.code,
      filters: group.filters,
      filterSignature: group.signature,
      isActive: group.isActive,
      position: group.position,
      signatureChanged,
      touchesEveryVersion,
      versions,
    });
  }

  return {
    pages,
    rows: rows.map((row): PlannedRow => {
      if (row.refusal !== null) return { line: row.line, outcome: 'refused', ...row.refusal, warnings: [], listing: null };
      return { line: row.line, ...outcomes.get(row)!, warnings: row.offered ? [] : ['language_not_offered_any_more'] };
    }),
  };
}

/** The category, filters, active flag and position of a page, from its rows and what is stored. */
function settleSharedColumns(
  group: Group,
  references: LandingImportReferences,
  refuseGroup: (group: Group, code: FilterLandingPageImportRefusal, details?: Record<string, unknown>) => void,
): void {
  const { stored, rows } = group;
  if (stored !== null) {
    group.categoryId = stored.categoryId;
    group.filters = stored.filters;
    group.signature = stored.filterSignature;
    group.isActive = stored.isActive;
    group.position = stored.position;
  }

  // A page's own category needs no lookup, so an exported page whose category was deleted since stays unchanged.
  const categoryOf = (cell: string): string | undefined => (stored !== null && cell.toLowerCase() === stored.categoryId ? stored.categoryId : references.categories.get(cell));
  const category = agreed(rows, ({ category: cell }) => (cell === undefined ? undefined : (categoryOf(cell) ?? cell)));
  let filters: { conflict: boolean; value: string | undefined };
  try {
    filters = agreed(rows, ({ filters: cell }) => (cell === undefined ? undefined : landingFilterSignature(parseLandingFilters(cell))));
  } catch (error) {
    if (!(error instanceof LandingFilterSyntaxError)) throw error;
    return refuseGroup(group, 'filters_syntax');
  }
  const active = agreed(rows, (cells) => cells.active);
  const position = agreed(rows, (cells) => cells.position);
  const conflicting = Object.entries({ category, filters, active, position }).flatMap(([column, { conflict }]) => (conflict ? [column] : []));
  if (conflicting.length > 0) return refuseGroup(group, 'conflicting_page_columns', { columns: conflicting.join(', ') });

  if (category.value !== undefined || stored === null) {
    const cell = rows.find(({ cells }) => cells.category !== undefined)?.cells.category;
    const id = cell === undefined ? undefined : categoryOf(cell);
    if (id === undefined) return refuseGroup(group, 'unknown_category', { category: cell ?? '' });
    if (stored !== null && id !== stored.categoryId) return refuseGroup(group, 'category_mismatch', { category: cell! });
    group.categoryId = id;
  }

  if (filters.value === undefined && stored === null) return refuseGroup(group, 'filters_syntax');
  // Filters the file does not change are not judged again: the admin list says when they need attention.
  if (filters.value !== undefined && filters.value !== stored?.filterSignature) {
    const canonical = parseLandingFilters(filters.value);
    if (canonical.length > LANDING_FILTER_ATTRIBUTES_MAX || canonical.reduce((count, filter) => count + filter.values.length, 0) > LANDING_FILTER_VALUES_MAX) {
      return refuseGroup(group, 'too_many_values', { values: LANDING_FILTER_VALUES_MAX, attributes: LANDING_FILTER_ATTRIBUTES_MAX });
    }
    const problem = landingFilterProblems(canonical, references.attributes)[0];
    if (problem?.reason === 'value_missing') return refuseGroup(group, 'unknown_value', { attributeKey: problem.attributeKey, value: problem.value });
    if (problem !== undefined) return refuseGroup(group, 'attribute_not_filterable', { attributeKey: problem.attributeKey });
    group.filters = canonical;
    group.signature = filters.value;
  }
  if (active.value !== undefined) group.isActive = active.value === 'true';
  if (position.value !== undefined) group.position = position.value;
}
