import {
  ANONYMOUS_PRODUCT_AUDIENCE,
  channelUrlLanguages,
  isInsideWindow,
  isProductVisibleTo,
  productDefaultPath,
  sameLanguage,
  storefrontPagePath,
  type CatalogCategoryReadPort,
  type CatalogProductAvailabilityPort,
  type CatalogProductReadPort,
  type CatalogProductUrlKeyReadPort,
  type ChannelUrlFacts,
  type CmsPageReadPort,
  type SeoCanonicalInactiveReason,
  type SeoDirectiveStatus,
  type SeoEntityType,
  type SitemapCandidate,
  type StorefrontRobotsPolicy,
  type UrlRedirectMapPort,
} from '@endora-commerce/contracts';
import type { SeoMetaOverride } from '../entities/seo-meta-override.entity.js';
import { pageRobotsForToken } from './robots-policy.js';

/**
 * `specs/220-page-robots-canonical/` — the page directives at (channel, language):
 * `contracts/page-head-resolution.md` §2 (the excluded language versions) and §4 (the canonical
 * override state C, one hop).
 *
 * **One evaluation reads each owner once per target type**: the page's own rows, then for every
 * identity target type named in some language one lookup of existence, availability and address, one
 * read of those targets' own rows, and at the end one `redirectSources` call over every candidate.
 * The one exception is a CMS page target's link, which `cmsPageReadPort.findStorefrontLinks` answers
 * per language: one call per language a CMS target is named in.
 *
 * **Path targets are unverified here** (tasks PR-1): the page address lookup of §4 step 3.2 lands
 * with `entitiesAtPaths` (PR-1p). Until then a path is active only in its own language, `target_self`
 * when it is the page's own address and `target_redirected` when a public redirect rule has it as a
 * source; otherwise active with `verified: false`.
 */

/** A page an override belongs to, or names. */
export interface DirectivePage {
  readonly entityType: SeoEntityType;
  readonly entityId: string;
}

/** The channel facts an evaluation needs: its id and its URL languages (feature 167). */
export interface DirectiveChannel extends ChannelUrlFacts {
  readonly id: string;
}

/** The columns of an override row the walk reads. */
export type DirectiveRow = Pick<
  SeoMetaOverride,
  | 'entityType'
  | 'entityId'
  | 'salesChannelId'
  | 'locale'
  | 'robots'
  | 'canonicalKind'
  | 'canonicalEntityType'
  | 'canonicalEntityId'
  | 'canonicalPath'
>;

export interface PageDirectiveResolverDeps {
  /** The override rows of these pages, every scope. */
  rows(entityType: SeoEntityType, entityIds: readonly string[]): Promise<DirectiveRow[]>;
  readonly products: Pick<CatalogProductReadPort, 'findByIds'> &
    Pick<CatalogProductUrlKeyReadPort, 'effectiveKeys'> &
    Pick<CatalogProductAvailabilityPort, 'describeChannelAvailability'>;
  readonly categories: Pick<CatalogCategoryReadPort, 'findByIds' | 'reachableStorefrontPaths'>;
  /** Resolved only when `cms` is effectively present. */
  cmsPages(): Pick<CmsPageReadPort, 'findByIds' | 'findStorefrontLinks'>;
  /** The channel's `homepage_cms_page_slug` setting, `''` when none. */
  homePageSlug(channelId: string): Promise<string>;
  /** Resolved only when `url_redirects` is effectively present. */
  redirects(): Pick<UrlRedirectMapPort, 'redirectSources'>;
  /** The module's effective presence (both axes, `module-activation.md`). */
  isPresent(moduleId: string): boolean;
  readonly now?: () => Date;
}

export type DirectiveCanonicalState = SeoDirectiveStatus['canonical'];

/** One language of an evaluation. */
export interface DirectiveLanguageState {
  /** The walked robots directive; `null` = none stored. */
  readonly robots: StorefrontRobotsPolicy | null;
  readonly canonical: DirectiveCanonicalState;
  /** P `noindex` or C active (§2). */
  readonly excluded: boolean;
}

export interface PageDirectiveEvaluation {
  readonly isHome: boolean;
  /** By the channel's spelling of each language, in channel order. */
  readonly languages: ReadonlyMap<string, DirectiveLanguageState>;
  readonly excludedLanguages: readonly string[];
}

/** What the storefront read answers (`contracts/directives-api.md` §4), without the echoed identity. */
export interface StorefrontDirectiveAnswer {
  readonly robots: StorefrontRobotsPolicy | null;
  readonly canonicalPath: string | null;
  readonly excludedLanguages: readonly string[];
  readonly defaultLanguage: string;
}

/** A stored canonical, as the walk found it. */
type StoredCanonical =
  | { kind: 'entity'; entityType: SeoEntityType; entityId: string }
  | { kind: 'path'; path: string };

/** A target's facts in one language. */
interface TargetFacts {
  readonly exists: boolean;
  /** The logical path (no language prefix) where an anonymous visitor reaches it; `null` = unavailable. */
  readonly logicalPath: string | null;
  readonly isHome: boolean;
}

const pageKey = (page: DirectivePage): string => `${page.entityType}:${page.entityId}`;

/** A slug as the storefront compares it — no empty segments, lower case — as `cms`' sitemap source does. */
function normaliseSlug(slug: string): string {
  return slug
    .split('/')
    .filter((segment) => segment !== '')
    .map((segment) => segment.toLowerCase())
    .join('/');
}

/** The rows that apply at (channel, language), most specific first (§4 step 1). */
function chainOf(rows: readonly DirectiveRow[], page: DirectivePage, channelId: string, language: string): DirectiveRow[] {
  const own = rows.filter((row) => row.entityType === page.entityType && row.entityId === page.entityId);
  if (page.entityType === 'product') {
    return [
      own.find((row) => row.salesChannelId === channelId && sameLanguage(row.locale ?? null, language)),
      own.find((row) => row.salesChannelId === channelId && (row.locale ?? null) === null),
      own.find((row) => (row.salesChannelId ?? null) === null && (row.locale ?? null) === null),
    ].filter((row): row is DirectiveRow => row !== undefined);
  }
  return own.filter((row) => (row.salesChannelId ?? null) === null && sameLanguage(row.locale ?? null, language));
}

function walkedRobots(chain: readonly DirectiveRow[]): StorefrontRobotsPolicy | null {
  const token = chain.find((row) => row.robots != null)?.robots;
  return token == null ? null : pageRobotsForToken(token);
}

/** The first stored canonical; `null` for none or *this page*. */
function walkedCanonical(chain: readonly DirectiveRow[]): StoredCanonical | null {
  const row = chain.find((candidate) => candidate.canonicalKind != null);
  if (row === undefined) return null;
  if (row.canonicalKind === 'entity' && row.canonicalEntityType && row.canonicalEntityId) {
    return { kind: 'entity', entityType: row.canonicalEntityType, entityId: row.canonicalEntityId };
  }
  if (row.canonicalKind === 'path' && row.canonicalPath) return { kind: 'path', path: row.canonicalPath };
  return null;
}

/** The channel language a stored path denotes: the URL language whose prefix it starts with, else the default (§4 step 3). */
function pathLanguage(path: string, channel: DirectiveChannel): { languageCode: string; logicalPath: string } {
  const lower = path.toLowerCase();
  for (const language of channelUrlLanguages(channel)) {
    const prefix = `/${language.prefix}`;
    if (lower === prefix || lower.startsWith(`${prefix}/`)) {
      return { languageCode: language.languageCode, logicalPath: path.slice(prefix.length) || '/' };
    }
  }
  const fallback = channelUrlLanguages(channel).find((language) => language.isDefault)!;
  return { languageCode: fallback.languageCode, logicalPath: path };
}

function inLanguage<T>(map: ReadonlyMap<string, T> | undefined, language: string): T | undefined {
  if (map === undefined) return undefined;
  for (const [code, value] of map) if (sameLanguage(code, language)) return value;
  return undefined;
}

export class PageDirectiveResolver {
  constructor(private readonly deps: PageDirectiveResolverDeps) {}

  /** Every language of the channel. */
  async evaluate(page: DirectivePage, channel: DirectiveChannel): Promise<PageDirectiveEvaluation> {
    const languages = channelUrlLanguages(channel).map((language) => language.languageCode);
    const rows = await this.deps.rows(page.entityType, [page.entityId]);
    const homeSlug = new Lazy(() => this.deps.homePageSlug(channel.id));
    const isHome = page.entityType === 'cms_page' && (await this.isHomeCmsPage(page.entityId, homeSlug));

    const walked = new Map<string, { robots: StorefrontRobotsPolicy | null; canonical: StoredCanonical | null }>();
    for (const language of languages) {
      const chain = chainOf(rows, page, channel.id, language);
      walked.set(language, { robots: walkedRobots(chain), canonical: walkedCanonical(chain) });
    }

    const out = new Map<string, DirectiveLanguageState>();
    if (isHome) {
      for (const language of languages) out.set(language, { robots: null, canonical: { state: 'none' }, excluded: false });
      return { isHome, languages: out, excludedLanguages: [] };
    }

    // The identity targets per type, and the languages each is named in.
    const targetsByType = new Map<SeoEntityType, Map<string, Set<string>>>();
    let ownAddressNeeded = false;
    for (const [language, { canonical }] of walked) {
      if (canonical?.kind === 'entity' && !(canonical.entityType === page.entityType && canonical.entityId === page.entityId)) {
        const ids = targetsByType.get(canonical.entityType) ?? new Map<string, Set<string>>();
        ids.set(canonical.entityId, (ids.get(canonical.entityId) ?? new Set()).add(language));
        targetsByType.set(canonical.entityType, ids);
      }
      if (canonical?.kind === 'path' && sameLanguage(pathLanguage(canonical.path, channel).languageCode, language)) {
        ownAddressNeeded = true;
      }
    }
    if (ownAddressNeeded) {
      const ids = targetsByType.get(page.entityType) ?? new Map<string, Set<string>>();
      if (!ids.has(page.entityId)) ids.set(page.entityId, new Set(languages));
      targetsByType.set(page.entityType, ids);
    }

    const facts = new Map<string, Map<string, TargetFacts>>();
    const targetRows: DirectiveRow[] = [];
    for (const [entityType, ids] of targetsByType) {
      const described = await this.describe(entityType, ids, channel, homeSlug);
      for (const [key, value] of described) facts.set(key, value);
      const consulted = [...ids.keys()].filter((entityId) => {
        if (entityId === page.entityId && entityType === page.entityType) return false;
        const perLanguage = described.get(pageKey({ entityType, entityId }));
        return perLanguage !== undefined && ![...perLanguage.values()].some((fact) => fact.isHome);
      });
      if (consulted.length > 0) targetRows.push(...(await this.deps.rows(entityType, consulted)));
    }

    // Each language's state before the redirect question.
    const pending: Array<{ language: string; candidate: SitemapCandidate; target: DirectivePage | null; path: string }> = [];
    for (const [language, { robots, canonical }] of walked) {
      const decided = this.decide(page, channel, language, canonical, facts, targetRows);
      if (decided.state === 'candidate') {
        pending.push({ language, candidate: decided.candidate, target: decided.target, path: decided.candidate.rawPath });
        out.set(language, { robots, canonical: { state: 'none' }, excluded: false });
      } else {
        out.set(language, { robots, canonical: decided.canonical, excluded: false });
      }
    }

    const redirected = await this.redirectedSources(channel.id, pending.map((item) => item.candidate));
    pending.forEach((item, index) => {
      const previous = out.get(item.language)!;
      const canonical: DirectiveCanonicalState = redirected[index]
        ? { state: 'inactive', reason: 'target_redirected', target: item.target }
        : { state: 'active', path: item.path, verified: item.target !== null, target: item.target };
      out.set(item.language, { ...previous, canonical });
    });

    const excludedLanguages: string[] = [];
    for (const language of languages) {
      const state = out.get(language)!;
      const excluded = state.robots?.index === false || state.canonical.state === 'active';
      if (excluded) excludedLanguages.push(language);
      out.set(language, { ...state, excluded });
    }
    return { isHome, languages: out, excludedLanguages };
  }

  /** The storefront read at the request's language (`directives-api.md` §4). */
  async storefront(page: DirectivePage, channel: DirectiveChannel, language: string): Promise<StorefrontDirectiveAnswer> {
    const evaluation = await this.evaluate(page, channel);
    const state = inLanguage(evaluation.languages, language);
    return {
      robots: state?.robots ?? null,
      canonicalPath: state?.canonical.state === 'active' ? state.canonical.path : null,
      excludedLanguages: [...evaluation.excludedLanguages],
      defaultLanguage: channel.defaultLanguage,
    };
  }

  /** The admin status, one element per language asked that the channel has. */
  async status(page: DirectivePage, channel: DirectiveChannel, languages: readonly string[]): Promise<SeoDirectiveStatus[]> {
    const evaluation = await this.evaluate(page, channel);
    const out: SeoDirectiveStatus[] = [];
    for (const asked of languages) {
      for (const [languageCode, state] of evaluation.languages) {
        if (!sameLanguage(languageCode, asked)) continue;
        out.push({ channelId: channel.id, languageCode, canonical: state.canonical, excluded: state.excluded, isHome: evaluation.isHome });
      }
    }
    return out;
  }

  /**
   * Whether the channel serves the page in the language to an anonymous visitor — the same
   * reachability a target is judged by (§4 step 2). The admin status lists such channels only.
   */
  async servedIn(page: DirectivePage, channel: DirectiveChannel, language: string): Promise<boolean> {
    const spelled = channelUrlLanguages(channel).find((candidate) => sameLanguage(candidate.languageCode, language));
    if (spelled === undefined) return false;
    const homeSlug = new Lazy(() => this.deps.homePageSlug(channel.id));
    const facts = await this.describe(page.entityType, new Map([[page.entityId, new Set([spelled.languageCode])]]), channel, homeSlug);
    return inLanguage(facts.get(pageKey(page)), spelled.languageCode)?.logicalPath != null;
  }

  private decide(
    page: DirectivePage,
    channel: DirectiveChannel,
    language: string,
    canonical: StoredCanonical | null,
    facts: ReadonlyMap<string, ReadonlyMap<string, TargetFacts>>,
    targetRows: readonly DirectiveRow[],
  ):
    | { state: 'decided'; canonical: DirectiveCanonicalState }
    | { state: 'candidate'; candidate: SitemapCandidate; target: DirectivePage | null } {
    const inactive = (reason: SeoCanonicalInactiveReason, target: DirectivePage | null) => ({
      state: 'decided' as const,
      canonical: { state: 'inactive' as const, reason, target },
    });
    if (canonical === null) return { state: 'decided', canonical: { state: 'none' } };

    if (canonical.kind === 'path') {
      const denoted = pathLanguage(canonical.path, channel);
      if (!sameLanguage(denoted.languageCode, language)) return inactive('target_language', null);
      const own = inLanguage(facts.get(pageKey(page)), language)?.logicalPath ?? null;
      if (own !== null && storefrontPagePath({ path: own, languageCode: language, channel }) === canonical.path) {
        return inactive('target_self', null);
      }
      return {
        state: 'candidate',
        candidate: { languageCode: language, logicalPath: denoted.logicalPath, rawPath: canonical.path },
        target: null,
      };
    }

    const target: DirectivePage = { entityType: canonical.entityType, entityId: canonical.entityId };
    if (target.entityType === page.entityType && target.entityId === page.entityId) return inactive('target_self', target);
    const fact = inLanguage(facts.get(pageKey(target)), language);
    if (fact === undefined || !fact.exists) return inactive('target_missing', target);
    if (fact.logicalPath === null) return inactive('target_unavailable', target);
    if (!fact.isHome) {
      const chain = chainOf(targetRows, target, channel.id, language);
      if (walkedRobots(chain)?.index === false) return inactive('target_noindex', target);
      if (walkedCanonical(chain) !== null) return inactive('target_canonicalised', target);
    }
    return {
      state: 'candidate',
      candidate: {
        languageCode: language,
        logicalPath: fact.logicalPath,
        rawPath: storefrontPagePath({ path: fact.logicalPath, languageCode: language, channel }),
      },
      target,
    };
  }

  /** Existence, anonymous reach and logical address of each id in each language it is asked in. */
  private async describe(
    entityType: SeoEntityType,
    ids: ReadonlyMap<string, ReadonlySet<string>>,
    channel: DirectiveChannel,
    homeSlug: Lazy<string>,
  ): Promise<Map<string, Map<string, TargetFacts>>> {
    const out = new Map<string, Map<string, TargetFacts>>();
    const list = [...ids.keys()];
    const record = (entityId: string, language: string, fact: TargetFacts) => {
      const key = pageKey({ entityType, entityId });
      out.set(key, (out.get(key) ?? new Map()).set(language, fact));
    };
    const missing = { exists: false, logicalPath: null, isHome: false } as const;

    if (entityType === 'product') {
      const [records, keys, described] = await Promise.all([
        this.deps.products.findByIds(list, { liveOnly: true }),
        this.deps.products.effectiveKeys(list, channel.id),
        this.deps.products.describeChannelAvailability(list, channel.id),
      ]);
      const now = this.deps.now?.() ?? new Date();
      const byId = new Map(records.map((product) => [product.id, product]));
      for (const [entityId, languages] of ids) {
        for (const language of languages) {
          const product = byId.get(entityId);
          if (product === undefined) {
            record(entityId, language, missing);
            continue;
          }
          const availability = described.get(entityId);
          const reachable =
            availability !== undefined &&
            availability.liveLanguages.some((code) => sameLanguage(code, language)) &&
            isInsideWindow(availability.window, now) &&
            isProductVisibleTo(availability.audience, ANONYMOUS_PRODUCT_AUDIENCE);
          const key = inLanguage(keys.get(entityId), language) ?? product.slug;
          record(entityId, language, { exists: true, logicalPath: reachable ? productDefaultPath(key) : null, isHome: false });
        }
      }
      return out;
    }

    if (entityType === 'category') {
      const [records, paths] = await Promise.all([
        this.deps.categories.findByIds(list, { liveOnly: true }),
        this.deps.categories.reachableStorefrontPaths(list, channel.id, { memberOnly: true }),
      ]);
      const live = new Set(records.map((category) => category.id));
      for (const [entityId, languages] of ids) {
        for (const language of languages) {
          if (!live.has(entityId)) record(entityId, language, missing);
          else record(entityId, language, { exists: true, logicalPath: inLanguage(paths.get(entityId), language) ?? null, isHome: false });
        }
      }
      return out;
    }

    // A CMS page: with `cms` off it does not exist (module-activation.md), and its port is not resolved.
    if (!this.deps.isPresent('cms')) {
      for (const [entityId, languages] of ids) for (const language of languages) record(entityId, language, missing);
      return out;
    }
    const cms = this.deps.cmsPages();
    const records = new Map((await cms.findByIds(list)).map((page) => [page.id, page]));
    const home = normaliseSlug(await homeSlug.get());
    const linkLanguages = new Map<string, string[]>();
    for (const [entityId, languages] of ids) {
      const page = records.get(entityId);
      if (page === undefined || page.status !== 'published' || !page.active) continue;
      if (home !== '' && normaliseSlug(page.slug) === home) continue;
      for (const language of languages) linkLanguages.set(language, [...(linkLanguages.get(language) ?? []), entityId]);
    }
    const links = new Map<string, Map<string, string>>();
    for (const [language, pageIds] of linkLanguages) {
      for (const link of await cms.findStorefrontLinks(pageIds, { salesChannelId: channel.id, language })) {
        links.set(link.id, (links.get(link.id) ?? new Map()).set(language, link.url));
      }
    }
    for (const [entityId, languages] of ids) {
      const page = records.get(entityId);
      for (const language of languages) {
        if (page === undefined) record(entityId, language, missing);
        else if (page.status !== 'published' || !page.active) record(entityId, language, { exists: true, logicalPath: null, isHome: false });
        else if (home !== '' && normaliseSlug(page.slug) === home) record(entityId, language, { exists: true, logicalPath: '/', isHome: true });
        else record(entityId, language, { exists: true, logicalPath: links.get(entityId)?.get(language) ?? null, isHome: false });
      }
    }
    return out;
  }

  private async isHomeCmsPage(entityId: string, homeSlug: Lazy<string>): Promise<boolean> {
    if (!this.deps.isPresent('cms')) return false;
    const home = normaliseSlug(await homeSlug.get());
    if (home === '') return false;
    const [page] = await this.deps.cmsPages().findByIds([entityId]);
    return page !== undefined && normaliseSlug(page.slug) === home;
  }

  /** One `redirectSources` call for every candidate, only when `url_redirects` is present. */
  private async redirectedSources(channelId: string, candidates: readonly SitemapCandidate[]): Promise<boolean[]> {
    if (candidates.length === 0 || !this.deps.isPresent('url_redirects')) return candidates.map(() => false);
    return this.deps.redirects().redirectSources(channelId, candidates);
  }
}

/** A value read at most once, and only when asked. */
class Lazy<T> {
  #value: Promise<T> | undefined;
  constructor(private readonly load: () => Promise<T>) {}
  get(): Promise<T> {
    this.#value ??= this.load();
    return this.#value;
  }
}
