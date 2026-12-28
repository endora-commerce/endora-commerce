import { randomUUID } from 'node:crypto';
import { UniqueConstraintViolationException, type EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  FILTER_LANDING_PAGE_IMPORT_REPORT_ROWS_MAX,
  LANGUAGE_FALLBACK,
  isUuidShape,
  type CatalogAttributeView,
  type CatalogCategoryRecord,
  type FilterLandingPageCsvRow,
  type FilterLandingPageExportFilter,
  type FilterLandingPageImportOptions,
  type FilterLandingPageImportRefusal,
  type FilterLandingPageImportReport,
  type FilterLandingPageImportReportRow,
  type FilterLandingPageImportWarning,
  type FilterLandingPagesChangedEvent,
  type TranslationLanguage,
} from '@endora-commerce/contracts';
import { assertCallerSource, resolveCommandActor, withCallerOptions, type CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { countOutcomes, makeImportFilterLandingPagesCommand } from '../commands/filter-landing-page-import.command.js';
import type { LandingEmptinessQuery, LandingEmptinessReadDeps } from './landing-page-index.js';
import {
  planLandingImport,
  type ImportChannel,
  type LandingImportPlan,
  type LandingImportReferences,
  type PlannedRow,
} from './landing-page-import-plan.js';
import { createLandingImportStore, readExportedVersions } from './landing-page-import-store.js';
import { landingLogicalPath, sameLanguage } from './landing-page-addresses.js';
import { importRedirectShadows, type ImportRowAddress, type LandingRedirectShadowSource } from './landing-redirect-shadows.js';

/** One sentence of this module's bundle, or `null` when the bundle lacks it. */
export type ImportTranslate = (key: string, language: TranslationLanguage, params?: Record<string, string | number>) => Promise<string | null>;

export interface LandingPageImportDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: Pick<CommandBus, 'run'>;
  readonly emit: (event: FilterLandingPagesChangedEvent) => void;
  /** Every channel, by code. */
  readonly channels: () => Promise<ReadonlyArray<ImportChannel & { readonly code: string }>>;
  /** Whether the administrator may read the catalogue; `null` is the system. */
  readonly mayReadCatalog: (adminUserId: string | null) => Promise<boolean>;
  /** The live categories: every one, or those of `ids`. */
  readonly categories: (ids?: readonly string[]) => Promise<ReadonlyArray<Pick<CatalogCategoryRecord, 'id' | 'slug' | 'parentCategoryId'>>>;
  readonly attributes: () => Promise<readonly CatalogAttributeView[]>;
  /** A reader for one run, which may keep what it read of a category. */
  readonly emptiness: () => (query: LandingEmptinessQuery) => Promise<boolean>;
  readonly translate?: ImportTranslate;
  /** Category id → language → path on the channel, for the categories the channel shows. */
  readonly categoryPaths?: (categoryIds: readonly string[], channelId: string) => Promise<ReadonlyMap<string, ReadonlyMap<string, string>>>;
  /** `url_redirects`' rules at an address, for `shadows_redirect`; absent or off, no such warning. */
  readonly redirectShadows?: LandingRedirectShadowSource;
}

/**
 * The emptiness reads of one run: the attributes, each category's products and their channel
 * membership are read once, however many rows name them.
 */
export function readOncePerRun(deps: LandingEmptinessReadDeps): LandingEmptinessReadDeps {
  let attributes: ReturnType<LandingEmptinessReadDeps['attributes']> | undefined;
  const subtrees = new Map<string, Promise<string[]>>();
  /** By the subtree's own array, which is one per category. */
  const members = new Map<readonly string[], Map<string, Promise<string[]>>>();
  const once = <K>(map: Map<K, Promise<string[]>>, key: K, read: () => Promise<string[]>): Promise<string[]> => {
    let known = map.get(key);
    if (known === undefined) {
      known = read();
      map.set(key, known);
    }
    return known;
  };
  return {
    attributes: () => (attributes ??= deps.attributes()),
    productIdsInSubtree: (categoryId) => once(subtrees, categoryId, () => deps.productIdsInSubtree(categoryId)),
    productsInChannel: (channelId, productIds) => {
      const byChannel = members.get(productIds) ?? new Map<string, Promise<string[]>>();
      members.set(productIds, byChannel);
      return once(byChannel, channelId, () => deps.productsInChannel(channelId, productIds));
    },
    listSellable: (query) => deps.listSellable(query),
  };
}

/** How often an import that met a concurrent save is planned again. */
const ATTEMPTS = 3;
/** Emptiness reads in flight at once. */
const EMPTINESS_READS = 4;

/** A row's `shadows_redirect`: the address it gives the page and the rules that start there. */
interface RowShadow {
  readonly path: string;
  readonly rules: ReadonlyArray<{ readonly ruleId: string; readonly applies: 'always' | 'if_not_found' }>;
}

/**
 * The warnings a plan does not know, asked on a dry run only: rows whose listing shows no product,
 * and rows whose new address has a URL redirects rule, by their line.
 */
interface DryRunFindings {
  readonly empty: ReadonlySet<number>;
  readonly shadows: ReadonlyMap<number, RowShadow>;
}
const NOT_ASKED: DryRunFindings = { empty: new Set(), shadows: new Map() };

function warningsOf(row: PlannedRow, found: DryRunFindings): FilterLandingPageImportWarning[] {
  if (row.outcome === 'refused') return row.warnings;
  return [
    ...row.warnings,
    ...(found.empty.has(row.line) ? (['no_matching_products'] as const) : []),
    ...(found.shadows.has(row.line) ? (['shadows_redirect'] as const) : []),
  ];
}

function encodeCursor(channel: string, code: string, language: string): string {
  return Buffer.from(JSON.stringify([channel, code, language]), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): [string, string, string] {
  const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown;
  if (Array.isArray(value) && value.length === 3 && value.every((part) => typeof part === 'string')) return value as [string, string, string];
  throw new TypeError('The export cursor is not one exportRows answered.');
}

/**
 * The landing pages file (`specs/218-filter-landing-pages/contracts/csv-format.md`): the import
 * behind `filterLandingPageCommandPort.importRows` and the export behind
 * `filterLandingPageReadPort.exportRows`.
 */
export class LandingPageImportService {
  constructor(private readonly deps: LandingPageImportDeps) {}

  async importRows(rows: readonly FilterLandingPageCsvRow[], options: FilterLandingPageImportOptions): Promise<FilterLandingPageImportReport> {
    assertCallerSource(options);
    const references = await this.references(rows);
    const planned = await planLandingImport(rows, references, createLandingImportStore(this.deps.emFactory(), { lock: false }));
    // Only the check asks which listings are empty: it is the slow part, and the operator has read it by now.
    if (options.dryRun) {
      const [empty, shadows] = await Promise.all([this.emptyListings(planned), this.redirectShadows(planned)]);
      return this.report(planned, { empty, shadows }, options);
    }
    if (planned.pages.length === 0) return this.report(planned, NOT_ASKED, options);

    const importId = randomUUID();
    const command = withCallerOptions(
      makeImportFilterLandingPagesCommand({
        importId,
        fileName: options.fileName,
        plan: (em) => planLandingImport(rows, references, createLandingImportStore(em, { lock: true })),
        emit: this.deps.emit,
      }),
      options,
    );
    for (let attempt = 1; ; attempt += 1) {
      try {
        const written = await this.deps.commandBus.run(command);
        const report = await this.report(written, NOT_ASKED, options);
        return written.pages.length === 0 ? report : { ...report, importId };
      } catch (error) {
        // An editor's save took a slug, a filter set or a code between the plan and the write. It
        // is committed now, so the next plan sees it and refuses that row by name.
        if (!(error instanceof UniqueConstraintViolationException)) throw error;
        if (attempt === ATTEMPTS) {
          throw new HttpError(409, ERROR_CODES.FILTER_LANDING_PAGE_VERSION_CONFLICT, 'Landing pages were changed while the file was imported. Import it again.');
        }
      }
    }
  }

  async exportRows(
    filter: FilterLandingPageExportFilter,
    cursor: string | null,
    limit: number,
  ): Promise<{ rows: FilterLandingPageCsvRow[]; next: string | null }> {
    const after = cursor === null ? null : decodeCursor(cursor);
    const channels = [...(await this.deps.channels())]
      .filter((channel) => (filter.salesChannelId === undefined || channel.id === filter.salesChannelId) && (after === null || channel.code >= after[0]))
      .sort((a, b) => (a.code < b.code ? -1 : 1));
    const rows: FilterLandingPageCsvRow[] = [];
    for (const channel of channels) {
      const from = after !== null && channel.code === after[0] ? { code: after[1], language: after[2] } : null;
      const wanted = limit + 1 - rows.length;
      const versions = await readExportedVersions(this.deps.emFactory(), channel.id, filter, from, wanted);
      for (const version of versions) {
        rows.push({
          channel: channel.code,
          code: version.code,
          language: version.languageCode,
          category: version.categoryId,
          filters: version.filterSignature,
          active: version.isActive ? 'true' : 'false',
          position: version.position,
          slug: version.slug,
          title: version.title,
          metaDescription: version.metaDescription ?? null,
          heading: version.heading,
        });
      }
      if (rows.length > limit) {
        const last = rows[limit - 1]!;
        return { rows: rows.slice(0, limit), next: encodeCursor(last.channel, last.code, last.language) };
      }
    }
    return { rows, next: null };
  }

  private async references(rows: readonly FilterLandingPageCsvRow[]): Promise<LandingImportReferences> {
    const channels = new Map((await this.deps.channels()).map((channel) => [channel.code, channel]));
    // Without the catalogue permission no category and no attribute is confirmed to exist.
    if (!(await this.deps.mayReadCatalog(resolveCommandActor().actorAdminUserId))) return { catalogReadable: false, channels, categories: new Map(), attributes: [] };
    const cells = [...new Set(rows.flatMap((row) => (row.category === undefined ? [] : [row.category])))];
    return { catalogReadable: true, channels, categories: await this.categoriesByCell(cells), attributes: await this.deps.attributes() };
  }

  /** A category id; else a slug path from the root when the cell has a `/`; else a Global key. */
  private async categoriesByCell(cells: readonly string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const ids = cells.filter(isUuidShape);
    if (ids.length > 0) {
      const live = new Set((await this.deps.categories(ids.map((id) => id.toLowerCase()))).map((category) => category.id));
      for (const id of ids) if (live.has(id.toLowerCase())) out.set(id, id.toLowerCase());
    }
    const keys = cells.filter((cell) => !isUuidShape(cell));
    if (keys.length === 0) return out;
    const tree = await this.deps.categories();
    const byId = new Map(tree.map((category) => [category.id, category]));
    const bySlug = new Map<string, Array<(typeof tree)[number]>>();
    for (const category of tree) bySlug.set(category.slug, [...(bySlug.get(category.slug) ?? []), category]);
    /** The slugs from the top category down, no longer than the path asked for (a parent cycle ends there too). */
    const pathOf = (category: (typeof tree)[number], length: number): string => {
      const path: string[] = [];
      for (let at: typeof category | undefined = category; at !== undefined && path.length <= length; at = at.parentCategoryId === null ? undefined : byId.get(at.parentCategoryId)) {
        path.unshift(at.slug);
      }
      return path.join('/');
    };
    for (const key of keys) {
      const segments = key.split('/').filter((segment) => segment !== '');
      const candidates = bySlug.get(segments.at(-1) ?? '') ?? [];
      const found = key.includes('/') ? candidates.find((category) => pathOf(category, segments.length) === segments.join('/')) : candidates[0];
      if (found !== undefined) out.set(key, found.id);
    }
    return out;
  }

  /**
   * `shadows_redirect` (`contracts/csv-format.md` §3): the accepted rows whose new address — as the
   * plan settled it after the whole file — has a URL redirects rule. One read for the file
   * ({@link importRedirectShadows}); with URL redirects absent nothing is read. A row whose category
   * has no address on the channel gives its page none either, and is not asked about.
   */
  private async redirectShadows(plan: LandingImportPlan): Promise<Map<number, RowShadow>> {
    const out = new Map<number, RowShadow>();
    const source = this.deps.redirectShadows;
    if (source === undefined || this.deps.categoryPaths === undefined || !source.isPresent()) return out;
    const wanted = new Map<string, Set<string>>();
    for (const row of plan.rows) {
      if (row.address === null) continue;
      wanted.set(row.address.channelId, (wanted.get(row.address.channelId) ?? new Set()).add(row.address.categoryId));
    }
    const pathsByChannel = new Map<string, ReadonlyMap<string, ReadonlyMap<string, string>>>();
    for (const [channelId, categoryIds] of wanted) pathsByChannel.set(channelId, await this.deps.categoryPaths([...categoryIds], channelId));
    const addresses: ImportRowAddress[] = [];
    for (const row of plan.rows) {
      if (row.address === null) continue;
      const paths = pathsByChannel.get(row.address.channelId)?.get(row.address.categoryId);
      const categoryPath = paths === undefined ? undefined : [...paths].find(([language]) => sameLanguage(language, row.address!.languageCode))?.[1];
      if (categoryPath === undefined) continue;
      addresses.push({
        line: row.line,
        channelId: row.address.channelId,
        pageId: row.address.pageId,
        languageCode: row.address.languageCode,
        logicalPath: landingLogicalPath(categoryPath, row.address.slug),
      });
    }
    const pathOf = new Map(addresses.map((address) => [address.line, address.logicalPath]));
    for (const [line, rules] of await importRedirectShadows(source, addresses)) {
      out.set(line, { path: pathOf.get(line)!, rules: rules.map(({ ruleId, applies }) => ({ ruleId, applies })) });
    }
    return out;
  }

  /** The rows whose new or changed listing shows no product; each listing is asked about once. */
  private async emptyListings(plan: LandingImportPlan): Promise<ReadonlySet<number>> {
    const listings = new Map<string, { query: LandingEmptinessQuery; lines: number[] }>();
    for (const row of plan.rows) {
      if (row.listing === null) continue;
      const { signature, ...query } = row.listing;
      const key = JSON.stringify([query.channelId, query.categoryId, query.languageCode, signature]);
      const known = listings.get(key);
      if (known === undefined) listings.set(key, { query, lines: [row.line] });
      else known.lines.push(row.line);
    }
    const empty = new Set<number>();
    const hasProducts = this.deps.emptiness();
    const queue = [...listings.values()];
    const read = async (): Promise<void> => {
      for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
        if (!(await hasProducts(next.query))) for (const line of next.lines) empty.add(line);
      }
    };
    await Promise.all(Array.from({ length: EMPTINESS_READS }, read));
    return empty;
  }

  private async report(plan: LandingImportPlan, found: DryRunFindings, options: FilterLandingPageImportOptions): Promise<FilterLandingPageImportReport> {
    const language = options.language ?? LANGUAGE_FALLBACK;
    const rank = (row: PlannedRow): number => (row.outcome === 'refused' ? 0 : warningsOf(row, found).length > 0 ? 1 : row.outcome === 'unchanged' ? 3 : 2);
    const listed = [...plan.rows].sort((a, b) => rank(a) - rank(b) || a.line - b.line).slice(0, FILTER_LANDING_PAGE_IMPORT_REPORT_ROWS_MAX);
    const rows = await Promise.all(
      listed
        .sort((a, b) => a.line - b.line)
        .map(async (row): Promise<FilterLandingPageImportReportRow> => {
          if (row.code !== undefined) {
            const { line, outcome, code, details = {} } = row;
            return { line, outcome, code, details, message: await this.sentence('refusal', code, language, details) };
          }
          const warnings = await Promise.all(
            warningsOf(row, found).map(async (code) => {
              const shadow = code === 'shadows_redirect' ? found.shadows.get(row.line) : undefined;
              if (shadow === undefined) return { code, message: await this.sentence('warning', code, language, {}) };
              const details = { path: shadow.path, rules: shadow.rules };
              const params = { path: shadow.path, ruleIds: shadow.rules.map((rule) => rule.ruleId).join(', ') };
              return { code, message: await this.sentence('warning', code, language, params), details };
            }),
          );
          return { line: row.line, outcome: row.outcome, ...(warnings.length > 0 ? { warnings } : {}) };
        }),
    );
    const left = plan.rows.length - rows.length;
    return {
      ...countOutcomes(plan),
      warned: plan.rows.filter((row) => warningsOf(row, found).length > 0).length,
      rows,
      ...(left > 0 ? { truncated: left } : {}),
    };
  }

  private async sentence(
    kind: 'refusal' | 'warning',
    code: FilterLandingPageImportRefusal | FilterLandingPageImportWarning,
    language: TranslationLanguage,
    details: Readonly<Record<string, unknown>>,
  ): Promise<string> {
    const params = Object.fromEntries(Object.entries(details).map(([key, value]) => [key, typeof value === 'number' ? value : String(value)]));
    return (await this.deps.translate?.(`import.${kind}.${code}`, language, params)) ?? code;
  }
}
