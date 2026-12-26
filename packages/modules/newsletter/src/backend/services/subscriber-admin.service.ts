import type { EntityManager } from '@mikro-orm/postgresql';
import { raw, type FilterQuery } from '@mikro-orm/core';
import {
  ERROR_CODES,
  NEWSLETTER_SUBSCRIBER_CSV_COLUMNS,
  csvCell,
  escapeLikePattern,
  type SubscriberConsentCsvEntry,
  type SubscriberConsentRecord,
  type CustomerNewsletterSubscriptions,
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
    private readonly links: Pick<NewsletterAccountLinkService, 'heldByAnother'>,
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

  /** The active and waiting subscriptions of one customer account, and the one that has only its address. Not one whose address another account has verified since. */
  async forAccount(account: { readonly id: string; readonly email: string }): Promise<CustomerNewsletterSubscriptions> {
    const em = this.emFactory();
    const rows = await em.find(
      NewsletterSubscriber,
      {
        status: { $in: ['active', 'pending'] },
        $or: [{ customerAccountId: account.id }, { customerAccountId: null, email: account.email.toLowerCase() }],
      },
      { orderBy: { createdAt: 'desc', id: 'desc' } },
    );
    const tagMap = await this.tagsFor(em, rows.map((row) => row.id));
    const summary = (row: NewsletterSubscriber): SubscriberSummary => this.toSummary(row, tagMap.get(row.id) ?? []);
    const unowned = rows.find((row) => !row.customerAccountId);
    const owned = rows.filter((row) => row.customerAccountId);
    const held = await this.links.heldByAnother(account.id, owned);
    return {
      owned: owned.filter((row) => !held.has(row.id)).map(summary),
      sameAddress: unowned ? summary(unowned) : null,
    };
  }

  async getDetail(id: string): Promise<SubscriberDetail> {
    const em = this.emFactory();
    if (!isUuidShape(id)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Subscriber not found.');
    const sub = await em.findOne(NewsletterSubscriber, { id });
    if (!sub) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Subscriber not found.');
    const tagMap = await this.tagsFor(em, [id]);
    const consents = (await this.consentsFor(em, [id])).get(id) ?? [];
    return this.toDetail(sub, tagMap.get(id) ?? [], consents);
  }

  /** The `newsletter_subscriber.deactivate` Command (issue #1381): the write and its entry commit together. */
  async deactivate(id: string, expectedVersion: number): Promise<SubscriberDetail> {
    const sub = await this.commandBus.run(makeDeactivateSubscriberCommand({ subscriberId: id, expectedVersion }));
    const em = this.emFactory();
    const tagMap = await this.tagsFor(em, [sub.id]);
    const consents = (await this.consentsFor(em, [sub.id])).get(sub.id) ?? [];
    return this.toDetail(sub, tagMap.get(sub.id) ?? [], consents);
  }

  /** The `newsletter_subscriber.delete` Command (issue #1381): the delete and its entry commit together. */
  async remove(id: string): Promise<void> {
    await this.commandBus.run(makeDeleteSubscriberCommand({ subscriberId: id }));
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
        ]
          .map((v) => csvCell(String(v)))
          .join(','),
      );
    }
    return `${lines.join('\n')}\n`;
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

  private toDetail(s: NewsletterSubscriber, tags: string[], consents: NewsletterSubscriberConsent[]): SubscriberDetail {
    return {
      ...this.toSummary(s, tags),
      customerAccountId: s.customerAccountId ?? null,
      customFields: s.customFields,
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
    grantedAt: record.grantedAt.toISOString(),
    source: record.source,
    withdrawnAt: record.withdrawnAt?.toISOString() ?? null,
  };
}
