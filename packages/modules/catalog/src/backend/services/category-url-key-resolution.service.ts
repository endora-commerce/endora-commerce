import type { EntityManager } from '@mikro-orm/postgresql';
import {
  CATEGORY_URL_KEY_MAX,
  ERROR_CODES,
  categoryLogicalPath,
  categoryPath,
  categoryUrlKeySchema,
  normaliseCategoryUrlKey,
  resolveScopeLanguage,
  toScopeChannel,
  type CategoryKeyResolution,
  type ScopeChannel,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import { categoriesShownInChannel } from './category-channel-scope.js';
import { liveCategoryKeysAt } from './category-storefront-paths.js';
import { channelUrlFactsOf } from './channel-url-facts.js';
import { effectiveKeyAt, type KeyRowLike } from './url-key.service.js';

/**
 * Feature 214 (T026; `contracts/storefront-api.md` §2; research R-4, R-14, R-21) — which category
 * a storefront key names at (sales channel C, language L), or where it redirects. The category twin
 * of `UrlKeyResolutionService`.
 *
 * Inside the key grammar, in order: (1) the reachable category whose **effective** key at (C, L) is
 * the key is served; (2) a reachable category for which it is **another current key** at (C, L) — its
 * Global key or its Channel key, overridden at L — answers 308 to the effective address; (3) one whose
 * effective key at another language **the channel offers** is the key answers 307 to its address at
 * L; (4) else 404 `CATEGORY_NOT_FOUND`. A Channel × language row of a language the channel no longer
 * offers is reached by no step (review N2).
 *
 * Outside the grammar: (5) the exact spelling the upgrade recorded
 * (`category_upgrade_slug_renames.old_slug`, `legacy_redirect` on, never disabled) answers 308 to
 * its category's effective address at (C, L), computed now (ruling OQ-5, conditions 1 and 2). A
 * recorded spelling that matches but is switched off, or whose category is deleted or unreachable,
 * answers 404 **and ends the resolve** — it never falls through to the fold, which could otherwise
 * redirect it to another category holding the case-equal key (R-4 step 5, R-21 point 3); (6)
 * else the NFC + lower-case spelling, when inside the grammar, answers the redirect steps 1–3 give
 * it — a case variant is redirected to its canonical spelling, never served (review N1); (7) else
 * 404. The legacy step precedes the fold because the two can disagree (`Akcesoria` and `akcesoria`
 * were two categories before the upgrade).
 *
 * "Reachable" is the tree's rule — live, active, every ancestor active — decided before any answer
 * naming the category, so an unreachable category's key answers exactly the absent key's 404. No
 * step reads `seo` or `url_redirects` (FR-009; ruling OQ-5 condition 5).
 *
 * Cost (research R-14): one statement per key looked up — the holder, its reachability and its key
 * rows on C together; a key outside the grammar costs the legacy statement first. A key no category
 * can hold (empty, over {@link CATEGORY_URL_KEY_MAX} code points, a `/` or a control character) is
 * refused before any read.
 */

/** What the resolve reads of the request: the kernel-resolved channel and the request language. */
export interface CategoryResolveContext {
  resolvedChannel: {
    id: string;
    code: string;
    defaultLanguage: string;
    languages?: readonly string[] | undefined;
    prefixDefaultLanguage?: boolean | undefined;
  };
  /** The channel language `Accept-Language` picked, when the request sent one. */
  preferredLanguage?: string | undefined;
}

interface Holder {
  id: string;
  slug: string;
  reachable: boolean;
  rows: Array<{ languageCode: string | null; key: string }>;
}

/** A category a recorded legacy spelling names, and whether that spelling still leads to it. */
interface LegacyHolder extends Holder {
  open: boolean;
}

/** How far up the ancestry the reachability walk goes before it calls a chain a cycle. */
const MAX_ANCESTRY = 1_000;

/**
 * The holders, then whether each is reachable (walked **up** its ancestry: a missing, deleted or
 * inactive ancestor, or a cycle, ends the walk short of a root) and its key rows on the channel.
 */
const HOLDER_ANSWER = (holders: string, extra = '', shown = 'true'): string => `with recursive "holder" as (${holders}),
  "up" ("start", "parent", "depth") as (
    select h."id", c."parent_category_id", 0 from "holder" h join "categories" c on c."id" = h."id" and c."is_active"
    union all
    select u."start", p."parent_category_id", u."depth" + 1 from "up" u
      join "categories" p on p."id" = u."parent" and p."deleted_at" is null and p."is_active"
     where u."depth" < ${MAX_ANCESTRY}
  )
  select h."id"::text as "id", h."slug",${extra}
         (exists (select 1 from "up" u where u."start" = h."id" and u."parent" is null) and ${shown}) as "reachable",
         coalesce((select json_agg(json_build_object('languageCode', k."language_code", 'key', k."key"))
                     from "category_url_keys" k where k."category_id" = h."id" and k."sales_channel_id" = ?), '[]'::json) as "rows"
    from "holder" h`;

/**
 * Every live category holding `key` on the channel: as its Global key or as a key row there.
 *
 * Two indexed lookups joined by `union`, not one `slug = ? or id in (…)`: the `or` cannot use
 * either index, and its row estimate (a seq scan's) carried into the recursive walk pushed the
 * plan's cost over `jit_above_cost`, so every resolve paid ~300 ms of JIT compilation for a
 * sub-millisecond query (T036 bench).
 */
const BY_KEY = (shown?: string): string =>
  HOLDER_ANSWER(
    `select c."id", c."slug" from "categories" c
     where c."deleted_at" is null and c."slug" = ?
    union
    select c."id", c."slug" from "category_url_keys" k
      join "categories" c on c."id" = k."category_id" and c."deleted_at" is null
     where k."sales_channel_id" = ? and k."key" = ?`,
    '',
    shown,
  );

/**
 * Every category an exact legacy spelling was recorded for (ruling OQ-5), switched off or not: the
 * resolve branches on `open` and `reachable`, so a matched spelling that no longer leads anywhere
 * is told apart from a spelling nobody recorded.
 */
const BY_LEGACY_SPELLING = (shown?: string): string =>
  HOLDER_ANSWER(
  `select c."id", c."slug",
          bool_or(r."legacy_redirect" and r."legacy_redirect_disabled_at" is null and c."deleted_at" is null) as "open"
     from "category_upgrade_slug_renames" r
     join "categories" c on c."id" = r."category_id"
    where r."old_slug" = ?
    group by c."id", c."slug"`,
  ` h."open",`,
  shown,
);

/** A key no category can hold: refused before any read. */
function cannotBeAKey(key: string): boolean {
  return key.length === 0 || [...key].length > CATEGORY_URL_KEY_MAX || /[/\u0000-\u001f\u007f]/.test(key);
}

export class CategoryUrlKeyResolutionService {
  constructor(
    private readonly emFactory: () => EntityManager,
    /**
     * Issue #2680 — the kernel's channel-membership accessor: a category the request's channel
     * does not show (`categoriesShownInChannel`) is no holder's answer, so it is a 404 as an
     * unreachable one is. A service built without it refuses to answer, as `CatalogQueryService`
     * does, rather than answering by reachability alone (#2871 review).
     */
    private readonly membership?: Pick<SalesChannelMembershipPort, 'entityIdsInChannelSubquery'>,
  ) {}

  /** The holder query with the channel rule folded into `reachable`, and its parameters. */
  #query(build: (shown?: string) => string, channelId: string, params: unknown[]): [string, unknown[]] {
    if (this.membership === undefined) {
      throw new Error(
        'CategoryUrlKeyResolutionService: the channel-membership port is not wired — a key cannot be ' +
          'resolved without the channel rule (issue #2680).',
      );
    }
    const shown = categoriesShownInChannel(this.membership, channelId);
    // The holder CTE's parameters come first, then the select list's: the rule, then the channel
    // of the key rows (the last parameter of every holder query).
    const channelParam = params[params.length - 1];
    return [build(shown.sql('h')), [...params.slice(0, -1), ...shown.params, channelParam]];
  }

  /**
   * `GET /api/v1/catalog/categories/resolve/:key` (storefront-api §2). `requestedLanguage` is the
   * `?language=` tag when the request sent one; L is the channel language it names, else the one
   * `Accept-Language` picked, else the channel default — never a refusal (re-review N-A).
   */
  async resolve(key: string, ctx: CategoryResolveContext, requestedLanguage?: string): Promise<CategoryKeyResolution> {
    if (cannotBeAKey(key)) throw notFound();
    const channel = toScopeChannel(ctx.resolvedChannel);
    const languageCode = resolveScopeLanguage(channel, requestedLanguage ?? ctx.preferredLanguage);
    const em = this.emFactory();

    if (categoryUrlKeySchema.safeParse(key).success) {
      const answer = this.#answer(await this.#holders(em, ...this.#query(BY_KEY, channel.id, [key, channel.id, key, channel.id])), key, channel, languageCode, ctx);
      if (answer) return answer;
      throw notFound();
    }

    // Step 5 — the spelling the upgrade recorded, matched exactly. Once matched it decides: a
    // spelling switched off, or whose category is gone or unreachable, is 404 — never folded.
    const recorded = await this.#holders<LegacyHolder>(em, ...this.#query(BY_LEGACY_SPELLING, channel.id, [key, channel.id]));
    if (recorded.length > 0) {
      const legacy = recorded.find((holder) => holder.open && holder.reachable);
      if (!legacy) throw notFound();
      const effective = effectiveKeyAt(keyRows(legacy, channel.id), legacy.slug, channel.id, languageCode);
      return this.#redirect(effective, languageCode, ctx, true);
    }

    // Step 6 — a case (or NFC) variant of a key inside the grammar: that key's answer, as a redirect.
    const folded = normaliseCategoryUrlKey(key);
    if (folded !== key && categoryUrlKeySchema.safeParse(folded).success) {
      const answer = this.#answer(await this.#holders(em, ...this.#query(BY_KEY, channel.id, [folded, channel.id, folded, channel.id])), folded, channel, languageCode, ctx);
      if (answer?.kind === 'category') return this.#redirect(answer.key, languageCode, ctx, true);
      if (answer) return answer;
    }
    throw notFound();
  }

  async #holders<T extends Holder = Holder>(em: EntityManager, query: string, params: unknown[]): Promise<T[]> {
    const rows = await em.execute<T[]>(query, params);
    return rows.map((row) => ({ ...row, rows: typeof row.rows === 'string' ? (JSON.parse(row.rows) as Holder['rows']) : (row.rows ?? []) }));
  }

  /** Steps 1–3 over the reachable holders of `key`; `null` = no answer (step 4). */
  #answer(
    holders: readonly Holder[],
    key: string,
    channel: ScopeChannel,
    languageCode: string,
    ctx: CategoryResolveContext,
  ): CategoryKeyResolution | null {
    const reachable = holders.filter((holder) => holder.reachable);
    // I-1 – I-3 make the holder unique; the steps' order still decides if data ever disagrees.
    for (const holder of reachable) {
      const rows = keyRows(holder, channel.id);
      if (effectiveKeyAt(rows, holder.slug, channel.id, languageCode) === key) {
        return { kind: 'category', categoryId: holder.id, key, globalKey: holder.slug, paths: pagePaths(rows, holder.slug, channel, languageCode, ctx) };
      }
    }
    for (const holder of reachable) {
      const rows = keyRows(holder, channel.id);
      if (liveCategoryKeysAt(rows, holder.slug, channel.id, languageCode).has(key)) {
        return this.#redirect(effectiveKeyAt(rows, holder.slug, channel.id, languageCode), languageCode, ctx, true);
      }
    }
    for (const holder of reachable) {
      const rows = keyRows(holder, channel.id);
      const elsewhere = channel.languages.some((other) => other !== languageCode && effectiveKeyAt(rows, holder.slug, channel.id, other) === key);
      if (elsewhere) return this.#redirect(effectiveKeyAt(rows, holder.slug, channel.id, languageCode), languageCode, ctx, false);
    }
    return null;
  }

  #redirect(effective: string, languageCode: string, ctx: CategoryResolveContext, permanent: boolean): CategoryKeyResolution {
    return {
      kind: 'redirect',
      key: effective,
      languageCode,
      path: categoryPath({ key: effective, languageCode, channel: channelUrlFactsOf(ctx.resolvedChannel) }),
      permanent,
    };
  }
}

function notFound(): HttpError {
  return new HttpError(404, ERROR_CODES.CATEGORY_NOT_FOUND, 'Category not found.');
}

function keyRows(holder: Holder, channelId: string): KeyRowLike[] {
  return holder.rows.map((row) => ({ salesChannelId: channelId, languageCode: row.languageCode, key: row.key }));
}

/** The page's canonical at (C, L), one alternate per channel language, and `x-default` (storefront-api §2). */
function pagePaths(rows: readonly KeyRowLike[], slug: string, channel: ScopeChannel, languageCode: string, ctx: CategoryResolveContext) {
  const facts = channelUrlFactsOf(ctx.resolvedChannel);
  const at = (language: string): string => categoryPath({ key: effectiveKeyAt(rows, slug, channel.id, language), languageCode: language, channel: facts });
  return {
    canonical: at(languageCode),
    alternates: channel.languages.map((language) => ({ languageCode: language, path: at(language) })),
    xDefault: categoryLogicalPath(effectiveKeyAt(rows, slug, channel.id, channel.defaultLanguage)),
  };
}
