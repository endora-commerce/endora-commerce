import type { EntityManager } from '@mikro-orm/postgresql';
import { raw, type FilterQuery } from '@mikro-orm/core';
import {
  ERROR_CODES,
  NEWSLETTER_SUBSCRIBER_CSV_COLUMNS,
  csvCell,
  csvDownload,
  escapeLikePattern,
  type SubscriberConsentCsvEntry,
  type SubscriberConsentRecord,
  type CustomerNewsletterSubscriptions,
  type SubscriberDeletionProof,
  type SubscriberDetail,
  type SubscriberListQuery,
  type SubscriberListResponse,
  type SubscriberStatus,
  type SubscriberSummary,
  isUuidShape,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { makeDeactivateSubscriberCommand } from '../commands/deactivate-subscriber.command.js';
import { makeDeleteSubscriberCommand } from '../commands/delete-subscriber.command.js';
import { NewsletterSubscriberConsent } from '../entities/newsletter-subscriber-consent.entity.js';
import type { NewsletterAccountLinkService } from './account-link.service.js';
import type { NewsletterErasureNotices } from './erasure-notice.service.js';
import { erasureNoticeReaches, type SubscriberErasureArchive } from './subscriber-consent-proofs.js';
import { NewsletterSuppression } from '../entities/newsletter-suppression.entity.js';
import { NewsletterSubscriber } from '../entities/newsletter-subscriber.entity.js';
import { NewsletterTag } from '../entities/newsletter-tag.entity.js';
import { NewsletterSubscriberTag } from '../entities/newsletter-subscriber-tag.entity.js';

/** Filter fields shared by list + export (explicit `| undefined` for exactOptionalPropertyTypes). */
export interface SubscriberFilter {
  status?: SubscriberStatus | undefined;
  tag?: string | undefined;
  channel?: string | undefined;
  q?: string | undefined;
  /** Feature 196 (FR-024) — subscribers with no non-withdrawn record of this code. */
  missingConsent?: string | undefined;
  customerAccountId?: string | undefined;
}

/** How many subscriber ids one consent-record read names. */
const CONSENT_READ_CHUNK = 1000;

/** Admin subscriber list / detail / lifecycle / CSV export (feature 048, US3). */
export class NewsletterSubscriberAdminService {
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly commandBus: CommandBus,
    private readonly links: Pick<NewsletterAccountLinkService, 'runningOf' | 'verifiedBy'>,
    /**
     * Issue #3755 — where a deleted subscriber's consents go, and the notice of its address. Absent in a
     * composition that deletes nothing: {@link remove} refuses there rather than delete unarchived.
     */
    private readonly erasure?: {
      readonly proofs: SubscriberErasureArchive;
      readonly notices: Pick<NewsletterErasureNotices, 'dispatch'>;
      /** Whether the archive would keep a proof now (`consentProofArchivePort.canArchiveNewsletterProofs`). */
      readonly proofKept: () => boolean;
    },
  ) {}

  /**
   * The filter as a factory: the `missingConsent` clause is a `raw()` key, which
   * MikroORM releases once a statement consumes it, so every statement asks for
   * a fresh `where`.
   */
  private async buildWhere(
    em: EntityManager,
    query: SubscriberFilter,
  ): Promise<() => FilterQuery<NewsletterSubscriber>> {
    const where: Record<string, unknown> = {};
    if (query.status) where['status'] = query.status;
    if (query.channel) where['salesChannelId'] = query.channel;
    if (query.customerAccountId) where['customerAccountId'] = query.customerAccountId;
    if (query.q) where['email'] = { $ilike: `%${escapeLikePattern(query.q)}%` };
    if (query.tag) {
      const tag = await em.findOne(NewsletterTag, { code: query.tag });
      const links = tag ? await em.find(NewsletterSubscriberTag, { tagId: tag.id }) : [];
      where['id'] = { $in: links.map((l) => l.subscriberId) };
    }
    const missingConsent = query.missingConsent;
    return () =>
      (missingConsent === undefined
        ? { ...where }
        : {
            ...where,
            // Feature 196 (FR-024) — this module's own table, correlated with
            // the subscriber rows the scoped read already filters.
            [raw(
              (alias: string) =>
                `not exists (select 1 from "newsletter_subscriber_consents" "nsc" where "nsc"."subscriber_id" = ${alias}."id" and "nsc"."code" = ? and "nsc"."withdrawn_at" is null)`,
              [missingConsent],
            )]: [],
          }) as FilterQuery<NewsletterSubscriber>;
  }

  /**
   * The consent records of `subscriberIds`, newest first, through the scoped
   * entity manager (FR-031): a record is read only with its subscriber.
   */
  private async consentsFor(em: EntityManager, subscriberIds: string[]): Promise<Map<string, NewsletterSubscriberConsent[]>> {
    const map = new Map<string, NewsletterSubscriberConsent[]>();
    for (let start = 0; start < subscriberIds.length; start += CONSENT_READ_CHUNK) {
      const records = await em.find(
        NewsletterSubscriberConsent,
        { subscriberId: { $in: subscriberIds.slice(start, start + CONSENT_READ_CHUNK) } },
        { orderBy: { grantedAt: 'desc', code: 'asc', id: 'asc' } },
      );
      for (const record of records) {
        const list = map.get(record.subscriberId) ?? [];
        list.push(record);
        map.set(record.subscriberId, list);
      }
    }
    return map;
  }

  private async tagsFor(em: EntityManager, subscriberIds: string[]): Promise<Map<string, string[]>> {
    const map = new Map<string, string[]>();
    if (subscriberIds.length === 0) return map;
    const links = await em.find(NewsletterSubscriberTag, { subscriberId: { $in: subscriberIds } });
    const tagIds = [...new Set(links.map((l) => l.tagId))];
    const tags = await em.find(NewsletterTag, { id: { $in: tagIds } });
    const codeById = new Map(tags.map((t) => [t.id, t.code]));
    for (const link of links) {
      const code = codeById.get(link.tagId);
      if (!code) continue;
      const arr = map.get(link.subscriberId) ?? [];
      arr.push(code);
      map.set(link.subscriberId, arr);
    }
    return map;
  }

  async list(query: SubscriberListQuery): Promise<SubscriberListResponse> {
    const em = this.emFactory();
    const where = await this.buildWhere(em, query);
    const rows = await em.find(NewsletterSubscriber, where(), {
      orderBy: { createdAt: 'desc', id: 'desc' },
      limit: query.pageSize,
      offset: (query.page - 1) * query.pageSize,
    });
    const total = await em.count(NewsletterSubscriber, where());
    const tagMap = await this.tagsFor(em, rows.map((r) => r.id));
    return {
      items: rows.map((r) => this.toSummary(r, tagMap.get(r.id) ?? [])),
      page: query.page,
      pageSize: query.pageSize,
      total,
    };
  }

  /** The active and waiting subscriptions of one customer account, and the one that has only its address. */
  async forAccount(account: { readonly id: string; readonly email: string }): Promise<CustomerNewsletterSubscriptions> {
    const { owned, sameAddress } = await this.links.runningOf(account);
    const all = sameAddress ? [...owned, sameAddress] : owned;
    const tagMap = await this.tagsFor(this.emFactory(), all.map((row) => row.id));
    const summary = (row: NewsletterSubscriber): SubscriberSummary => this.toSummary(row, tagMap.get(row.id) ?? []);
    return { owned: owned.map(summary), sameAddress: sameAddress ? summary(sameAddress) : null };
  }

  async getDetail(id: string): Promise<SubscriberDetail> {
    const em = this.emFactory();
    if (!isUuidShape(id)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Subscriber not found.');
    const sub = await em.findOne(NewsletterSubscriber, { id });
    if (!sub) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Subscriber not found.');
    return this.detailOf(em, sub);
  }

  /** The `newsletter_subscriber.deactivate` Command (issue #1381): the write and its entry commit together. */
  async deactivate(id: string, expectedVersion: number): Promise<SubscriberDetail> {
    const sub = await this.commandBus.run(makeDeactivateSubscriberCommand({ subscriberId: id, expectedVersion }));
    return this.detailOf(this.emFactory(), sub);
  }

  /**
   * The `newsletter_subscriber.delete` Command (issue #1381): the delete and its entry commit together, with
   * the proof of the subscriber's consents (issue #3755); the address's notice goes after the commit.
   */
  async remove(id: string): Promise<void> {
    if (!this.erasure) throw new Error('[newsletter] a subscriber cannot be deleted without the archive of e-mail consents');
    const { noticeIds } = await this.commandBus.run(makeDeleteSubscriberCommand({ subscriberId: id, archive: this.erasure.proofs }));
    await this.erasure.notices.dispatch(noticeIds);
  }

  /**
   * Issue #3755 — what deleting this subscriber now keeps of their consents, and whether the address is told,
   * for the dialog that asks first. The same rules as the delete's: no record, nothing to keep; no usable key,
   * nothing kept; a sign-up nobody confirmed or a hard-bounced address, kept and not told.
   */
  async deletionProof(id: string): Promise<SubscriberDeletionProof> {
    const em = this.emFactory();
    if (!isUuidShape(id)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Subscriber not found.');
    const sub = await em.findOne(NewsletterSubscriber, { id });
    if (!sub) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Subscriber not found.');
    if ((await em.count(NewsletterSubscriberConsent, { subscriberId: sub.id })) === 0) return { proof: 'none' };
    if (!(this.erasure?.proofKept() ?? false)) return { proof: 'not_kept' };
    const bounced = (await em.count(NewsletterSuppression, { email: sub.email, reason: 'bounce' })) > 0;
    return { proof: erasureNoticeReaches({ status: sub.status, bounced }) ? 'kept' : 'kept_without_email' };
  }

  async exportCsv(query: SubscriberFilter): Promise<string> {
    const em = this.emFactory();
    const where = await this.buildWhere(em, query);
    const rows = await em.find(NewsletterSubscriber, where(), { orderBy: { createdAt: 'desc' } });
    const tagMap = await this.tagsFor(em, rows.map((r) => r.id));
    const consentMap = await this.consentsFor(em, rows.map((r) => r.id));
    const lines = [NEWSLETTER_SUBSCRIBER_CSV_COLUMNS.join(',')];
    for (const r of rows) {
      // Feature 196 (FR-022) — appended after the eight existing columns, newest
      // first, and without the text (shown on the detail instead).
      const consents: SubscriberConsentCsvEntry[] = (consentMap.get(r.id) ?? []).map((record) => ({
        code: record.code,
        type: record.type,
        language: record.language,
        salesChannelId: record.salesChannelId ?? null,
        grantedAt: record.grantedAt.toISOString(),
        withdrawnAt: record.withdrawnAt?.toISOString() ?? null,
      }));
      lines.push(
        [
          r.email,
          r.status,
          (tagMap.get(r.id) ?? []).join('|'),
          r.source ?? '',
          r.consentAt?.toISOString() ?? '',
          r.unsubscribedAt?.toISOString() ?? '',
          r.unsubscribeReason ?? '',
          JSON.stringify(r.customFields),
          JSON.stringify(consents),
          r.language ?? '',
        ]
          .map((v) => csvCell(String(v)))
          .join(','),
      );
    }
    return csvDownload(`${lines.join('\n')}\n`);
  }

  private toSummary(s: NewsletterSubscriber, tags: string[]): SubscriberSummary {
    return {
      id: s.id,
      email: s.email,
      status: s.status,
      // `?? null`: the ORM hydrates a NULL column as absent, and the contract says `null`.
      source: s.source ?? null,
      salesChannelId: s.salesChannelId ?? null,
      tags,
      consentAt: s.consentAt?.toISOString() ?? null,
      createdAt: s.createdAt.toISOString(),
    };
  }

  private async detailOf(em: EntityManager, s: NewsletterSubscriber): Promise<SubscriberDetail> {
    const tags = (await this.tagsFor(em, [s.id])).get(s.id) ?? [];
    const consents = (await this.consentsFor(em, [s.id])).get(s.id) ?? [];
    return {
      ...this.toSummary(s, tags),
      customerAccountId: s.customerAccountId ?? null,
      verifiedBy: await this.links.verifiedBy(s),
      customFields: s.customFields,
      language: s.language ?? null,
      confirmedAt: s.confirmedAt?.toISOString() ?? null,
      unsubscribedAt: s.unsubscribedAt?.toISOString() ?? null,
      unsubscribeReason: s.unsubscribeReason ?? null,
      deactivatedAt: s.deactivatedAt?.toISOString() ?? null,
      version: s.version,
      updatedAt: s.updatedAt.toISOString(),
      consents: consents.map(toConsentRecord),
      // US4-2 — a consent time from before itemised consents: said, not invented.
      consentWithoutRecords: Boolean(s.consentAt) && consents.length === 0,
    };
  }
}

function toConsentRecord(record: NewsletterSubscriberConsent): SubscriberConsentRecord {
  return {
    id: record.id,
    code: record.code,
    type: record.type,
    text: record.text,
    language: record.language,
    salesChannelId: record.salesChannelId ?? null,
    grantedAt: record.grantedAt.toISOString(),
    source: record.source,
    withdrawnAt: record.withdrawnAt?.toISOString() ?? null,
  };
}
