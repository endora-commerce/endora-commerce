import type { ProductAudience } from '@endora-commerce/contracts';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';

/**
 * Feature 163 (`specs/163-product-data-scopes/contracts/product-scopes.md` §4) —
 * effective availability restated as SQL, for the statements a page is cut from
 * (issue #151).
 *
 * The rule itself is `isProductEffectivelyAvailable` in
 * `@endora-commerce/contracts`; this file is its SQL twin, and
 * `backend/test/integration/catalog/availability-parity.test.ts` holds the two
 * equal over a generated grid of status × window × audience × buyer.
 *
 * **Descriptions, never `raw()` fragments.** MikroORM registers a fragment in a
 * process-wide cache the moment it is used as a key and releases it only when a
 * statement consumes it, so the caller turns these into keys in the very
 * expression that executes them (`catalog-query.service.ts`' own rule).
 */

/**
 * One condition of a statement over `products`: SQL over the alias the ORM (or
 * the caller's own `from products <alias>`) settles on, and the values its `?`
 * placeholders bind, in order.
 */
export interface ListingCondition {
  sql: (alias: string) => string;
  params: unknown[];
}

/**
 * An availability condition in its two forms. As a {@link ListingCondition} it is a filter
 * evaluated row by row, for a statement that stops at a limit. {@link joined} is the same rule for
 * a statement that wants **every** matching row: the scope tables join the caller's `products`
 * once, so the planner may hash them. Issue #2845 measured a whole channel (290 432 ids) at 965 ms
 * joined and 1 731 ms filtered, and a 25-row listing page the other way round, ~1 ms against ~2 s.
 */
export interface AvailabilityCondition extends ListingCondition {
  joined: (alias: string) => {
    /** Goes right after `from products <alias>`. Keyed joins: no row is multiplied. */
    joins: ListingFragment;
    where: ListingFragment;
  };
}

/** The columns of `products` an availability condition reads, for a statement that names its columns. */
export const AVAILABILITY_PRODUCT_COLUMNS = [
  'id',
  'deleted_at',
  'archived_at',
  'status',
  'visibility',
  'allowed_organization_ids',
  'publish_from',
  'publish_until',
] as const;

/** SQL with its alias already settled, and the values its `?` placeholders bind, in order. */
export interface ListingFragment {
  sql: string;
  params: unknown[];
}

/** Where an availability question is asked, with the channel's languages already known. */
export interface AvailabilitySqlScope {
  channelId: string;
  /** Already resolved by `resolveScopeLanguage` (or the channel default for an operator). */
  languageCode: string;
  /** The channel's current content languages — read from the channel record, never from the client. */
  channelLanguages: readonly string[];
  audience: ProductAudience;
  now: Date;
}

/**
 * `isProductVisibleTo`, as SQL, over two expressions — the visibility and the
 * allow-list in force. The `case` follows the predicate branch for branch: a
 * non-empty allow-list decides on its own, then `organization_restricted`,
 * then `logged_in_only`, so a fourth visibility value falls to `else true`
 * exactly as it falls to the predicate's last `return`. `@>` containment over
 * the JSONB array, so the organisation has to be one of its elements rather
 * than a substring of the serialised bag. An allow-list that is not an array
 * reads as "no allow-list".
 *
 * The one statement of the audience rule in this module's listing reads, over
 * the channel-effective columns {@link availabilityCondition} hands it.
 */
export function audienceCaseSql(
  visibilityExpr: string,
  allowedExpr: string,
  audience: ProductAudience,
): { sql: string; params: unknown[] } {
  const onAllowList = audience.organizationId !== null;
  return {
    sql:
      `(case ` +
      `when (case when jsonb_typeof(${allowedExpr}) = 'array' ` +
      `then jsonb_array_length(${allowedExpr}) else 0 end) > 0 ` +
      `then ${onAllowList ? `${allowedExpr} @> ?::jsonb` : 'false'} ` +
      `when ${visibilityExpr} = 'organization_restricted' then false ` +
      `when ${visibilityExpr} = 'logged_in_only' then ${audience.authenticated ? 'true' : 'false'} ` +
      `else true end)`,
    params: onAllowList ? [JSON.stringify([audience.organizationId])] : [],
  };
}

/** A condition no row satisfies — an answer, not an error. */
const NOTHING: AvailabilityCondition = {
  sql: () => 'false',
  params: [],
  joined: () => ({ joins: { sql: '', params: [] }, where: { sql: 'false', params: [] } }),
};

/**
 * FR-001 as one condition over the `products` alias: not deleted, not archived,
 * a member of the channel (the kernel's membership subquery — Constitution XII),
 * the language offered by the channel, effectively on at (C, L), inside the
 * effective window at `now` (inclusive at both ends, K4), and admitted by the
 * effective audience rule.
 *
 * Whether the channel offers L is constant for the request, so it is decided
 * here rather than in SQL: a language the channel does not offer matches
 * nothing. That is also how an orphaned channel × language row is ignored — it
 * is never read for a pair that fails the test (FR-015).
 *
 * The channel and channel × language rows are read by keyed left joins inside
 * one correlated `exists`, so the statement stays a filter over the caller's own
 * `from products` and adds no row multiplication. See {@link bothForms}
 * for why that `exists` must not read `products` again.
 */
export function availabilityCondition(
  scope: AvailabilitySqlScope,
  membership: Pick<SalesChannelMembershipPort, 'entityIdsInChannelSubquery'>,
): AvailabilityCondition {
  if (!scope.channelLanguages.includes(scope.languageCode)) return NOTHING;
  const inChannel = membership.entityIdsInChannelSubquery(scope.channelId, 'product');
  return bothForms(
    (alias) => ({
      sql:
        `${alias}.deleted_at is null and ${alias}.archived_at is null ` +
        `and ${alias}.id in (${inChannel.sql})`,
      params: inChannel.params,
    }),
    effectiveScope(scope, { perLanguage: true }),
  );
}

/**
 * Spec 202 FR-090, FR-091 (`ProductAvailabilityScope.admitRuleExcluded`, research R-24) — the
 * condition a product the channel's website rule leaves out is re-judged by, **as if it were on
 * that channel**: {@link availabilityCondition} without the membership clause, and with the
 * effective **channel** status `coalesce(channel cell, global)` — a channel × language status is
 * never read (owner H2 A, N1). Deletion, archive, the channel's languages, the publication window
 * and the audience apply exactly as for a member (9b-C1).
 *
 * Only for ids `productRuleGovernancePort.excludedOnlyByRule` has admitted: on its own it would
 * answer a non-member of any channel.
 */
export function ruleExcludedAvailabilityCondition(scope: AvailabilitySqlScope): AvailabilityCondition {
  if (!scope.channelLanguages.includes(scope.languageCode)) return NOTHING;
  return bothForms(
    (alias) => ({ sql: `${alias}.deleted_at is null and ${alias}.archived_at is null`, params: [] }),
    effectiveScope(scope, { perLanguage: false }),
  );
}

type Fragment = (alias: string) => ListingFragment;

/** Aliases the two forms use themselves: a caller's own would be shadowed and silently misread. */
const RESERVED_ALIASES: ReadonlySet<string> = new Set(['c', 'cl', 'one']);

function assertCallerAlias(alias: string): void {
  if (RESERVED_ALIASES.has(alias.toLowerCase())) {
    throw new Error(`availability condition: the alias "${alias}" is reserved; name the products row otherwise`);
  }
}

/**
 * One rule, two shapes: `own` reads the product row alone, `effective` needs the scope rows.
 *
 * **The filter must not read `products` again** (issue #2845). An `exists` over a second
 * `products` is one the planner may turn into a join, and it cannot estimate these expressions: it
 * expected 85 of 300 000 products to pass where 260 771 did, so it evaluated the whole catalogue
 * before sorting out one page. The outer references inside the left joins keep the `exists` a
 * filter evaluated per candidate row, so a listing walks `products_created_at_index` and stops
 * once its page is full.
 */
function bothForms(own: Fragment, effective: { joins: Fragment; where: Fragment }): AvailabilityCondition {
  const filter = (alias: string): ListingFragment => {
    assertCallerAlias(alias);
    const [ownPart, joins, where] = [own(alias), effective.joins(alias), effective.where(alias)];
    return {
      sql: `(${ownPart.sql} and exists (select 1 from (select 1) as one ${joins.sql} where ${where.sql}))`,
      params: [...ownPart.params, ...joins.params, ...where.params],
    };
  };
  return {
    sql: (alias) => filter(alias).sql,
    // The same values are bound whatever the alias.
    params: filter('p').params,
    joined: (alias) => {
      assertCallerAlias(alias);
      const [ownPart, where] = [own(alias), effective.where(alias)];
      return {
        joins: effective.joins(alias),
        where: { sql: `(${ownPart.sql} and ${where.sql})`, params: [...ownPart.params, ...where.params] },
      };
    },
  };
}

/**
 * The effective status, window and audience at (C, L): the keyed left joins to the channel and
 * channel × language rows, and the predicate over them and the caller's product row.
 * `perLanguage: false` drops the channel × language row: the status is the channel's.
 */
function effectiveScope(
  scope: AvailabilitySqlScope,
  options: { perLanguage: boolean },
): { joins: Fragment; where: Fragment } {
  const now = scope.now.toISOString();
  return {
    joins: (alias) => ({
      sql:
        `left join product_channel_scopes c on c.product_id = ${alias}.id and c.sales_channel_id = ?` +
        (options.perLanguage
          ? ` left join product_channel_language_scopes cl ` +
            `on cl.product_id = ${alias}.id and cl.sales_channel_id = ? and cl.language_code = ?`
          : ''),
      params: [scope.channelId, ...(options.perLanguage ? [scope.channelId, scope.languageCode] : [])],
    }),
    where: (alias) => {
      const audience = audienceCaseSql(
        `(case when c.visibility is not null then c.visibility else ${alias}.visibility end)`,
        `(case when c.visibility is not null then c.allowed_organization_ids else ${alias}.allowed_organization_ids end)`,
        scope.audience,
      );
      const windowFrom = `(case when c.window_overridden then c.publish_from else ${alias}.publish_from end)`;
      const windowUntil = `(case when c.window_overridden then c.publish_until else ${alias}.publish_until end)`;
      const status = options.perLanguage
        ? `coalesce(cl.status, c.status, ${alias}.status)`
        : `coalesce(c.status, ${alias}.status)`;
      return {
        sql:
          `${status} = 'active' ` +
          `and (${windowFrom} is null or ${windowFrom} <= ?::timestamptz) ` +
          `and (${windowUntil} is null or ?::timestamptz <= ${windowUntil}) ` +
          `and ${audience.sql}`,
        params: [now, now, ...audience.params],
      };
    },
  };
}
