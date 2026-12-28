import type { EntityManager } from '@mikro-orm/postgresql';
import type { CampaignAudienceEstimate, CampaignTargetType } from '@endora-commerce/contracts';
import type { NewsletterCampaign } from '../entities/newsletter-campaign.entity.js';

/** What a campaign or an automation says about its audience beyond who is chosen (issue #3176). */
export interface AudienceRules {
  /** The sales channel in whose name the e-mail goes out; `null` is the default one. */
  salesChannelId: string | null;
  /** Only subscribers with an active marketing consent given in that channel. */
  byChannel?: boolean;
  /** Only subscribers whose own language is this one. */
  language?: string;
}

export interface AudienceTarget extends AudienceRules {
  type: CampaignTargetType;
  tagIds?: string[];
  /** Campaign id, required for `group` targeting unless `subscriberIds` is given. */
  campaignId?: string;
  /** The members of a manual group that is not saved yet. */
  subscriberIds?: string[];
}

type Predicate = { readonly sql: string; readonly params: readonly unknown[] };

/** The rules of a campaign. */
export function campaignRules(
  c: Pick<NewsletterCampaign, 'salesChannelId' | 'language' | 'audienceByChannel' | 'audienceByLanguage'>,
): AudienceRules {
  return {
    salesChannelId: c.salesChannelId ?? null,
    byChannel: c.audienceByChannel,
    ...(c.audienceByLanguage ? { language: c.language } : {}),
  };
}

/** The audience of a saved campaign. */
export function campaignTarget(
  c: Pick<
    NewsletterCampaign,
    'id' | 'targetType' | 'targetTagIds' | 'salesChannelId' | 'language' | 'audienceByChannel' | 'audienceByLanguage'
  >,
): AudienceTarget {
  return { type: c.targetType, tagIds: c.targetTagIds, campaignId: c.id, ...campaignRules(c) };
}

/** What active marketing consents say of one sales channel, a row per subscriber; no row is no such consent. */
const given = (channel: string, only = ''): string => `(
  select c.subscriber_id,
         coalesce(bool_or(c.sales_channel_id = ${channel}), false) as here,
         bool_or(c.sales_channel_id is null) as somewhere
    from newsletter_subscriber_consents c
   where c.type = 'marketing' and c.withdrawn_at is null ${only}
   group by c.subscriber_id) given`;

/** Every subscriber beside their consents. Grouped once, not asked per subscriber: the audience can be the whole list. */
const SUBSCRIBERS = `newsletter_subscribers s left join ${given('?::uuid')} on given.subscriber_id = s.id`;

/** A consent is given per channel, so whoever gave it only in other ones is never written to. */
export const ELSEWHERE_ONLY = `(given.subscriber_id is not null and not given.here and not given.somewhere)`;

/**
 * The same for many automations in one query, joined after an automation `a` and
 * a subscriber `s`. Its one parameter is the default channel's id.
 */
export const JOIN_CONSENTS_OF_AUTOMATION = `left join lateral ${given('coalesce(a.sales_channel_id, ?::uuid)', 'and c.subscriber_id = s.id')} on true`;

const and = (...predicates: readonly Predicate[]): Predicate => ({
  sql: predicates.map((p) => p.sql).join(' and '),
  params: predicates.flatMap((p) => p.params),
});

const channelRule = (rules: AudienceRules): Predicate => ({
  sql: rules.byChannel ? `coalesce(given.here, false)` : `not ${ELSEWHERE_ONLY}`,
  params: [],
});

const languageRule = (rules: AudienceRules): Predicate =>
  rules.language === undefined ? { sql: 'true', params: [] } : { sql: 's.language = ?', params: [rules.language] };

/** Who may get the e-mail: the one place the estimate, the plan and the check before each e-mail share. */
const passing = (rules: AudienceRules): Predicate => and(channelRule(rules), languageRule(rules));

/**
 * Resolves a campaign/automation target to the set of eligible subscriber ids
 * (feature 048, US2). Eligibility = `status = 'active'` AND not present in
 * `newsletter_suppressions` (the suppression list overrides all targeting —
 * FR-015/035). Pending/unsubscribed/deactivated subscribers are excluded by the
 * status filter. The rules narrow every kind of target, a manual group too.
 */
export class NewsletterAudienceResolver {
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly resolveDefaultChannelId: () => Promise<string | null>,
  ) {}

  async resolve(target: AudienceTarget): Promise<string[]> {
    const chosen = this.#chosen(target);
    if (!chosen) return [];
    const where = and(chosen, passing(target));
    const rows = (await this.#select('s.id', target, [], where)) as Array<{ id: string }>;
    return rows.map((r) => r.id);
  }

  /**
   * How many subscribers {@link resolve} would return for `target` right now —
   * the figure the admin's send confirmation names (issue #1462) — and how many
   * of the chosen audience are left out, each counted once, under the first
   * reason that applies.
   */
  async estimate(target: AudienceTarget): Promise<CampaignAudienceEstimate> {
    const chosen = this.#chosen(target);
    const reached = passing(target);
    const inChannel = channelRule(target);
    const byChannel = target.byChannel ? 'true' : 'false';
    const byLanguage = target.language === undefined ? 'false' : 'true';
    const [row] = chosen
      ? ((await this.#select(
          `count(*) filter (where ${reached.sql})::int as count,
           count(*) filter (where ${ELSEWHERE_ONLY})::int as other_channel,
           count(*) filter (where ${byChannel} and not given.here and given.somewhere)::int as channel_unknown,
           count(*) filter (where ${byChannel} and given.subscriber_id is null)::int as consent_missing,
           count(*) filter (where ${byLanguage} and s.language is null and ${inChannel.sql})::int as language_unknown`,
          target,
          [...reached.params, ...inChannel.params],
          chosen,
        )) as Array<Record<'count' | 'other_channel' | 'channel_unknown' | 'consent_missing' | 'language_unknown', number>>)
      : [];
    return {
      count: Number(row?.count ?? 0),
      leftOut: {
        otherChannel: Number(row?.other_channel ?? 0),
        channelUnknown: Number(row?.channel_unknown ?? 0),
        consentMissing: Number(row?.consent_missing ?? 0),
        languageUnknown: Number(row?.language_unknown ?? 0),
      },
    };
  }

  /** Whether one subscriber still passes the rules, asked again right before the e-mail. */
  async passes(rules: AudienceRules, subscriberId: string): Promise<boolean> {
    const where = and({ sql: 's.id = ?', params: [subscriberId] }, passing(rules));
    return (await this.#select('1', rules, [], where)).length > 0;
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

  async #select(columns: string, rules: AudienceRules, params: readonly unknown[], where: Predicate): Promise<unknown[]> {
    const channelId = rules.salesChannelId ?? (await this.resolveDefaultChannelId());
    const em = this.emFactory();
    return (await em
      .getConnection()
      .execute(
        `select ${columns} from ${SUBSCRIBERS} where ${where.sql}`,
        [...params, channelId, ...where.params],
        'all',
        em.getTransactionContext(),
      )) as unknown[];
  }
}

function placeholders(values: readonly unknown[]): string {
  return values.map(() => '?').join(', ');
}
