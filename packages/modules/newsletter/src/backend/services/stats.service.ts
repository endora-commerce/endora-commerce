import type { EntityManager } from '@mikro-orm/postgresql';
import { isUuidShape, type CampaignStats } from '@endora-commerce/contracts';

function rate(n: number, d: number): number {
  return d > 0 ? Math.round((n / d) * 1000) / 1000 : 0;
}

/** Campaign / automation engagement statistics (feature 048, US6). */
export class NewsletterStatsService {
  constructor(private readonly emFactory: () => EntityManager) {}

  async campaignStats(campaignId: string): Promise<CampaignStats> {
    const em = this.emFactory();
    // A malformed id names no campaign: nothing was sent, as for an unknown one (issue #781).
    const known = isUuidShape(campaignId);
    const { sent, failed, skipped, opened, clicked } = known
      ? await this.counts(em, campaignId)
      : { sent: 0, failed: 0, skipped: 0, opened: 0, clicked: 0 };

    return {
      sent,
      delivered: sent,
      failed,
      skipped,
      opened,
      clicked,
      openRate: rate(opened, sent),
      clickRate: rate(clicked, sent),
      perLinkClicks: known ? await this.perLink(em, campaignId) : [],
    };
  }

  /**
   * `opened` and `clicked` count sent e-mails only, the ones the rates divide by. An event counts as
   * an open beside `opened_at`: until 0.117.0 that column stayed empty (issue #3245), and a click
   * without an open means that the reader's mail client did not load the image.
   */
  private async counts(
    em: EntityManager,
    campaignId: string,
  ): Promise<{ sent: number; failed: number; skipped: number; opened: number; clicked: number }> {
    const rows = (await em.getConnection().execute(
      `select count(*) filter (where r.status = 'sent')::int as sent,
              count(*) filter (where r.status in ('failed', 'bounced', 'complained'))::int as failed,
              count(*) filter (where r.status = 'skipped')::int as skipped,
              count(*) filter (
                where r.status = 'sent'
                  and (r.opened_at is not null
                       or exists (select 1
                                    from newsletter_engagement_events e
                                   where e.send_record_id = r.id and e.type in ('open', 'click')))
              )::int as opened,
              count(*) filter (where r.status = 'sent' and r.click_count > 0)::int as clicked
         from newsletter_send_records r
        where r.campaign_id = ?`,
      [campaignId],
      'all',
      em.getTransactionContext(),
    )) as Array<{ sent: number; failed: number; skipped: number; opened: number; clicked: number }>;
    return rows[0]!;
  }

  private async perLink(em: EntityManager, campaignId: string): Promise<Array<{ url: string; clicks: number }>> {
    return (await em.getConnection().execute(
      `select coalesce(e.url, '') as url, count(*)::int as clicks
         from newsletter_engagement_events e
         join newsletter_send_records r on r.id = e.send_record_id
        where r.campaign_id = ? and e.type = 'click'
        group by coalesce(e.url, '')
        order by clicks desc, url`,
      [campaignId],
      'all',
      em.getTransactionContext(),
    )) as Array<{ url: string; clicks: number }>;
  }
}
