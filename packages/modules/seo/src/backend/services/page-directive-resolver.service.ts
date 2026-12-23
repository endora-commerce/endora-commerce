import {
  ANONYMOUS_PRODUCT_AUDIENCE,
  addressClassKey,
  channelUrlLanguages,
  isInsideWindow,
  isProductVisibleTo,
  joinSegments,
  normalizeRequestPath,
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
  type AddressClass,
  type SitemapCandidate,
  type SitemapSource,
  type SitemapSourceChannel,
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
 * per language: one call per language a CMS target is named in. **A sitemap part is one evaluation**
 * (`excludedVersions`, `contracts/sitemap-indexability.md` §2): the same reads, once for all its pages,
 * so the storefront read, the admin status and the sitemap answer by one rule.
 *
 * **A path target** is active only in its own language (step 3.1). The page address lookup of step
 * 3.2 asks every present sitemap source with a `seoEntityType` and `entitiesAtPaths` once per
 * evaluation, for every language's path together: a page holding the path as its current address is
 * evaluated exactly as an identity target, one holding it as a former key is `target_redirected`. A
 * path no page holds is `target_self` when it is the page's own address — compared as the storefront
 * router compares paths — or `target_redirected` when a public redirect rule has it as a source;
 * otherwise active with `verified: false`. The stored path is never rewritten.
 */

/** A page an override belongs to, or names. */
export interface DirectivePage {
  readonly entityType: SeoEntityType;
  readonly entityId: string;
}

/** The channel facts an evaluation needs: its id, its code and its URL languages (feature 167). */
export interface DirectiveChannel extends ChannelUrlFacts {
  readonly id: string;
  readonly code: string;
}

/** A sitemap source as the page address lookup reads it (`sitemap-indexability.md` §1). */
export type DirectivePathSource = Pick<SitemapSource, 'seoEntityType' | 'entitiesAtPaths'>;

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
  /**
   * The override rows of these pages, every scope. Rows holding neither a robots nor a canonical value
   * may be left out: the walk reads nothing else.
   */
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
  /**
   * The sitemap sources whose contributor is present now (`seoSitemapSourceRegistry.present()`); those
   * with a `seoEntityType` and `entitiesAtPaths` answer the page address lookup. Read only when some
   * language holds a path.
   */
  pathSources(): readonly DirectivePathSource[];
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
  /** With `served` asked: the languages the channel serves the page in, as `servedIn` answers. */
  readonly servedLanguages?: readonly string[];
}

/** Who holds a path on the channel in a language (§4 step 3.2). */
interface PathHolder {
  readonly target: DirectivePage;
  readonly class: AddressClass;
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

/**
 * A logical path as the storefront router reads it: repeated and trailing slashes dropped (the router
 * answers a trailing slash with a redirect), and — with `folded` — percent-encoding in one spelling
 * and letter case folded, as keys and page paths are matched. The path as given when it cannot be
 * decoded.
 */
function routedPath(path: string, folded: boolean): string {
  const normalised = normalizeRequestPath(path, { caseSensitive: false });
  if (normalised === null) return path;
  if (folded) return joinSegments(normalised.folded);
  const segments = path.split(/[/\\]/).filter((segment) => segment !== '');
  return segments.length === 0 ? '/' : `/${segments.join('/')}`;
}

/** One status element per language asked that the channel has. */
function statusElements(evaluation: PageDirectiveEvaluation, channel: DirectiveChannel, languages: readonly string[]): SeoDirectiveStatus[] {
  const out: SeoDirectiveStatus[] = [];
  for (const asked of languages) {
    for (const [languageCode, state] of evaluation.languages) {
      if (!sameLanguage(languageCode, asked)) continue;
      out.push({
        channelId: channel.id,
        channelCode: channel.code,
        languageCode,
        canonical: state.canonical,
        excluded: state.excluded,
        pageNoindex: state.robots?.index === false,
        isHome: evaluation.isHome,
      });
    }
  }
  return out;
}

export class PageDirectiveResolver {
  constructor(private readonly deps: PageDirectiveResolverDeps) {}

  /**
   * Every language of the channel. With `served`, the evaluation also answers the languages the
   * channel serves the page in — the page joins the same owner read as its targets of its type.
   */
  async evaluate(page: DirectivePage, channel: DirectiveChannel, options: { readonly served?: boolean } = {}): Promise<PageDirectiveEvaluation> {
    const rows = await this.deps.rows(page.entityType, [page.entityId]);
    const evaluations = await this.evaluateMany(page.entityType, [page.entityId], rows, channel, options);
    return evaluations.get(page.entityId)!;
  }

  /**
   * `sitemap-indexability.md` §2 — the excluded language versions of every page of one sitemap part,
   * by the channel's spelling of each language; a page with none excluded is absent. One read of the
   * part's override rows; a part where no page holds a directive costs nothing more. The pages that do
   * are evaluated together, under the same rule as {@link evaluate}: one owner read per target type,
   * one `entitiesAtPaths` call per answering source and one `redirectSources` call for the whole part.
   */
  async excludedVersions(entityType: SeoEntityType, entityIds: readonly string[], channel: DirectiveChannel): Promise<ReadonlyMap<string, readonly string[]>> {
    const out = new Map<string, readonly string[]>();
    if (entityIds.length === 0) return out;
    const rows = await this.deps.rows(entityType, entityIds);
    const asked = new Set(entityIds);
    const holding = [...new Set(rows.map((row) => row.entityId))].filter((entityId) => asked.has(entityId));
    if (holding.length === 0) return out;
    // Every page of the part had its rows read: a target among them needs no second read.
    const evaluations = await this.evaluateMany(entityType, holding, rows, channel, {}, entityIds);
    for (const [entityId, evaluation] of evaluations) {
      if (evaluation.excludedLanguages.length > 0) out.set(entityId, evaluation.excludedLanguages);
    }
    return out;
  }

  /**
   * The evaluation of several pages of one type at once, from their rows (`rows`, every row of every
   * id of `rowsRead` — the pages themselves when not given). Every owner is read once per target type
   * for all of them, every source asked once, and the redirects once.
   */
  private async evaluateMany(
    entityType: SeoEntityType,
    entityIds: readonly string[],
    rows: readonly DirectiveRow[],
    channel: DirectiveChannel,
    options: { readonly served?: boolean },
    rowsRead: readonly string[] = entityIds,
  ): Promise<Map<string, PageDirectiveEvaluation>> {
    const languages = channelUrlLanguages(channel).map((language) => language.languageCode);
    const pages = entityIds.map((entityId): DirectivePage => ({ entityType, entityId }));
    const read = new Set(rowsRead);
    const homeSlug = new Lazy(() => this.deps.homePageSlug(channel.id));
    const homes = entityType === 'cms_page' ? await this.homeCmsPages(entityIds, homeSlug) : new Set<string>();

    const walkedOf = new Map<string, Map<string, { robots: StorefrontRobotsPolicy | null; canonical: StoredCanonical | null }>>();
    for (const page of pages) {
      if (homes.has(page.entityId)) continue;
      const walked = new Map<string, { robots: StorefrontRobotsPolicy | null; canonical: StoredCanonical | null }>();
      for (const language of languages) {
        const chain = chainOf(rows, page, channel.id, language);
        walked.set(language, { robots: walkedRobots(chain), canonical: walkedCanonical(chain) });
      }
      walkedOf.set(page.entityId, walked);
    }

    // §4 step 3.2: who holds each language's path, asked of every source once for every page.
    const pathItems = new Map<string, { languageCode: string; logicalPath: string }>();
    for (const walked of walkedOf.values()) {
      for (const [language, { canonical }] of walked) {
        if (canonical?.kind !== 'path') continue;
        const denoted = pathLanguage(canonical.path, channel);
        if (!sameLanguage(denoted.languageCode, language)) continue;
        const item = { languageCode: language, logicalPath: routedPath(denoted.logicalPath, false) };
        pathItems.set(addressClassKey(item.languageCode, item.logicalPath), item);
      }
    }
    const holders = await this.pathHolders(channel, [...pathItems.values()]);
    const holderIn = (language: string, canonical: StoredCanonical | null): PathHolder | undefined => {
      if (canonical?.kind !== 'path') return undefined;
      const denoted = pathLanguage(canonical.path, channel);
      return sameLanguage(denoted.languageCode, language)
        ? holders.get(addressClassKey(language, routedPath(denoted.logicalPath, false)))
        : undefined;
    };

    // The identity targets per type — named, or holding a path live — and the languages each is asked in.
    const targetsByType = new Map<SeoEntityType, Map<string, Set<string>>>();
    const ask = (target: DirectivePage, languagesAsked: Iterable<string>) => {
      const ids = targetsByType.get(target.entityType) ?? new Map<string, Set<string>>();
      const set = ids.get(target.entityId) ?? new Set<string>();
      for (const language of languagesAsked) set.add(language);
      ids.set(target.entityId, set);
      targetsByType.set(target.entityType, ids);
    };
    for (const page of pages) {
      for (const [language, { canonical }] of walkedOf.get(page.entityId) ?? []) {
        if (canonical?.kind === 'entity' && !(canonical.entityType === page.entityType && canonical.entityId === page.entityId)) {
          ask(canonical, [language]);
        }
        if (canonical?.kind === 'path' && sameLanguage(pathLanguage(canonical.path, channel).languageCode, language)) {
          const holder = holderIn(language, canonical);
          if (holder === undefined) ask(page, languages);
          else if (holder.class === 'live' && pageKey(holder.target) !== pageKey(page)) ask(holder.target, [language]);
        }
      }
      if (options.served === true) ask(page, languages);
    }

    const facts = new Map<string, Map<string, TargetFacts>>();
    const consultedRows: DirectiveRow[] = [...rows];
    for (const [targetType, ids] of targetsByType) {
      const described = await this.describe(targetType, ids, channel, homeSlug);
      for (const [key, value] of described) facts.set(key, value);
      const consulted = [...ids.keys()].filter((entityId) => {
        if (targetType === entityType && read.has(entityId)) return false;
        const perLanguage = described.get(pageKey({ entityType: targetType, entityId }));
        return perLanguage !== undefined && ![...perLanguage.values()].some((fact) => fact.isHome);
      });
      if (consulted.length > 0) consultedRows.push(...(await this.deps.rows(targetType, consulted)));
    }

    // Each language's state before the redirect question.
    const states = new Map<string, Map<string, DirectiveLanguageState>>();
    const pending: Array<{ page: string; language: string; candidate: SitemapCandidate; target: DirectivePage | null; path: string }> = [];
    for (const page of pages) {
      const out = new Map<string, DirectiveLanguageState>();
      states.set(page.entityId, out);
      if (homes.has(page.entityId)) {
        for (const language of languages) out.set(language, { robots: null, canonical: { state: 'none' }, excluded: false });
        continue;
      }
      for (const [language, { robots, canonical }] of walkedOf.get(page.entityId)!) {
        const decided = this.decide(page, channel, language, canonical, holderIn(language, canonical), facts, consultedRows);
        if (decided.state === 'candidate') {
          pending.push({ page: page.entityId, language, candidate: decided.candidate, target: decided.target, path: decided.candidate.rawPath });
          out.set(language, { robots, canonical: { state: 'none' }, excluded: false });
        } else {
          out.set(language, { robots, canonical: decided.canonical, excluded: false });
        }
      }
    }

    const redirected = await this.redirectedSources(channel.id, pending.map((item) => item.candidate));
    pending.forEach((item, index) => {
      const out = states.get(item.page)!;
      const previous = out.get(item.language)!;
      const canonical: DirectiveCanonicalState = redirected[index]
        ? { state: 'inactive', reason: 'target_redirected', target: item.target }
        : { state: 'active', path: item.path, verified: item.target !== null, target: item.target };
      out.set(item.language, { ...previous, canonical });
    });

    const evaluations = new Map<string, PageDirectiveEvaluation>();
    for (const page of pages) {
      const out = states.get(page.entityId)!;
      const excludedLanguages: string[] = [];
      for (const language of languages) {
        const state = out.get(language)!;
        const excluded = state.robots?.index === false || state.canonical.state === 'active';
        if (excluded) excludedLanguages.push(language);
        out.set(language, { ...state, excluded });
      }
      const served =
        options.served === true
          ? { servedLanguages: languages.filter((language) => inLanguage(facts.get(pageKey(page)), language)?.logicalPath != null) }
          : {};
      evaluations.set(page.entityId, { isHome: homes.has(page.entityId), languages: out, excludedLanguages, ...served });
    }
    return evaluations;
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
    return statusElements(await this.evaluate(page, channel), channel, languages);
  }

  /**
   * The admin status at each of the languages asked where the channel serves the page, nothing where
   * it does not — `servedIn` and `status` folded into one evaluation.
   */
  async statusWhereServed(page: DirectivePage, channel: DirectiveChannel, languages: readonly string[]): Promise<SeoDirectiveStatus[]> {
    const known = channelUrlLanguages(channel).some((candidate) => languages.some((asked) => sameLanguage(candidate.languageCode, asked)));
    if (!known) return [];
    const evaluation = await this.evaluate(page, channel, { served: true });
    const served = evaluation.servedLanguages ?? [];
    return statusElements(
      evaluation,
      channel,
      languages.filter((asked) => served.some((language) => sameLanguage(language, asked))),
    );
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
    holder: PathHolder | undefined,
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
      // Step 3.2: a page holds the path — as its address now, or as a former key its owner redirects.
      if (holder?.class === 'former') return inactive('target_redirected', holder.target);
      if (holder?.class === 'live') return this.identity(page, language, holder.target, facts, targetRows, channel);
      // Step 3.3: no page holds it.
      const own = inLanguage(facts.get(pageKey(page)), language)?.logicalPath ?? null;
      if (own !== null && routedPath(own, true) === routedPath(denoted.logicalPath, true)) return inactive('target_self', null);
      const typed = { languageCode: language, logicalPath: routedPath(denoted.logicalPath, false), rawPath: canonical.path };
      return { state: 'candidate', candidate: typed, target: null };
    }

    return this.identity(page, language, { entityType: canonical.entityType, entityId: canonical.entityId }, facts, targetRows, channel);
  }

  /**
   * §4 step 2 for identity target T in language L, and for a path T holds (step 3.2): every reason,
   * the home rule, and T's own address — never the path as typed, whose letter case or trailing slash
   * can make it an address the storefront redirects.
   */
  private identity(
    page: DirectivePage,
    language: string,
    target: DirectivePage,
    facts: ReadonlyMap<string, ReadonlyMap<string, TargetFacts>>,
    targetRows: readonly DirectiveRow[],
    channel: DirectiveChannel,
  ):
    | { state: 'decided'; canonical: DirectiveCanonicalState }
    | { state: 'candidate'; candidate: SitemapCandidate; target: DirectivePage | null } {
    const inactive = (reason: SeoCanonicalInactiveReason) => ({
      state: 'decided' as const,
      canonical: { state: 'inactive' as const, reason, target },
    });
    if (target.entityType === page.entityType && target.entityId === page.entityId) return inactive('target_self');
    const fact = inLanguage(facts.get(pageKey(target)), language);
    if (fact === undefined || !fact.exists) return inactive('target_missing');
    if (fact.logicalPath === null) return inactive('target_unavailable');
    if (!fact.isHome) {
      const chain = chainOf(targetRows, target, channel.id, language);
      if (walkedRobots(chain)?.index === false) return inactive('target_noindex');
      if (walkedCanonical(chain) !== null) return inactive('target_canonicalised');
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

  /**
   * §4 step 3.2 — one `entitiesAtPaths` call per present source that has a `seoEntityType` and the
   * member, for every item together; none without an item. A holder by its current address wins over
   * one by a former key; otherwise the first answer, in the registry's order, stands.
   */
  private async pathHolders(
    channel: DirectiveChannel,
    items: readonly { languageCode: string; logicalPath: string }[],
  ): Promise<Map<string, PathHolder>> {
    const out = new Map<string, PathHolder>();
    if (items.length === 0) return out;
    const sources = this.deps.pathSources().filter((source) => source.seoEntityType !== undefined && source.entitiesAtPaths !== undefined);
    if (sources.length === 0) return out;
    const sourceChannel: SitemapSourceChannel = {
      id: channel.id,
      code: channel.code,
      defaultLanguage: channel.defaultLanguage,
      languages: channelUrlLanguages(channel).map((language) => ({ languageCode: language.languageCode, prefix: language.prefixed ? language.prefix : null })),
    };
    const answers = await Promise.all(sources.map((source) => source.entitiesAtPaths!(sourceChannel, items)));
    answers.forEach((answer, index) => {
      const entityType = sources[index]!.seoEntityType!;
      for (const [key, held] of answer) {
        const previous = out.get(key);
        if (previous === undefined || (previous.class === 'former' && held.class === 'live')) {
          out.set(key, { target: { entityType, entityId: held.entityId }, class: held.class });
        }
      }
    });
    return out;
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

  /** Which of these CMS pages the channel shows at `/`: its directives have no effect (§3). */
  private async homeCmsPages(entityIds: readonly string[], homeSlug: Lazy<string>): Promise<Set<string>> {
    if (!this.deps.isPresent('cms')) return new Set();
    const home = normaliseSlug(await homeSlug.get());
    if (home === '') return new Set();
    const pages = await this.deps.cmsPages().findByIds([...entityIds]);
    return new Set(pages.filter((page) => normaliseSlug(page.slug) === home).map((page) => page.id));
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
