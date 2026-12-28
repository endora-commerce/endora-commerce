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
  /** The administrator may read the catalogue; without it `categories` and `attributes` are empty and say nothing. */
  readonly catalogReadable: boolean;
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
  /**
   * The address an accepted row gives its page that the page did not have — a new version, or a
   * changed URL key — as settled after the whole file; `null` for a refused row and one whose URL key
   * stays. The `shadows_redirect` warning asks URL redirects about it.
   */
  readonly address: (SlugAddress & { readonly pageId: string | null }) | null;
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

/** One unique value a page of the file wants: a slug for one row, a filter set for the whole page. */
interface Claim {
  readonly group: Group;
  /** The row that wants the slug; `null` for the page's filter set. */
  readonly row: Row | null;
  readonly key: string;
}

/** What made a claim lose. `null` is a reason that no other row of the file can undo. */
type Cause = null | { readonly winner: Claim } | { readonly gaveBack: Row } | { readonly full: string };

/** How often the file is settled again after a refusal lost its reason. */
const SETTLE_ROUNDS = 10;

/**
 * Decides who gets each slug and filter set, and who fits under the channel's limit: a value a stored
 * page keeps stays there, and else the first page of the file that is accepted gets it. A refused row
 * gives its stored value back, which can take it from a page accepted before. A row refused in favour
 * of one that is itself refused later is then judged again, so that no refusal names a page that does
 * not hold the value; the refusals whose reason stands are kept from one round to the next.
 */
function settleClaims(groups: readonly Group[], claims: readonly Claim[], kept: ReadonlyMap<string, string>, stored: ReadonlyMap<string, number>): void {
  const wanting = new Map<string, Claim[]>();
  const slugsOf = new Map<Group, Claim[]>();
  const signatureOf = new Map<Group, Claim>();
  const add = <K>(map: Map<K, Claim[]>, key: K, claim: Claim): void => {
    const list = map.get(key);
    if (list === undefined) map.set(key, [claim]);
    else list.push(claim);
  };
  for (const claim of claims) {
    add(wanting, claim.key, claim);
    if (claim.row === null) signatureOf.set(claim.group, claim);
    else add(slugsOf, claim.group, claim);
  }
  const live = (claim: Claim): boolean => (claim.row === null ? claim.group.live > 0 : claim.row.refusal === null);
  const held = new Map<string, { code: string; cause: Cause }>([...kept].map(([key, code]) => [key, { code, cause: null }]));

  for (let round = 1; ; round += 1) {
    const holding = new Map(held);
    const queue = [...holding.keys()].filter((key) => wanting.has(key));
    const won = new Map<string, Claim>();
    const accepted = new Set<Group>();
    const counts = new Map(stored);
    const refused: Array<{ row: Row; cause: Cause }> = [];

    const drop = (group: Group, rows: readonly Row[], code: FilterLandingPageImportRefusal, details: Record<string, unknown>, cause: Cause): void => {
      const giveBack = (key: string, row: Row): void => {
        if (holding.has(key)) return;
        holding.set(key, { code: group.code, cause: { gaveBack: row } });
        queue.push(key);
      };
      for (const row of rows) {
        if (!refuse(row, code, details)) continue;
        refused.push({ row, cause });
        for (const key of storedKeys(row)) giveBack(key, row);
      }
      if (group.live === 0 && accepted.delete(group) && group.stored === null) counts.set(group.channel.id, counts.get(group.channel.id)! - 1);
    };
    const lose = (claim: Claim, holderCode: string, cause: Cause): void => {
      if (claim.row === null) drop(claim.group, claim.group.rows, 'duplicate_filters', { holderCode }, cause);
      else drop(claim.group, [claim.row], 'slug_taken', { slug: claim.row.slug, holderCode }, cause);
    };
    /** Refuses whoever wants a value that a stored page keeps. */
    const drain = (): void => {
      for (let key = queue.pop(); key !== undefined; key = queue.pop()) {
        const { code, cause } = holding.get(key)!;
        for (const claim of wanting.get(key) ?? []) if (live(claim)) lose(claim, code, cause);
      }
    };
    const take = (claim: Claim): void => {
      const winner = won.get(claim.key);
      if (winner !== undefined && live(winner)) lose(claim, winner.group.code, { winner });
    };

    drain();
    for (const group of groups) {
      const channelId = group.channel.id;
      if (group.live > 0 && group.stored === null && (counts.get(channelId) ?? 0) >= FILTER_LANDING_PAGES_PER_CHANNEL_MAX) {
        drop(group, group.rows, 'limit_reached', { limit: FILTER_LANDING_PAGES_PER_CHANNEL_MAX }, { full: channelId });
      }
      const signature = signatureOf.get(group);
      if (signature !== undefined && group.live > 0) take(signature);
      for (const claim of slugsOf.get(group) ?? []) if (live(claim)) take(claim);
      drain();
      if (group.live === 0) continue;
      accepted.add(group);
      if (group.stored === null) counts.set(channelId, (counts.get(channelId) ?? 0) + 1);
      for (const claim of [...(signature === undefined ? [] : [signature]), ...(slugsOf.get(group) ?? [])]) if (live(claim)) won.set(claim.key, claim);
    }

    // In the order they were made, so what a refused row gave back is judged after that row.
    const stands = new Set<Row>();
    const standing = (cause: Cause): boolean => {
      if (cause === null) return true;
      if ('winner' in cause) return live(cause.winner);
      if ('gaveBack' in cause) return stands.has(cause.gaveBack);
      return counts.get(cause.full)! >= FILTER_LANDING_PAGES_PER_CHANNEL_MAX;
    };
    for (const { row, cause } of refused) if (standing(cause)) stands.add(row);
    if (stands.size === refused.length || round === SETTLE_ROUNDS) {
      const holderOf = (key: string): string | undefined => {
        const winner = won.get(key);
        return holding.get(key)?.code ?? (winner !== undefined && live(winner) ? winner.group.code : undefined);
      };
      return nameHolders(claims, signatureOf, holderOf);
    }
    // Two pages can each be refused because of the other: the one that won first, and lost by that, stays out.
    if (stands.size === 0) {
      const lost = refused.flatMap(({ cause }) => (cause !== null && 'winner' in cause ? [cause.winner] : []))[0];
      const out = lost === undefined ? [refused.at(-1)!.row] : lost.row === null ? lost.group.rows : [lost.row];
      const inRound = new Set(refused.map(({ row }) => row));
      for (const row of out) if (inRound.has(row)) stands.add(row);
    }
    for (const { row } of refused) {
      if (stands.has(row)) continue;
      row.refusal = null;
      row.group!.live += 1;
    }
    for (const row of stands) for (const key of storedKeys(row)) held.set(key, held.get(key) ?? { code: row.group!.code, cause: null });
  }
}

/**
 * A row kept out of a mutual refusal can name a value that is free by now, beside one that is not:
 * every refusal names one that is held, and who holds it.
 */
function nameHolders(claims: readonly Claim[], signatureOf: ReadonlyMap<Group, Claim>, holderOf: (key: string) => string | undefined): void {
  const slugOf = new Map(claims.flatMap((claim) => (claim.row === null ? [] : [[claim.row, claim.key] as const])));
  for (const group of new Set(claims.map((claim) => claim.group))) {
    const signature = signatureOf.get(group);
    const filtersHolder = signature === undefined ? undefined : holderOf(signature.key);
    for (const row of group.rows) {
      const code = row.refusal?.code;
      if (code !== 'slug_taken' && code !== 'duplicate_filters') continue;
      const key = slugOf.get(row);
      const slugHolder = key === undefined ? undefined : holderOf(key);
      if (slugHolder !== undefined && (code === 'slug_taken' || filtersHolder === undefined)) {
        row.refusal = { code: 'slug_taken', details: { slug: row.slug, holderCode: slugHolder } };
      } else if (filtersHolder !== undefined) {
        row.refusal = { code: 'duplicate_filters', details: { holderCode: filtersHolder } };
      }
    }
  }
}

/** The values a refused row leaves with its stored page: its slug, and the filter set once no row of the page is left. */
function storedKeys(row: Row): string[] {
  const { group } = row;
  if (group === null || group.stored === null) return [];
  const at = { channelId: group.channel.id, categoryId: group.stored.categoryId };
  return [
    ...(row.stored === null ? [] : [slugKey({ ...at, ...row.stored })]),
    ...(group.live === 0 ? [signatureKey({ ...at, signature: group.stored.filterSignature })] : []),
  ];
}

/** Refuses a row once; the first reason stands. */
function refuse(row: Row, code: FilterLandingPageImportRefusal, details: Record<string, unknown> = {}): boolean {
  if (row.refusal !== null) return false;
  row.refusal = { code, details };
  if (row.group !== null) row.group.live -= 1;
  return true;
}

function refuseGroup(group: Group, code: FilterLandingPageImportRefusal, details: Record<string, unknown> = {}): void {
  for (const row of group.rows) refuse(row, code, details);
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
    settleSharedColumns(group, references);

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

  // --- Slugs, filter sets and the channel's limit, on the state after the file ---------------------
  const slugs: SlugAddress[] = [];
  const signatures: SignatureAddress[] = [];
  const claims: Claim[] = [];
  const kept = new Map<string, string>();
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
        claims.push({ group, row, key: slugKey(address) });
      }
      if (group.signature !== stored?.filterSignature) {
        const address = { ...at, signature: group.signature };
        signatures.push(address);
        claims.push({ group, row: null, key: signatureKey(address) });
      }
    }
    if (stored === null) continue;
    const storedAt = { channelId: stored.salesChannelId, categoryId: stored.categoryId };
    for (const version of stored.versions) if (!moving.has(version)) kept.set(slugKey({ ...storedAt, ...version }), stored.code);
    if (group.live === 0 || group.signature === stored.filterSignature) kept.set(signatureKey({ ...storedAt, signature: stored.filterSignature }), stored.code);
  }
  for (const holder of await store.holdersOfSlugs(slugs)) if (!named.has(holder.pageId)) kept.set(slugKey(holder), holder.code);
  for (const holder of await store.holdersOfSignatures(signatures)) if (!named.has(holder.pageId)) kept.set(signatureKey(holder), holder.code);
  const channelsWithNewPages = new Set([...groups.values()].filter((group) => group.stored === null && group.live > 0).map((group) => group.channel.id));
  settleClaims([...groups.values()], claims, kept, await store.countInChannels([...channelsWithNewPages]));

  // --- What is written -------------------------------------------------------------------------------
  const pages: PlannedPage[] = [];
  const outcomes = new Map<Row, { outcome: PlannedRow['outcome']; listing: PlannedRow['listing']; address: PlannedRow['address'] }>();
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
        address:
          before === null || slugChanged
            ? { channelId: group.channel.id, categoryId: group.categoryId, languageCode: row.languageCode, slug: row.slug, pageId: stored?.id ?? null }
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
      if (row.refusal !== null) return { line: row.line, outcome: 'refused', ...row.refusal, warnings: [], listing: null, address: null };
      return { line: row.line, ...outcomes.get(row)!, warnings: row.offered ? [] : ['language_not_offered_any_more'] };
    }),
  };
}

/** The category, filters, active flag and position of a page, from its rows and what is stored. */
function settleSharedColumns(
  group: Group,
  references: LandingImportReferences,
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
    if (id === undefined && cell !== undefined && !references.catalogReadable) return refuseGroup(group, 'catalog_not_readable');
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
    if (!references.catalogReadable) return refuseGroup(group, 'catalog_not_readable');
    const problem = landingFilterProblems(canonical, references.attributes)[0];
    if (problem?.reason === 'value_missing') return refuseGroup(group, 'unknown_value', { attributeKey: problem.attributeKey, value: problem.value });
    if (problem !== undefined) return refuseGroup(group, 'attribute_not_filterable', { attributeKey: problem.attributeKey });
    group.filters = canonical;
    group.signature = filters.value;
  }
  if (active.value !== undefined) group.isActive = active.value === 'true';
  if (position.value !== undefined) group.position = position.value;
}
