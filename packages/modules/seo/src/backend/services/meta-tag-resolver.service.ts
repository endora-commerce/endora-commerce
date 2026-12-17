import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, resolveScoped, toScopeChannel } from '@endora-commerce/contracts';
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
  type SeoMetaOverrideAddress,
  type SeoMetaOverrideFields,
} from '../commands/seo-meta-override.commands.js';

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
const TITLE_MAX = 60;
const DESCRIPTION_MAX = 160;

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
   * Issue #2688 — the overrides in force for a category or CMS page at `languageCode`, for the
   * storefront's page head: each field from the same walk {@link resolveWithSources} makes, or
   * `null` where its source is `derived` or `set_empty` — the page then keeps the value it derives
   * itself. So every non-`null` field is the admin editor's resolved value at that language.
   *
   * Only a page a shopper can open is described: a category that is live and active, a CMS page
   * that is published and active; anything else is `404`, as is a product (its metadata reaches
   * its page inside `catalog`'s product read).
   */
  async storefrontOverrides(input: {
    entityType: StorefrontSeoMetaEntityType;
    entityId: string;
    languageCode: string;
  }): Promise<StorefrontSeoMeta> {
    const { entityType, entityId, languageCode } = input;
    const source = await this.loadRuleSource(entityType, entityId);
    if (source.cmsPage && (source.cmsPage.status !== 'published' || !source.cmsPage.active)) {
      throw new HttpError(404, ERROR_CODES.NOT_FOUND, `CMS page ${entityId} not found.`);
    }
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

  /** The row at exactly the requested address, or `null`. */
  async getOverride(input: SeoMetaScopeRequest): Promise<SeoMetaOverride | null> {
    return this.emFactory().findOne(SeoMetaOverride, seoMetaOverrideWhere(seoMetaAddress(input)));
  }

  async upsertOverride(input: SeoMetaScopeRequest & SeoMetaOverrideFields): Promise<SeoMetaOverride> {
    const address = seoMetaAddress(input);
    // Validate the entity actually exists so an admin typo doesn't write a
    // dangling row.
    await this.loadRuleSource(input.entityType, input.entityId);
    const scoped = await this.#checkScope(address);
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
        },
      }),
    );
  }

  /**
   * Removes the addressed row. No scope check: removing an override whose channel
   * the product left, or whose language the channel dropped, is always allowed
   * (FR-015).
   */
  async deleteOverride(input: SeoMetaScopeRequest): Promise<void> {
    const address = seoMetaAddress(input);
    const existing = await this.emFactory().findOne(SeoMetaOverride, seoMetaOverrideWhere(address));
    await this.commandBus.run(makeDeleteSeoMetaOverrideCommand({ address, existingId: existing?.id ?? null }));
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

  async listScopesForProduct(
    productId: string,
  ): Promise<Array<{ channelId: string | null; languageCode: string | null; fields: SeoProductMetaField[] }>> {
    const rows = await this.emFactory().find(
      SeoMetaOverride,
      { entityType: 'product', entityId: productId },
      { orderBy: { salesChannelId: 'asc', locale: 'asc' } },
    );
    return rows.map((row) => ({
      channelId: row.salesChannelId ?? null,
      languageCode: row.locale ?? null,
      fields: FIELDS.filter((field) => row[field] != null),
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
    const description = `Browse ${trim(name, 80)}.`;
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
    // Feature 014 — meta fields are per-language; fall back to the
    // admin-facing `name` for title when no localized meta is set.
    const title =
      pickLocale(source.cmsPage.metaTitle ?? null, locale) || source.cmsPage.name;
    const description = pickLocale(source.cmsPage.metaDescription ?? null, locale);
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
