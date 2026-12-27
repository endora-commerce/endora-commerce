import type { EntityManager } from '@mikro-orm/postgresql';
import type { CampaignAudienceEstimate, CampaignTargetType } from '@endora-commerce/contracts';
import type { NewsletterCampaign } from '../entities/newsletter-campaign.entity.js';

/**
 * Two rules on top of the chosen audience (issue #3176). Each reads what was
 * recorded when the subscriber signed up; who has no such record is left out.
 */
export interface AudienceFilters {
  /** An active marketing consent given in this sales channel. */
  channelId?: string;
  /** The subscriber's own language. */
  language?: string;
}

export interface AudienceTarget extends AudienceFilters {
  type: CampaignTargetType;
  tagIds?: string[];
  /** Campaign id, required for `group` targeting unless `subscriberIds` is given. */
  campaignId?: string;
  /** The members of a manual group that is not saved yet. */
  subscriberIds?: string[];
}

type Predicate = { readonly sql: string; readonly params: readonly unknown[] };

/** The filters a campaign has switched on. */
export function campaignFilters(
  c: Pick<NewsletterCampaign, 'salesChannelId' | 'language' | 'audienceByChannel' | 'audienceByLanguage'>,
): AudienceFilters {
  return {
    ...(c.audienceByChannel && c.salesChannelId ? { channelId: c.salesChannelId } : {}),
    ...(c.audienceByLanguage ? { language: c.language } : {}),
  };
}

/** The audience of a saved campaign. */
export function campaignTarget(c: NewsletterCampaign): AudienceTarget {
  return { type: c.targetType, tagIds: c.targetTagIds, campaignId: c.id, ...campaignFilters(c) };
}

const GIVEN = `c.subscriber_id = s.id and c.type = 'marketing' and c.withdrawn_at is null`;

const channelFilter = (channelId: string): Predicate => ({
  sql: `exists (select 1 from newsletter_subscriber_consents c where ${GIVEN} and c.sales_channel_id = ?)`,
  params: [channelId],
});

const languageFilter = (language: string): Predicate => ({ sql: 's.language = ?', params: [language] });

const and = (...predicates: readonly Predicate[]): Predicate => ({
  sql: predicates.map((p) => p.sql).join(' and '),
  params: predicates.flatMap((p) => p.params),
});

function filterPredicates(filters: AudienceFilters): Predicate[] {
  return [
    ...(filters.channelId !== undefined ? [channelFilter(filters.channelId)] : []),
    ...(filters.language !== undefined ? [languageFilter(filters.language)] : []),
  ];
}

/**
 * Resolves a campaign/automation target to the set of eligible subscriber ids
 * (feature 048, US2). Eligibility = `status = 'active'` AND not present in
 * `newsletter_suppressions` (the suppression list overrides all targeting —
 * FR-015/035). Pending/unsubscribed/deactivated subscribers are excluded by the
 * status filter. The filters narrow every kind of target, a manual group too.
 */
export class NewsletterAudienceResolver {
  constructor(private readonly emFactory: () => EntityManager) {}

  async resolve(target: AudienceTarget): Promise<string[]> {
    const chosen = this.#chosen(target);
    if (!chosen) return [];
    const where = and(chosen, ...filterPredicates(target));
    const rows = (await this.#execute(`select s.id from newsletter_subscribers s where ${where.sql}`, where.params)) as Array<{
      id: string;
    }>;
    return rows.map((r) => r.id);
  }

  /**
   * How many subscribers {@link resolve} would return for `target` right now —
   * the figure the admin's send confirmation names (issue #1462) — and how many
   * of the chosen audience a filter leaves out because the channel or the
   * language is unknown. The same predicates as the dispatch, so the two cannot
   * disagree about who is reachable.
   */
  async estimate(target: AudienceTarget): Promise<CampaignAudienceEstimate> {
    const chosen = this.#chosen(target);
    if (!chosen) return { count: 0, leftOut: { channelUnknown: 0, languageUnknown: 0 } };
    const filters = filterPredicates(target);
    const reached = filters.length > 0 ? and(...filters) : { sql: 'true', params: [] };
    const channelUnknown: Predicate =
      target.channelId === undefined
        ? { sql: 'false', params: [] }
        : {
            sql: `exists (select 1 from newsletter_subscriber_consents c where ${GIVEN} and c.sales_channel_id is null)
                  and not ${channelFilter(target.channelId).sql}`,
            params: [target.channelId],
          };
    const languageUnknown = target.language === undefined ? 'false' : 's.language is null';
    const [row] = (await this.#execute(
      `select count(*) filter (where ${reached.sql})::int as count,
              count(*) filter (where ${channelUnknown.sql})::int as channel_unknown,
              count(*) filter (where ${languageUnknown})::int as language_unknown
         from newsletter_subscribers s where ${chosen.sql}`,
      [...reached.params, ...channelUnknown.params, ...chosen.params],
    )) as Array<{ count: number; channel_unknown: number; language_unknown: number }>;
    return {
      count: Number(row?.count ?? 0),
      leftOut: { channelUnknown: Number(row?.channel_unknown ?? 0), languageUnknown: Number(row?.language_unknown ?? 0) },
    };
  }

  /** Whether one subscriber still passes the filters, asked again right before the e-mail. */
  async passes(filters: AudienceFilters, subscriberId: string): Promise<boolean> {
    const predicates = filterPredicates(filters);
    if (predicates.length === 0) return true;
    const where = and({ sql: 's.id = ?', params: [subscriberId] }, ...predicates);
    return (await this.#execute(`select 1 from newsletter_subscribers s where ${where.sql}`, where.params)).length > 0;
  }

  /** The audience before the filters, or `null` when the target can match nobody. */
  #chosen(target: AudienceTarget): Predicate | null {
    const reachable: Predicate = {
      sql: `s.status = 'active' and not exists (select 1 from newsletter_suppressions sup where sup.email = s.email)`,
      params: [],
    };
    if (target.type === 'tag' || target.type === 'tag_list') {
      const tagIds = target.tagIds ?? [];
      if (tagIds.length === 0) return null;
      return and(reachable, {
        sql: `exists (select 1 from newsletter_subscriber_tags st where st.subscriber_id = s.id and st.tag_id in (${placeholders(tagIds)}))`,
        params: tagIds,
      });
    }
    if (target.type === 'group' && target.subscriberIds) {
      if (target.subscriberIds.length === 0) return null;
      return and(reachable, { sql: `s.id in (${placeholders(target.subscriberIds)})`, params: target.subscriberIds });
    }
    if (target.type === 'group') {
      if (!target.campaignId) return null;
      return and(reachable, {
        sql: `exists (select 1 from newsletter_campaign_subscribers cs where cs.subscriber_id = s.id and cs.campaign_id = ?)`,
        params: [target.campaignId],
      });
    }
    return reachable;
  }

  async #execute(sql: string, params: readonly unknown[]): Promise<unknown[]> {
    const em = this.emFactory();
    return (await em.getConnection().execute(sql, [...params], 'all', em.getTransactionContext())) as unknown[];
  }
}

function placeholders(values: readonly unknown[]): string {
  return values.map(() => '?').join(', ');
}
