import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  SEO_DESCRIPTION_DISPLAY_LENGTH,
  SEO_TITLE_DISPLAY_LENGTH,
  channelLanguageNamed,
  channelUrlLanguages,
  formatSeoCanonicalOverride,
  cmsLocalizedPage,
  requestScopeLanguage,
  resolveScoped,
  toScopeChannel,
} from '@endora-commerce/contracts';
import type {
  SeoCanonicalInvalidDetails,
  SeoCanonicalOverride,
  SeoDirectiveStatus,
  SeoPageRobotsToken,
} from '@endora-commerce/contracts';
import type { ScopeRef, ScopedFieldView, ScopedRow } from '@endora-commerce/contracts';
import type {
  CatalogProductAvailabilityPort,
  CatalogCategoryReadPort,
  CatalogCategoryRecord,
  CatalogProductReadPort,
  CatalogProductRecord,
  CmsPageReadPort,
  CmsPageRecord,
  ResolvedMeta,
  SeoEntityType,
  SeoProductDirectiveField,
  SeoProductDirectivesScoped,
  SeoProductMetaField,
  SeoProductMetaPort,
  SeoProductMetaSource,
  SeoProductMetaValues,
  StorefrontSeoMeta,
  StorefrontSeoMetaEntityType,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import { SeoMetaOverride } from '../entities/seo-meta-override.entity.js';
import {
  makeDeleteSeoMetaOverrideCommand,
  makeUpsertSeoMetaOverrideCommand,
  seoMetaOverrideWhere,
  storedCanonicalOverride,
  type AnnounceSeoPageDirectives,
  type SeoMetaOverrideAddress,
  type SeoMetaOverrideFields,
} from '../commands/seo-meta-override.commands.js';
import { readCanonicalCell } from './canonical-cell.js';
import type { DirectiveChannel, PageDirectiveResolver } from './page-directive-resolver.service.js';

/**
 * `specs/220-page-robots-canonical/` — what the override routes need for the robots directive and
 * the canonical override: where a change is announced, the resolver that reports an override's
 * state, and the active channels it is reported on.
 */
export interface SeoMetaDirectivesDeps {
  readonly announce: AnnounceSeoPageDirectives;
  readonly resolver: Pick<PageDirectiveResolver, 'statusWhereServed'>;
  readonly activeChannels: () => Promise<DirectiveChannel[]>;
}

/** The directive members of an override write: the robots token and the canonical as its §1 cell. */
export interface SeoMetaDirectiveWrite {
  readonly robots?: SeoPageRobotsToken | null;
  readonly canonical?: string | null;
}

/** A category's or CMS page's directives at the row's language, as the admin `GET` reports them. */
export interface SeoMetaDirectivesView {
  readonly robots: SeoPageRobotsToken | null;
  readonly canonical: string | null;
  readonly status: SeoDirectiveStatus[];
}

/** The row's canonical override as its §1 cell, or `null` when it inherits. */
export function canonicalCellOf(row: SeoMetaOverride | null): string | null {
  const stored = row === null ? null : storedCanonicalOverride(row);
  return stored === null ? null : formatSeoCanonicalOverride(stored);
}

function canonicalInvalid(reason: SeoCanonicalInvalidDetails['reason'], message: string): HttpError {
  return new HttpError(422, ERROR_CODES.SEO_CANONICAL_INVALID, message, { reason } satisfies SeoCanonicalInvalidDetails);
}

/**
 * MetaTagResolverService (T235 / FR-101; feature 163, R13).
 *
 * Resolution order, per field:
 *   1. the override row at the request's scope — for a product read at a sales
 *      channel and language, channel × language → channel → language;
 *   2. otherwise the rule derived from the entity (Product name + description,
 *      Category name, etc.).
 *
 * There is no cross-language fallback: an override of one language never answers
 * for another. A request naming neither a channel nor a locale is the `en-US`
 * language row, as before feature 163.
 *
 * Writes run as Commands (`seo_meta_override.upsert` / `.delete`) through the
 * Command Bus — one audit entry per request with the full row before and after
 * (Constitution XIII, analyze C1).
 *
 * The three rule sources arrive over their owners' published read ports
 * (feature 075, Phase C) rather than out of `catalog`'s and `cms`' tables.
 * Both edges fail closed, which is the answer a meta tag should get: the tags
 * describe a page a customer can reach, and a switched-off `catalog` or `cms`
 * means there is no such page to describe.
 */

const FALLBACK_LOCALE = 'en-US';
/** Spec 216 — the displayed lengths the products import warns above, shared with the trim here. */
const TITLE_MAX = SEO_TITLE_DISPLAY_LENGTH;
const DESCRIPTION_MAX = SEO_DESCRIPTION_DISPLAY_LENGTH;

const FIELDS: readonly SeoProductMetaField[] = ['title', 'description', 'ogTitle', 'ogDescription', 'ogImageUrl'];

export interface RuleBuilderInput {
  product?: CatalogProductRecord;
  /** The product's effective texts at the request's scope; absent = its Global texts. */
  texts?: { name: string; description: string | null };
  category?: CatalogCategoryRecord;
  cmsPage?: CmsPageRecord;
}

/** What a request names: a channel, a locale, both, or neither (= `en-US`). */
export interface SeoMetaScopeRequest {
  entityType: SeoEntityType;
  entityId: string;
  channelId?: string | null | undefined;
  locale?: string | null | undefined;
}

function sameLanguage(a: string | null, b: string): boolean {
  return a !== null && a.toLowerCase() === b.toLowerCase();
}

/**
 * The address a request names (feature 174, `data-model.md` §8). A **product** sits at three
 * levels: Global (neither half), Channel (a channel) and Channel × language (both); a
 * Language-only product address does not exist any more (FR-010) and is refused
 * `422 SCOPE_INVALID`. A category or CMS page keeps its language rows, and naming neither half
 * keeps their old meaning, the `en-US` language row; a channel is a product's alone
 * (`422 VALIDATION_FAILED`).
 */
export function seoMetaAddress(request: SeoMetaScopeRequest): SeoMetaOverrideAddress {
  const channelId = request.channelId ?? null;
  const locale = request.locale ?? null;
  if (channelId !== null && request.entityType !== 'product') {
    throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'Only a product takes a sales channel scope.', {
      field: 'channelId',
    });
  }
  if (request.entityType === 'product') {
    if (channelId === null && locale !== null) {
      throw new HttpError(422, ERROR_CODES.SCOPE_INVALID, 'A product has no language-only scope; name a sales channel.', {
        languageCode: locale,
        reason: 'language_without_channel',
      });
    }
    return { entityType: 'product', entityId: request.entityId, channelId, locale };
  }
  return {
    entityType: request.entityType,
    entityId: request.entityId,
    channelId,
    locale: locale === null ? FALLBACK_LOCALE : locale,
  };
}

/**
 * The override rows that apply at (channel, language), most specific first.
 *
 * - A channel names a product read: channel × language → channel → Global. A Language-only row
 *   is never read there (feature 174, FR-010).
 * - No channel and a language is a category or CMS page read (`seoMetaAddress` gives them their
 *   language, `en-US` when none is named), whose rows always carry one: the row at that language,
 *   then a row with neither half. Issue #2687 — this step was missing from feature 174 to the fix,
 *   so every category and CMS page override was walked past. A product never arrives here: its
 *   addresses with no channel name no language either (`seoMetaAddress` refuses the pair).
 */
function scopeChain(
  rows: readonly SeoMetaOverride[],
  channelId: string | null,
  languageCode: string | null,
): Array<{ row: SeoMetaOverride; source: Exclude<SeoProductMetaSource, 'derived'> }> {
  const chain: Array<{ row: SeoMetaOverride; source: Exclude<SeoProductMetaSource, 'derived'> }> = [];
  if (channelId !== null) {
    if (languageCode !== null) {
      const cxl = rows.find((r) => r.salesChannelId === channelId && sameLanguage(r.locale ?? null, languageCode));
      if (cxl) chain.push({ row: cxl, source: 'set' });
    }
    const c = rows.find((r) => r.salesChannelId === channelId && (r.locale ?? null) === null);
    if (c) chain.push({ row: c, source: languageCode === null ? 'set' : 'inherited_channel' });
  } else if (languageCode !== null) {
    const l = rows.find((r) => (r.salesChannelId ?? null) === null && sameLanguage(r.locale ?? null, languageCode));
    if (l) chain.push({ row: l, source: 'set' });
  }
  // Feature 174 (FR-010) — the Global row; for a product never a Language-only one.
  const g = rows.find((r) => (r.salesChannelId ?? null) === null && (r.locale ?? null) === null);
  const specific = channelId !== null || languageCode !== null;
  if (g) chain.push({ row: g, source: specific ? 'inherited_global' : 'set' });
  return chain;
}

/**
 * Each field from the most specific row that holds it, else the fallback (FR-075). A row holding
 * `''` — a deliberately empty override — stops the walk like any own value, and the field takes the
 * derived fallback, its source `set_empty` (feature 174, owner round 6): an operator who empties
 * the SEO title gets the product-name title, never a blank `<title>`.
 */
export function walkSeoScopes(
  rows: readonly SeoMetaOverride[],
  channelId: string | null,
  languageCode: string | null,
  fallback: SeoProductMetaValues,
): SeoProductMetaValues & { sources: Record<SeoProductMetaField, SeoProductMetaSource> } {
  const chain = scopeChain(rows, channelId, languageCode);
  const values = { ...fallback };
  const sources = {} as Record<SeoProductMetaField, SeoProductMetaSource>;
  for (const field of FIELDS) {
    const hit = chain.find(({ row }) => row[field] != null);
    if (hit === undefined) {
      sources[field] = 'derived';
    } else if (hit.row[field] === '') {
      sources[field] = 'set_empty';
    } else {
      sources[field] = hit.source;
      (values as Record<SeoProductMetaField, string | null>)[field] = hit.row[field] ?? null;
    }
  }
  return { ...values, sources };
}

export class MetaTagResolverService implements SeoProductMetaPort {
  constructor(
    private readonly emFactory: () => EntityManager,
    /** Every override write is a Command on the bus (Constitution XIII). */
    private readonly commandBus: CommandBus,
    /** The three rows a rule is derived from, asked of the modules that own them. */
    private readonly catalogProducts: CatalogProductReadPort,
    private readonly catalogCategories: CatalogCategoryReadPort,
    private readonly cmsPages: CmsPageReadPort,
    /** A product's channels and their languages, for the FR-014 check of a scoped write. */
    private readonly membership: Pick<SalesChannelMembershipPort, 'listChannelsForEntity'>,
    /**
     * Feature 174 (`contracts/readers.md` §1) — the product's effective name and description at
     * (C, L), which the derived metadata there is built from.
     */
    private readonly productTexts: Pick<CatalogProductAvailabilityPort, 'effectiveTexts'>,
    /**
     * Whether a module is present (both axes, Constitution XVII). Asked of a page's owner before
     * that owner's port — of `cms` on every path, of `catalog` on the storefront read — so an
     * absent owner is a `404`, never a `503` from its proxy. Absent in a hand-built service: everything is present.
     */
    private readonly isModulePresent: (moduleId: string) => boolean = () => true,
    /** Feature 220 — absent in a hand-built service: directives are written but neither announced nor reported. */
    private readonly directives?: SeoMetaDirectivesDeps,
  ) {}

  async resolve(input: SeoMetaScopeRequest): Promise<ResolvedMeta> {
    return (await this.resolveWithSources(input)).resolved;
  }

  /**
   * {@link resolve} plus, per field, the scope its value comes from — what the admin
   * meta editor shows beside each resolved value (feature 163, T126).
   */
  async resolveWithSources(
    input: SeoMetaScopeRequest,
  ): Promise<{ resolved: ResolvedMeta; sources: Record<SeoProductMetaField, SeoProductMetaSource> }> {
    const address = seoMetaAddress(input);
    const locale = address.locale ?? FALLBACK_LOCALE;
    const ruleSource = await this.loadRuleSource(input.entityType, input.entityId);
    if (ruleSource.product && address.channelId !== null) {
      // Feature 174 — the derived values at a Channel or Channel × language scope come from the
      // product's effective texts there (C×L → C → G), not from its Global texts.
      const texts = await this.productTexts.effectiveTexts([ruleSource.product.id], {
        channelId: address.channelId,
        languageCode: address.locale,
      });
      const effective = texts.get(ruleSource.product.id);
      if (effective) ruleSource.texts = effective;
    }
    const rule = buildRuleMeta(input.entityType, ruleSource, locale);
    const rows = await this.emFactory().find(SeoMetaOverride, {
      entityType: input.entityType,
      entityId: input.entityId,
    });
    // A product walks from its own address (G, C or C×L); a category or CMS page has no channel.
    const walkLanguage = input.entityType === 'product' ? address.locale : locale;
    const walked = walkSeoScopes(rows, address.channelId, walkLanguage, {
      title: rule.title,
      description: rule.description,
      ogTitle: rule.openGraph.title,
      ogDescription: rule.openGraph.description,
      ogImageUrl: rule.openGraph.image,
    });
    return {
      resolved: {
        title: walked.title,
        description: walked.description,
        openGraph: { title: walked.ogTitle, description: walked.ogDescription, image: walked.ogImageUrl },
        source: FIELDS.some((field) => walked.sources[field] !== 'derived') ? 'override' : 'rule',
        locale,
      },
      sources: walked.sources,
    };
  }

  /**
   * Issue #2688 — the overrides in force for a category or CMS page, for the storefront's page
   * head on the request's sales channel: each field from the same walk {@link resolveWithSources}
   * makes, or `null` where its source is `derived` or `set_empty` — the page then keeps the value
   * it derives itself. So every non-`null` field is the admin editor's resolved value there.
   *
   * The language is `language` when the request names one — matched against the channel's
   * languages, exactly then by base language, and a `404` when the channel does not serve it —
   * else `acceptLanguage` matched the same way, else the channel's default.
   *
   * Only a page a shopper can open on that channel is described (PR #2710 review, Constitution
   * XII); anything else is `404`, as is a product (its metadata reaches its page inside
   * `catalog`'s product read), and so is a page whose owner module is not present.
   */
  async storefrontOverrides(input: {
    entityType: StorefrontSeoMetaEntityType;
    entityId: string;
    channel: { id: string; languages?: readonly string[] | undefined; defaultLanguage: string };
    language?: string | undefined;
    acceptLanguage?: string | readonly string[] | undefined;
  }): Promise<StorefrontSeoMeta> {
    const { entityType, entityId, channel } = input;
    const languageCode =
      input.language !== undefined
        ? channelLanguageNamed(channel, input.language)
        : requestScopeLanguage(channel, input.acceptLanguage);
    if (languageCode === undefined) {
      throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Language ${input.language} is not served on this channel.`);
    }
    if (entityType === 'category') await this.#assertStorefrontCategory(entityId);
    else await this.#assertStorefrontCmsPage(entityId, channel.id, languageCode);

    const rows = await this.emFactory().find(SeoMetaOverride, { entityType, entityId, salesChannelId: null });
    const none = { title: '', description: '', ogTitle: '', ogDescription: '', ogImageUrl: null };
    const walked = walkSeoScopes(rows, null, languageCode, none);
    const own = (field: SeoProductMetaField): string | null => {
      const from = walked.sources[field];
      return from === 'derived' || from === 'set_empty' ? null : walked[field];
    };
    return {
      entityType,
      entityId,
      language: languageCode,
      title: own('title'),
      description: own('description'),
      ogTitle: own('ogTitle'),
      ogDescription: own('ogDescription'),
      ogImageUrl: own('ogImageUrl'),
    };
  }

  /**
   * A category the storefront opens: it and every ancestor up to a root live and active — the walk
   * `CatalogQueryService.getCategoryPageContent` makes for the category page itself, here over
   * `CatalogCategoryReadPort.ancestorsOf` (the category first, nearest ancestor next; bounded, and
   * cut short at a missing row, which then never reaches a root).
   */
  async #assertStorefrontCategory(entityId: string): Promise<void> {
    const notFound = () => new HttpError(404, ERROR_CODES.NOT_FOUND, `Category ${entityId} not found.`);
    if (!this.isModulePresent('catalog')) throw notFound();
    const chain = await this.catalogCategories.ancestorsOf(entityId);
    if (chain.length === 0 || chain[0]?.id !== entityId) throw notFound();
    if (chain.some((category) => !category.isActive || category.deletedAt !== null)) throw notFound();
    if (chain[chain.length - 1]?.parentCategoryId !== null) throw notFound();
  }

  /**
   * A CMS page the storefront opens on `salesChannelId`: published, active and served on that
   * channel — `CmsPageReadPort.findStorefrontLinks`, the read the megamenu's page links take,
   * answers only pages the channel serves. Not its declared languages: the storefront serves a
   * page in the request's language whether or not it declares it (`servableLanguages` in `cms`).
   */
  async #assertStorefrontCmsPage(entityId: string, salesChannelId: string, languageCode: string): Promise<void> {
    const notFound = () => new HttpError(404, ERROR_CODES.NOT_FOUND, `CMS page ${entityId} not found.`);
    if (!this.isModulePresent('cms')) throw notFound();
    const page = await this.cmsPages.findById(entityId);
    if (!page || page.status !== 'published' || !page.active) throw notFound();
    const links = await this.cmsPages.findStorefrontLinks([entityId], { salesChannelId, language: languageCode });
    if (!links.some((link) => link.id === entityId)) throw notFound();
  }

  /** The row at exactly the requested address, or `null`. */
  async getOverride(input: SeoMetaScopeRequest): Promise<SeoMetaOverride | null> {
    this.#assertPageOwner(input);
    return this.emFactory().findOne(SeoMetaOverride, seoMetaOverrideWhere(seoMetaAddress(input)));
  }

  /** The languages of the page's language rows, sorted; a channel's rows are not among them. */
  async overrideLanguages(input: Pick<SeoMetaScopeRequest, 'entityType' | 'entityId'>): Promise<string[]> {
    this.#assertPageOwner(input);
    const rows = await this.emFactory().find(
      SeoMetaOverride,
      { entityType: input.entityType, entityId: input.entityId, salesChannelId: null, locale: { $ne: null } },
      { fields: ['locale'] },
    );
    return rows.flatMap((row) => (row.locale ? [row.locale] : [])).sort();
  }

  async upsertOverride(
    input: SeoMetaScopeRequest & Omit<SeoMetaOverrideFields, 'robots' | 'canonical'> & SeoMetaDirectiveWrite,
  ): Promise<SeoMetaOverride> {
    const address = seoMetaAddress(input);
    // Validate the entity actually exists so an admin typo doesn't write a
    // dangling row.
    await this.loadRuleSource(input.entityType, input.entityId);
    const scoped = await this.#checkScope(address);
    const canonical = input.canonical === undefined ? undefined : await this.#checkCanonical(input, input.canonical);
    const existing = await this.emFactory().findOne(SeoMetaOverride, seoMetaOverrideWhere(scoped));
    return this.commandBus.run(
      makeUpsertSeoMetaOverrideCommand({
        address: scoped,
        existingId: existing?.id ?? null,
        fields: {
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.ogTitle !== undefined ? { ogTitle: input.ogTitle } : {}),
          ...(input.ogDescription !== undefined ? { ogDescription: input.ogDescription } : {}),
          ...(input.ogImageUrl !== undefined ? { ogImageUrl: input.ogImageUrl } : {}),
          ...(input.robots !== undefined ? { robots: input.robots } : {}),
          ...(canonical !== undefined ? { canonical } : {}),
        },
        ...(this.directives ? { announce: this.directives.announce } : {}),
      }),
    );
  }

  /**
   * Feature 220 (`contracts/directives-api.md` §1, §2) — a canonical cell as a write accepts it: a
   * §1 problem, an identity target that is the page itself, or one that does not exist is
   * `422 SEO_CANONICAL_INVALID`. Whether the target is reachable is reported by the status, never
   * refused. A CMS page target does not exist while `cms` is off.
   */
  async #checkCanonical(page: Pick<SeoMetaScopeRequest, 'entityType' | 'entityId'>, cell: string | null): Promise<SeoCanonicalOverride | null> {
    if (cell === null) return null;
    const read = readCanonicalCell(page, cell);
    if (!read.ok) {
      throw canonicalInvalid(
        read.reason,
        read.reason === 'target_self'
          ? 'A page cannot name itself as its canonical page; choose "this page".'
          : 'The canonical override is not a valid storefront path or page.',
      );
    }
    const value = read.value;
    if (value.kind === 'entity' && !(await this.canonicalTargetExists(value))) throw canonicalInvalid('target_missing', 'The canonical page does not exist.');
    return value;
  }

  /**
   * Feature 220 — whether an identity canonical target exists, through its owner's read port: a live
   * product or category, or a CMS page while `cms` is present. Shared by the category / CMS page
   * write above and the product write port (`directives-api.md` §3).
   */
  async canonicalTargetExists(target: { entityType: SeoEntityType; entityId: string }): Promise<boolean> {
    if (target.entityType === 'product') return (await this.catalogProducts.findById(target.entityId, { liveOnly: true })) !== null;
    if (target.entityType === 'category') return (await this.catalogCategories.findById(target.entityId, { liveOnly: true })) !== null;
    return this.isModulePresent('cms') && (await this.cmsPages.findById(target.entityId)) !== null;
  }

  /**
   * Feature 220 (`contracts/directives-api.md` §2) — a category's or CMS page's directives at the
   * row's language: the stored robots token and canonical cell, and the override's state on every
   * active channel that serves the page in that language. `null` without the directive dependencies.
   */
  async directivesFor(input: SeoMetaScopeRequest): Promise<SeoMetaDirectivesView | null> {
    if (!this.directives || input.entityType === 'product') return null;
    const address = seoMetaAddress(input);
    const language = address.locale ?? FALLBACK_LOCALE;
    const row = await this.getOverride(input);
    const page = { entityType: input.entityType, entityId: input.entityId };
    const status: SeoDirectiveStatus[] = [];
    // One evaluation per active channel: it answers whether the channel serves the page as well.
    for (const channel of await this.directives.activeChannels()) {
      status.push(...(await this.directives.resolver.statusWhereServed(page, channel, [language])));
    }
    return { robots: row?.robots ?? null, canonical: canonicalCellOf(row), status };
  }

  /**
   * Removes the addressed row. No scope check: removing an override whose channel
   * the product left, or whose language the channel dropped, is always allowed
   * (FR-015).
   */
  async deleteOverride(input: SeoMetaScopeRequest): Promise<void> {
    this.#assertPageOwner(input);
    const address = seoMetaAddress(input);
    const existing = await this.emFactory().findOne(SeoMetaOverride, seoMetaOverrideWhere(address));
    await this.commandBus.run(
      makeDeleteSeoMetaOverrideCommand({
        address,
        existingId: existing?.id ?? null,
        ...(this.directives ? { announce: this.directives.announce } : {}),
      }),
    );
  }

  // --- seoProductMetaPort (feature 163, R13) -------------------------------

  async resolveForProduct(input: {
    productId: string;
    channelId: string;
    languageCode: string;
    fallback: SeoProductMetaValues;
  }): Promise<SeoProductMetaValues & { sources: Record<SeoProductMetaField, SeoProductMetaSource> }> {
    const rows = await this.emFactory().find(SeoMetaOverride, {
      entityType: 'product',
      entityId: input.productId,
      $or: [{ salesChannelId: input.channelId }, { salesChannelId: null }],
    });
    return walkSeoScopes(rows, input.channelId, input.languageCode, input.fallback);
  }

  /**
   * Feature 174 (`contracts/seo-ports.md` §1) — each field's view at one scope. A channel the
   * product is not sold in, or a language the channel does not offer, is `422 SCOPE_INVALID`,
   * never an empty view.
   */
  async readScoped(productId: string, scope: ScopeRef): Promise<Record<SeoProductMetaField, ScopedFieldView<string>>> {
    if (scope.level !== 'global') {
      await this.#checkScope({
        entityType: 'product',
        entityId: productId,
        channelId: scope.channelId,
        locale: scope.level === 'channel_language' ? scope.languageCode : null,
      });
    }
    const rows = await this.emFactory().find(SeoMetaOverride, { entityType: 'product', entityId: productId });
    const global = rows.find((r) => (r.salesChannelId ?? null) === null && (r.locale ?? null) === null);
    const out = {} as Record<SeoProductMetaField, ScopedFieldView<string>>;
    for (const field of FIELDS) {
      const scoped: ScopedRow<string>[] = rows.flatMap((r) => {
        const value = r[field];
        if (r.salesChannelId == null || value == null) return [];
        return [
          {
            channelId: r.salesChannelId,
            languageCode: r.locale ?? null,
            value: value === '' ? { kind: 'empty' as const } : { kind: 'value' as const, value },
          },
        ];
      });
      const resolved = resolveScoped<string>({
        global: global?.[field] || null,
        rows: scoped,
        scope,
        levels: ['G', 'C', 'CL'],
      });
      out[field] = { ...resolved, levels: ['G', 'C', 'CL'], supportedHere: true, required: false };
    }
    return out;
  }

  /**
   * Spec 220 (`contracts/directives-api.md` §3) — the product's page directives at one scope: each
   * field's view along C×L → C → G (the canonical as its §1 cell), and the canonical override's state
   * on every channel × language the scope covers that serves the product. No status without the
   * directive dependencies (a hand-built service).
   */
  async readDirectivesScoped(productId: string, scope: ScopeRef): Promise<SeoProductDirectivesScoped> {
    if (scope.level !== 'global') {
      await this.#checkScope({
        entityType: 'product',
        entityId: productId,
        channelId: scope.channelId,
        locale: scope.level === 'channel_language' ? scope.languageCode : null,
      });
    }
    const rows = await this.emFactory().find(SeoMetaOverride, { entityType: 'product', entityId: productId });
    const cellOf: Record<SeoProductDirectiveField, (row: SeoMetaOverride) => string | null> = {
      robots: (row) => row.robots ?? null,
      canonical: (row) => canonicalCellOf(row),
    };
    const global = rows.find((r) => (r.salesChannelId ?? null) === null && (r.locale ?? null) === null);
    const scoped = {} as Record<SeoProductDirectiveField, ScopedFieldView<string>>;
    for (const field of ['robots', 'canonical'] as const) {
      const scopedRows: ScopedRow<string>[] = rows.flatMap((r) => {
        const value = r.salesChannelId == null ? null : cellOf[field](r);
        return value === null ? [] : [{ channelId: r.salesChannelId!, languageCode: r.locale ?? null, value: { kind: 'value' as const, value } }];
      });
      const resolved = resolveScoped<string>({
        global: global ? cellOf[field](global) : null,
        rows: scopedRows,
        scope,
        levels: ['G', 'C', 'CL'],
      });
      scoped[field] = { ...resolved, levels: ['G', 'C', 'CL'], supportedHere: true, required: false };
    }
    return { scoped, status: await this.#productDirectiveStatus(productId, scope) };
  }

  async #productDirectiveStatus(productId: string, scope: ScopeRef): Promise<SeoDirectiveStatus[]> {
    if (!this.directives) return [];
    const page = { entityType: 'product' as const, entityId: productId };
    const status: SeoDirectiveStatus[] = [];
    for (const channel of await this.directives.activeChannels()) {
      if (scope.level !== 'global' && channel.id !== scope.channelId) continue;
      const languages =
        scope.level === 'channel_language' ? [scope.languageCode] : channelUrlLanguages(channel).map((language) => language.languageCode);
      status.push(...(await this.directives.resolver.statusWhereServed(page, channel, languages)));
    }
    return status;
  }

  async listScopesForProduct(productId: string): Promise<
    Array<{ channelId: string | null; languageCode: string | null; fields: SeoProductMetaField[]; directives: SeoProductDirectiveField[] }>
  > {
    const rows = await this.emFactory().find(
      SeoMetaOverride,
      { entityType: 'product', entityId: productId },
      { orderBy: { salesChannelId: 'asc', locale: 'asc' } },
    );
    return rows.map((row) => ({
      channelId: row.salesChannelId ?? null,
      languageCode: row.locale ?? null,
      fields: FIELDS.filter((field) => row[field] != null),
      // Spec 220 — the page directives the row holds, apart from the metadata fields.
      directives: [
        ...(row.robots != null ? (['robots'] as const) : []),
        ...(storedCanonicalOverride(row) !== null ? (['canonical'] as const) : []),
      ],
    }));
  }

  /**
   * FR-014 for a write naming a channel: the product is a member of it, and the
   * locale (when named) is one the channel offers — answered in the channel's own
   * spelling. A language row is checked by nothing beyond today's rules.
   */
  async #checkScope(address: SeoMetaOverrideAddress): Promise<SeoMetaOverrideAddress> {
    if (address.channelId === null) return address;
    const channels = await this.membership.listChannelsForEntity('product', address.entityId);
    const channel = channels.find((c) => c.id === address.channelId);
    if (!channel) {
      throw new HttpError(422, ERROR_CODES.SCOPE_INVALID, 'The product is not a member of this sales channel.', {
        channelId: address.channelId,
        reason: 'not_a_member',
      });
    }
    if (address.locale === null) return address;
    const offered = toScopeChannel(channel).languages.find((code) => sameLanguage(code, address.locale!));
    if (offered === undefined) {
      throw new HttpError(422, ERROR_CODES.SCOPE_INVALID, 'The sales channel does not offer this language.', {
        channelId: address.channelId,
        languageCode: address.locale,
        reason: 'language_not_offered',
      });
    }
    return { ...address, locale: offered };
  }

  /**
   * `seo` degrades without `cms` (spec 217, FR-075): absent, a CMS page is one that does not exist,
   * and its overrides are neither read nor written. They are kept, and apply again with `cms` back.
   */
  #assertPageOwner({ entityType, entityId }: Pick<SeoMetaScopeRequest, 'entityType' | 'entityId'>): void {
    if (entityType === 'cms_page' && !this.isModulePresent('cms')) {
      throw new HttpError(404, ERROR_CODES.NOT_FOUND, `CMS page ${entityId} not found.`);
    }
  }

  private async loadRuleSource(
    entityType: SeoEntityType,
    entityId: string,
  ): Promise<RuleBuilderInput> {
    if (entityType === 'product') {
      const product = await this.catalogProducts.findById(entityId);
      if (!product) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Product ${entityId} not found.`);
      }
      return { product };
    }
    if (entityType === 'category') {
      // Feature 068 — meta tags describe a page a customer can reach: a
      // deactivated (or deleted, never filtered here before) category has none.
      // `liveOnly` is the port's name for the `deletedAt: null` half; `isActive`
      // is a column on the record, so the other half stays a test here.
      const category = await this.catalogCategories.findById(entityId, { liveOnly: true });
      if (!category || !category.isActive) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Category ${entityId} not found.`);
      }
      return { category };
    }
    if (entityType === 'cms_page') {
      this.#assertPageOwner({ entityType, entityId });
      const cmsPage = await this.cmsPages.findById(entityId);
      if (!cmsPage) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, `CMS page ${entityId} not found.`);
      }
      return { cmsPage };
    }
    // Exhaustiveness — every branch in `seoEntityTypeSchema` is handled above.
    throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Unknown entity type ${String(entityType)}.`);
  }
}

export function buildRuleMeta(
  entityType: SeoEntityType,
  source: RuleBuilderInput,
  locale: string,
): { title: string; description: string; openGraph: ResolvedMeta['openGraph'] } {
  if (entityType === 'product' && source.product) {
    // Feature 174 — the texts at the request's scope (`effectiveTexts`), else the Global ones.
    const name = source.texts?.name ?? source.product.name;
    const description = (source.texts ? source.texts.description : source.product.description) ?? '';
    return {
      title: trim(name, TITLE_MAX),
      description: trim(description, DESCRIPTION_MAX),
      openGraph: {
        title: trim(name, TITLE_MAX),
        description: trim(description, DESCRIPTION_MAX),
        image: null,
      },
    };
  }
  if (entityType === 'category' && source.category) {
    const name = pickLocale(source.category.name, locale);
    // Issue #2951 — a category has no text of its own to describe it, and a sentence made up here
    // would be in one language. Empty is also what the storefront read answers for it (`null`).
    const description = '';
    return {
      title: trim(name, TITLE_MAX),
      description,
      openGraph: {
        title: trim(name, TITLE_MAX),
        description,
        image: null,
      },
    };
  }
  if (entityType === 'cms_page' && source.cmsPage) {
    // Issue #2951 — what the storefront's page head carries without an override
    // (`storefront-resolver.ts`, `cms-share-metadata.ts`): the meta title in the language, else
    // the page's name in that language; the meta description in the language, else none. Never
    // another language's meta text.
    const page = source.cmsPage;
    const title =
      page.metaTitle?.[locale] ||
      cmsLocalizedPage({ ...page, languages: page.languages ?? [locale] }, locale).name;
    const description = page.metaDescription?.[locale] ?? '';
    return {
      title: trim(title, TITLE_MAX),
      description: trim(description, DESCRIPTION_MAX),
      openGraph: {
        title: trim(title, TITLE_MAX),
        description: trim(description, DESCRIPTION_MAX),
        image: null,
      },
    };
  }
  return {
    title: '',
    description: '',
    openGraph: { title: '', description: '', image: null },
  };
}

function pickLocale(
  value: Record<string, string> | null | undefined,
  locale: string,
): string {
  if (!value) return '';
  return value[locale] ?? value[FALLBACK_LOCALE] ?? Object.values(value)[0] ?? '';
}

function trim(value: string, max: number): string {
  if (value.length <= max) return value;
  return value.slice(0, max - 1).replace(/\s+\S*$/, '').trimEnd() + '…';
}
