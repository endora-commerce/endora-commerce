import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  storefrontPagePath,
  type AdminFilterLandingPage,
  type AdminFilterLandingPageListItem,
  type AdminFilterLandingPageListQuery,
  type CatalogAttributeView,
  type CatalogCategoryRecord,
  type CatalogSellableProductQuery,
  type CreateFilterLandingPageRequest,
  type FilterableLandingAttributesResponse,
  type FilterLandingPageCategoriesResponse,
  type FilterLandingPageChannelsResponse,
  type FilterLandingPageMatchingProducts,
  type FilterLandingPageState,
  type FilterLandingPageValidateRequest,
  type FilterLandingPageValidateResponse,
  type FilterLandingPageWarning,
  type Pagination,
  type UpdateFilterLandingPageRequest,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import {
  makeCreateFilterLandingPageCommand,
  makeDeleteFilterLandingPageCommand,
  isUnnamedHolderRefusal,
  makeUpdateFilterLandingPageCommand,
} from '../commands/filter-landing-page.commands.js';
import { FilterLandingPage } from '../entities/filter-landing-page.entity.js';
import { FilterLandingPageLanguage } from '../entities/filter-landing-page-language.entity.js';
import { isLandingAttributeValueType, landingAttributeValues, landingFilterProblems } from './landing-page-validity.js';
import { landingProductFilter } from './landing-product-filter.js';
import type { ExistingLandingPage, LandingPageWriter } from './landing-page-writer.js';
import {
  landingRedirectShadows,
  newlyLiveLandingAddresses,
  unacceptedShadows,
  type LandingRedirectShadow,
  type LandingRedirectShadowSource,
  type LandingVersionSlug,
} from './landing-redirect-shadows.js';

/**
 * The admin side of filter landing pages (`specs/218-filter-landing-pages/contracts/admin-api.md`
 * §2): the list with its states, one page, the writes through the Command Bus, the live `validate`
 * and the attribute picker's source. Everything another module owns is read through its port, per
 * call (the deps below are bound to `lazyPort` in the composition root).
 */

/** The channel as this module reads it — `salesChannelResolutionPort`'s cached channel. */
export interface LandingChannel {
  readonly id: string;
  readonly code: string;
  readonly active: boolean;
  readonly languages: readonly string[];
  readonly defaultLanguage: string;
  readonly prefixDefaultLanguage: boolean;
}

/** What this module reads of the catalogue, each a method of a published catalogue port. */
export interface LandingCatalog {
  /** `catalogAttributeReadPort.listAll`. */
  attributes(): Promise<readonly CatalogAttributeView[]>;
  /** `catalogCategoryReadPort.findByIds`, soft-deleted included. */
  categories(ids: readonly string[]): Promise<readonly CatalogCategoryRecord[]>;
  /** `catalogCategoryReadPort.listAll`, live ones only, in the tree's order. */
  allCategories(): Promise<readonly CatalogCategoryRecord[]>;
  /** `catalogCategoryReadPort.reachableStorefrontPaths`: category id → language → logical path. */
  reachablePaths(categoryIds: readonly string[], channelId: string): Promise<Map<string, Map<string, string>>>;
  /** `catalogCategoryReadPort.listProductIdsInSubtree`. */
  productIdsInSubtree(categoryId: string): Promise<string[]>;
  /** `catalogProductFilterPort.countSellable`. */
  countSellable(query: Omit<CatalogSellableProductQuery, 'afterId' | 'limit'>): Promise<number>;
}

export interface LandingChannels {
  /** `salesChannelResolutionPort.listAll`, inactive ones included, ordered by code. */
  listAll(): Promise<readonly (LandingChannel & { readonly name: Readonly<Record<string, string>> })[]>;
  /** The origin of the channel's configured storefront address, `null` where none is configured. */
  storefrontOrigin(channelId: string): Promise<string | null>;
  /** `salesChannelResolutionPort.getById`. */
  getById(id: string): Promise<LandingChannel | null>;
  /** `salesChannelMembershipPort.filterEntityIdsAvailableInChannel(channelId, 'product', ids)`. */
  productsInChannel(channelId: string, productIds: readonly string[]): Promise<string[]>;
}

export interface LandingPageAdminServiceDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: CommandBus;
  readonly writer: LandingPageWriter;
  readonly catalog: LandingCatalog;
  readonly channels: LandingChannels;
  /**
   * `url_redirects`' rules at a new address (T073, research R-10): absent, or absent from the
   * composition, no save asks and `validate` warns nothing of redirects.
   */
  readonly redirectShadows?: LandingRedirectShadowSource;
}

/** What the views of a batch of pages need, read once for the batch. */
interface ViewContext {
  readonly channels: Map<string, LandingChannel | null>;
  readonly categories: Map<string, CatalogCategoryRecord>;
  /** channel id → category id → language → logical path. */
  readonly paths: Map<string, Map<string, Map<string, string>>>;
  /** Of the pages' categories no channel path was found for: those under a deleted or inactive one. */
  readonly switchedOff: ReadonlySet<string>;
  readonly attributes: readonly CatalogAttributeView[];
}

interface PageState {
  readonly state: FilterLandingPageState;
  readonly reasons: string[];
}

const LIST_BATCH = 200;

function notFound(id: string): HttpError {
  return new HttpError(404, ERROR_CODES.FILTER_LANDING_PAGE_NOT_FOUND, 'This landing page does not exist.', { id });
}

function encodeCursor(page: { code: string; id: string }): string {
  return Buffer.from(JSON.stringify([page.code, page.id]), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string | undefined): [string, string] | null {
  if (cursor === undefined || cursor === '') return null;
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown;
    if (Array.isArray(value) && value.length === 2 && typeof value[0] === 'string' && typeof value[1] === 'string') return [value[0], value[1]];
  } catch {
    // fall through
  }
  throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, 'The cursor is not valid.', [{ path: 'cursor', issue: 'invalid' }]);
}

/** The bound `catalog` walks a category's ancestors to. */
const MAX_CATEGORY_DEPTH = 64;

function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (char) => `\\${char}`);
}

function sameLanguage(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

/** A label in `language`: the exact tag, then the primary subtag, then the default. */
function labelIn(labels: Record<string, string> | null | undefined, fallback: string, language: string | undefined): string {
  if (language === undefined || labels === null || labels === undefined) return fallback;
  const entries = Object.entries(labels);
  const exact = entries.find(([tag]) => sameLanguage(tag, language));
  if (exact !== undefined && exact[1] !== '') return exact[1];
  const primary = language.split('-')[0]!.toLowerCase();
  const near = entries.find(([tag]) => tag.split('-')[0]!.toLowerCase() === primary);
  return near !== undefined && near[1] !== '' ? near[1] : fallback;
}

export class LandingPageAdminService {
  constructor(private readonly deps: LandingPageAdminServiceDeps) {}

  // -------------------------------------------------------------------------
  // Reads
  // -------------------------------------------------------------------------

  async list(query: AdminFilterLandingPageListQuery): Promise<{ data: AdminFilterLandingPageListItem[]; pagination: Pagination }> {
    let after = decodeCursor(query.cursor);
    const wanted = query.limit + 1;
    const collected: AdminFilterLandingPageListItem[] = [];
    const lastOf = new Map<AdminFilterLandingPageListItem, { code: string; id: string }>();
    for (;;) {
      const pages = await this.listBatch(query, after, LIST_BATCH);
      if (pages.length === 0) break;
      const versions = await this.versionsOf(pages.map((page) => page.id));
      const context = await this.viewContext(pages);
      for (const page of pages) {
        const view = this.view(page, versions.get(page.id) ?? [], context);
        if (query.state !== undefined && view.state !== query.state) continue;
        if (query.languageMissing !== undefined && !this.missesLanguage(page, view, context, query.languageMissing)) continue;
        const { languages, ...rest } = view;
        const item: AdminFilterLandingPageListItem = {
          ...rest,
          languages: languages.map(({ introContent: _intro, footerContent: _footer, ...language }) => language),
        };
        collected.push(item);
        lastOf.set(item, { code: page.code, id: page.id });
        if (collected.length >= wanted) break;
      }
      if (collected.length >= wanted || pages.length < LIST_BATCH) break;
      const last = pages[pages.length - 1]!;
      after = [last.code, last.id];
    }
    const hasMore = collected.length > query.limit;
    const data = collected.slice(0, query.limit);
    const last = data[data.length - 1];
    return {
      data,
      pagination: { cursor: hasMore && last !== undefined ? encodeCursor(lastOf.get(last)!) : null, hasMore, limit: query.limit },
    };
  }

  async get(id: string): Promise<AdminFilterLandingPage> {
    const page = await this.deps.emFactory().findOne(FilterLandingPage, { id });
    if (page === null) throw notFound(id);
    return this.describe(page);
  }

  /** The value-based filterable attributes, labelled in `language` (`contracts/admin-api.md` §2). */
  async filterableAttributes(language: string | undefined): Promise<FilterableLandingAttributesResponse['data']> {
    const attributes = await this.deps.catalog.attributes();
    return attributes
      .filter((attribute) => attribute.isFilterable && isLandingAttributeValueType(attribute.valueType))
      .map((attribute) => ({
        attributeKey: attribute.key,
        label: labelIn(attribute.label, attribute.labelDefault, language),
        valueType: attribute.valueType as FilterableLandingAttributesResponse['data'][number]['valueType'],
        options:
          attribute.valueType === 'boolean'
            ? landingAttributeValues(attribute).map((value) => ({ value, label: value }))
            : attribute.options.map((option) => ({ value: option.value, label: labelIn(option.label, option.labelDefault, language) })),
      }));
  }

  /**
   * The channels a page may sit on, inactive ones included: a page stays on a channel that was
   * switched off. This module's own read, so the screens need no permission of the channel screens.
   */
  async salesChannels(): Promise<FilterLandingPageChannelsResponse['data']> {
    const channels = await this.deps.channels.listAll();
    return Promise.all(
      channels.map(async (channel) => ({
        id: channel.id,
        code: channel.code,
        name: { ...channel.name },
        languages: [...channel.languages],
        defaultLanguage: channel.defaultLanguage,
        storefrontOrigin: await this.deps.channels.storefrontOrigin(channel.id),
      })),
    );
  }

  /** The categories a page may be built on, inactive ones included; this module's own read, as above. */
  async categories(): Promise<FilterLandingPageCategoriesResponse['data']> {
    const categories = await this.deps.catalog.allCategories();
    return categories.map((category) => ({ id: category.id, parentCategoryId: category.parentCategoryId, name: { ...category.name }, slug: category.slug }));
  }

  // -------------------------------------------------------------------------
  // Writes — one Command each
  // -------------------------------------------------------------------------

  async create(body: CreateFilterLandingPageRequest): Promise<AdminFilterLandingPage> {
    const prepared = await this.deps.writer.prepareCreate(body);
    await this.confirmRedirectShadows(body.salesChannelId, body.categoryId, null, body.languages, body.acceptedRedirectWarnings);
    const result = await this.namingHolder(
      () => this.deps.commandBus.run(makeCreateFilterLandingPageCommand({ prepared })),
      () => this.deps.writer.prepareCreate(body),
    );
    return this.describe(result.page!, result.versions);
  }

  async update(id: string, body: UpdateFilterLandingPageRequest): Promise<AdminFilterLandingPage> {
    const existing = await this.existing(id);
    const prepared = await this.deps.writer.prepareUpdate(existing, body);
    await this.confirmRedirectShadows(existing.salesChannelId, existing.categoryId, existing.id, body.languages, body.acceptedRedirectWarnings);
    const result = await this.namingHolder(
      () => this.deps.commandBus.run(makeUpdateFilterLandingPageCommand({ id, expectedVersion: body.expectedVersion, prepared })),
      () => this.deps.writer.prepareUpdate(existing, body),
    );
    return this.describe(result.page!, result.versions);
  }

  /**
   * FR-031 — the save's confirmation: `428 FILTER_LANDING_PAGE_REDIRECT_CONFIRMATION_REQUIRED` naming
   * every URL redirects rule at an address the save gives the page whose id is not in `accepted`.
   * Asked after the writer's own refusals, before the Command; with URL redirects absent, nothing.
   */
  private async confirmRedirectShadows(
    channelId: string,
    categoryId: string,
    pageId: string | null,
    versions: readonly LandingVersionSlug[],
    accepted: readonly string[],
  ): Promise<void> {
    if (this.deps.redirectShadows === undefined || !this.deps.redirectShadows.isPresent()) return;
    const channel = await this.deps.channels.getById(channelId);
    if (channel === null) return;
    const categoryPaths = (await this.deps.catalog.reachablePaths([categoryId], channel.id)).get(categoryId) ?? null;
    const shadows = unacceptedShadows(await this.redirectShadowsOf(channel, categoryPaths, pageId, versions), accepted);
    if (shadows.length === 0) return;
    throw new HttpError(
      428,
      ERROR_CODES.FILTER_LANDING_PAGE_REDIRECT_CONFIRMATION_REQUIRED,
      'A URL redirects rule starts at an address this save gives the landing page. Check the addresses and confirm to save.',
      { shadows },
    );
  }

  /** The rules at the addresses `versions` give the page that it did not have (`pageId` `null`: a new page). */
  private async redirectShadowsOf(
    channel: LandingChannel,
    categoryPaths: ReadonlyMap<string, string> | null,
    pageId: string | null,
    versions: readonly LandingVersionSlug[],
  ): Promise<LandingRedirectShadow[]> {
    const source = this.deps.redirectShadows;
    if (source === undefined || categoryPaths === null || !source.isPresent()) return [];
    const stored =
      pageId === null ? null : ((await this.versionsOf([pageId])).get(pageId) ?? []).map((version) => ({ languageCode: version.languageCode, slug: version.slug }));
    return landingRedirectShadows(source, channel.id, pageId, newlyLiveLandingAddresses(channel, categoryPaths, versions, stored));
  }

  /**
   * Runs a write; when a unique index refused it because a concurrent save came first, the checks
   * run again — that save is committed now — and throw the refusal naming the page that holds it.
   */
  private async namingHolder<T>(write: () => Promise<T>, recheck: () => Promise<unknown>): Promise<T> {
    try {
      return await write();
    } catch (err) {
      if (isUnnamedHolderRefusal(err)) await recheck();
      throw err;
    }
  }

  async delete(id: string): Promise<void> {
    await this.deps.commandBus.run(makeDeleteFilterLandingPageCommand({ id }));
  }

  // -------------------------------------------------------------------------
  // Validate — writes nothing
  // -------------------------------------------------------------------------

  async validate(body: FilterLandingPageValidateRequest): Promise<FilterLandingPageValidateResponse['data']> {
    const { id, ...input } = body;
    const stored = id === undefined ? null : await this.deps.emFactory().findOne(FilterLandingPage, { id });
    const existing: ExistingLandingPage | null = stored === null ? null : { id: stored.id, salesChannelId: stored.salesChannelId, categoryId: stored.categoryId };
    const { refusals } = await this.deps.writer.check(input, existing);

    const channelId = existing?.salesChannelId ?? input.salesChannelId;
    const categoryId = existing?.categoryId ?? input.categoryId;
    const channel = await this.deps.channels.getById(channelId);
    if (channel === null) return { paths: [], refusals, warnings: [], matchingProducts: null };
    const categoryPaths = (await this.deps.catalog.reachablePaths([categoryId], channel.id)).get(categoryId) ?? null;

    const languages = input.languages
      .map((version) => ({ version, languageCode: channel.languages.find((offered) => sameLanguage(offered, version.languageCode)) }))
      .filter((entry): entry is { version: (typeof input.languages)[number]; languageCode: string } => entry.languageCode !== undefined);

    const paths: Array<{ languageCode: string; path: string }> = [];
    for (const { version, languageCode } of languages) {
      const slug = version.slug.normalize('NFC').toLowerCase();
      const categoryPath = categoryPaths?.get(languageCode);
      if (categoryPath === undefined || refusals.some((refusal) => refusal.code === ERROR_CODES.FILTER_LANDING_PAGE_SLUG_INVALID && refusal.details['languageCode'] === languageCode)) continue;
      paths.push({ languageCode, path: storefrontPagePath({ path: `${categoryPath}/${encodeURIComponent(slug)}`, languageCode, channel }) });
    }

    if (categoryPaths === null) return { paths, refusals, warnings: [], matchingProducts: null };
    // Nothing to count: no language of the request is one the channel offers. The subtree is the
    // dearest read here, so it is not taken for an answer that would carry no count.
    if (languages.length === 0) return { paths, refusals, warnings: [], matchingProducts: [] };

    // One request, every language: the subtree and its channel membership are read once, and each
    // language costs one filtered and one category-wide count (research R-11).
    const attributes = await this.deps.catalog.attributes();
    const filters = landingProductFilter(
      input.filters.map((filter) => ({ attributeKey: filter.attributeKey, values: [...new Set(filter.values)] })),
      attributes,
    );
    const subtree = await this.deps.catalog.productIdsInSubtree(categoryId);
    const productIds = subtree.length === 0 ? [] : await this.deps.channels.productsInChannel(channel.id, subtree);
    const matchingProducts: FilterLandingPageMatchingProducts[] = [];
    const warnings: FilterLandingPageWarning[] = (await this.redirectShadowsOf(channel, categoryPaths, existing?.id ?? null, input.languages)).map((shadow) => ({
      code: 'LANDING_ADDRESS_SHADOWS_REDIRECT',
      languageCode: shadow.languageCode,
      ruleId: shadow.ruleId,
      applies: shadow.applies,
    }));
    for (const { languageCode } of languages) {
      const scope = { channelId: channel.id, languageTag: languageCode };
      const [count, categoryCount] =
        productIds.length === 0
          ? [0, 0]
          : await Promise.all([
              this.deps.catalog.countSellable({ productIds, filter: filters, scope }),
              this.deps.catalog.countSellable({ productIds, filter: { kind: 'all' }, scope }),
            ]);
      matchingProducts.push({ languageCode, count, categoryCount, approximate: true });
      if (count === 0) warnings.push({ code: 'LANDING_NO_MATCHING_PRODUCTS', languageCode });
      else if (count === categoryCount) warnings.push({ code: 'LANDING_DUPLICATES_CATEGORY', languageCode });
    }
    return { paths, refusals, warnings, matchingProducts };
  }

  // -------------------------------------------------------------------------
  // Views
  // -------------------------------------------------------------------------

  private async existing(id: string): Promise<ExistingLandingPage> {
    const page = await this.deps.emFactory().findOne(FilterLandingPage, { id });
    if (page === null) throw notFound(id);
    return { id: page.id, salesChannelId: page.salesChannelId, categoryId: page.categoryId };
  }

  private async describe(page: FilterLandingPage, versions?: readonly FilterLandingPageLanguage[]): Promise<AdminFilterLandingPage> {
    const rows = versions ?? (await this.versionsOf([page.id], { documents: true })).get(page.id) ?? [];
    return this.view(page, rows.filter((row) => row !== undefined), await this.viewContext([page]));
  }

  /** The versions of `pageIds`; their Page Builder documents only when asked for. */
  private async versionsOf(pageIds: readonly string[], options: { documents?: boolean } = {}): Promise<Map<string, FilterLandingPageLanguage[]>> {
    const byPage = new Map<string, FilterLandingPageLanguage[]>();
    if (pageIds.length === 0) return byPage;
    const rows = await this.deps.emFactory().find(FilterLandingPageLanguage, { filterLandingPageId: { $in: [...pageIds] } }, {
      orderBy: { languageCode: 'asc' },
      ...(options.documents === true ? { populate: ['introContent', 'footerContent'] as const } : {}),
    });
    for (const row of rows) {
      const list = byPage.get(row.filterLandingPageId) ?? [];
      list.push(row);
      byPage.set(row.filterLandingPageId, list);
    }
    return byPage;
  }

  private async viewContext(pages: readonly FilterLandingPage[]): Promise<ViewContext> {
    const channels = new Map<string, LandingChannel | null>();
    for (const channelId of new Set(pages.map((page) => page.salesChannelId))) channels.set(channelId, await this.deps.channels.getById(channelId));
    const categoryIds = [...new Set(pages.map((page) => page.categoryId))];
    const categories = new Map((await this.deps.catalog.categories(categoryIds)).map((category) => [category.id, category]));
    const paths = new Map<string, Map<string, Map<string, string>>>();
    for (const [channelId, channel] of channels) {
      if (channel === null) continue;
      const ids = [...new Set(pages.filter((page) => page.salesChannelId === channelId).map((page) => page.categoryId))];
      paths.set(channelId, await this.deps.catalog.reachablePaths(ids, channelId));
    }
    // What catalog answers no path for on a channel: the page's own category may be fine and a parent not.
    const unserved = pages.filter((page) => paths.has(page.salesChannelId) && !paths.get(page.salesChannelId)!.has(page.categoryId)).map((page) => page.categoryId);
    return { channels, categories, paths, switchedOff: await this.underUnavailableParent(new Set(unserved), categories), attributes: await this.deps.catalog.attributes() };
  }

  /**
   * Which of these live, active categories have a deleted or inactive ancestor. The others are
   * reachable, so a channel that does not serve them hides them by its category assignments (issue
   * #2680). One read per level of the tree, and none while every page's category is served.
   */
  private async underUnavailableParent(ids: ReadonlySet<string>, categories: ReadonlyMap<string, CatalogCategoryRecord>): Promise<Set<string>> {
    const found = new Set<string>();
    let level = new Map([...ids].flatMap((id) => {
      const parentId = categories.get(id)?.parentCategoryId ?? null;
      return parentId === null ? [] : [[id, parentId] as const];
    }));
    for (let depth = 0; level.size > 0 && depth < MAX_CATEGORY_DEPTH; depth += 1) {
      const parents = new Map((await this.deps.catalog.categories([...new Set(level.values())])).map((parent) => [parent.id, parent]));
      const next = new Map<string, string>();
      for (const [id, parentId] of level) {
        const parent = parents.get(parentId);
        if (parent === undefined || parent.deletedAt !== null || !parent.isActive) found.add(id);
        else if (parent.parentCategoryId !== null) next.set(id, parent.parentCategoryId);
      }
      level = next;
    }
    // Deeper than any real tree: a parent cycle, which no root reaches.
    for (const id of level.keys()) found.add(id);
    return found;
  }

  private state(page: FilterLandingPage, context: ViewContext): PageState {
    const channel = context.channels.get(page.salesChannelId) ?? null;
    if (channel === null || !channel.active) return { state: 'channel_unavailable', reasons: [channel === null ? 'deleted' : 'inactive'] };
    const reachable = context.paths.get(channel.id)?.has(page.categoryId) === true;
    if (!reachable) {
      const category = context.categories.get(page.categoryId);
      const reason = category === undefined || category.deletedAt !== null ? 'deleted' : !category.isActive ? 'inactive' : context.switchedOff.has(category.id) ? 'unreachable' : 'not_assigned';
      return { state: 'category_unavailable', reasons: [reason] };
    }
    const problems = landingFilterProblems(page.filters, context.attributes);
    if (problems.length > 0) return { state: 'needs_attention', reasons: [...new Set(problems.map((problem) => problem.reason))] };
    if (!page.isActive) return { state: 'inactive', reasons: ['inactive'] };
    return { state: 'ok', reasons: [] };
  }

  private view(page: FilterLandingPage, versions: readonly FilterLandingPageLanguage[], context: ViewContext): AdminFilterLandingPage {
    const { state, reasons } = this.state(page, context);
    const channel = context.channels.get(page.salesChannelId) ?? null;
    const categoryPaths = context.paths.get(page.salesChannelId)?.get(page.categoryId);
    return {
      id: page.id,
      salesChannelId: page.salesChannelId,
      categoryId: page.categoryId,
      code: page.code,
      filters: page.filters,
      signature: page.filterSignature,
      isActive: page.isActive,
      position: page.position,
      version: page.version,
      state,
      stateReasons: reasons,
      languages: versions.map((version) => {
        const offered = channel?.languages.find((language) => sameLanguage(language, version.languageCode));
        const categoryPath = offered === undefined ? undefined : categoryPaths?.get(offered);
        const servable = state === 'ok' && channel !== null && offered !== undefined && categoryPath !== undefined;
        return {
          languageCode: version.languageCode,
          slug: version.slug,
          title: version.title,
          metaDescription: version.metaDescription ?? null,
          heading: version.heading,
          introContent: version.introContent ?? null,
          footerContent: version.footerContent ?? null,
          path: servable ? storefrontPagePath({ path: `${categoryPath}/${encodeURIComponent(version.slug)}`, languageCode: offered!, channel: channel! }) : null,
          servable,
          contentChangedAt: version.contentChangedAt.toISOString(),
        };
      }),
      createdAt: page.createdAt.toISOString(),
      updatedAt: page.updatedAt.toISOString(),
    };
  }

  /** The page's channel offers `language` and the page has no version in it. */
  private missesLanguage(page: FilterLandingPage, view: AdminFilterLandingPage, context: ViewContext, language: string): boolean {
    const channel = context.channels.get(page.salesChannelId) ?? null;
    if (channel === null || !channel.languages.some((offered) => sameLanguage(offered, language))) return false;
    return !view.languages.some((version) => sameLanguage(version.languageCode, language));
  }

  private async listBatch(query: AdminFilterLandingPageListQuery, after: [string, string] | null, size: number): Promise<FilterLandingPage[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (query.salesChannelId !== undefined) {
      where.push(`p."sales_channel_id" = ?`);
      params.push(query.salesChannelId);
    }
    if (query.categoryId !== undefined) {
      where.push(`p."category_id" = ?`);
      params.push(query.categoryId);
    }
    if (query.isActive !== undefined) {
      where.push(`p."is_active" = ?`);
      params.push(query.isActive);
    }
    if (query.q !== undefined) {
      const pattern = `%${escapeLike(query.q)}%`;
      where.push(`(p."code" ilike ? or exists (select 1 from "filter_landing_page_languages" l
                     where l."filter_landing_page_id" = p."id" and (l."heading" ilike ? or l."slug" ilike ?)))`);
      params.push(pattern, pattern, pattern);
    }
    if (after !== null) {
      where.push(`(p."code" collate "C", p."id") > (?::text collate "C", ?::uuid)`);
      params.push(after[0], after[1]);
    }
    const rows = await this.deps
      .emFactory()
      .getConnection()
      .execute<Array<{ id: string }>>(
        `select p."id" from "filter_landing_pages" p ${where.length === 0 ? '' : `where ${where.join(' and ')}`}
          order by p."code" collate "C", p."id" limit ?`,
        [...params, size],
      );
    if (rows.length === 0) return [];
    const pages = await this.deps.emFactory().find(FilterLandingPage, { id: { $in: rows.map((row) => row.id) } });
    const byId = new Map(pages.map((page) => [page.id, page]));
    return rows.map((row) => byId.get(row.id)).filter((page): page is FilterLandingPage => page !== undefined);
  }
}
