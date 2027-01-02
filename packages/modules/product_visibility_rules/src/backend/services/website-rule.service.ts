import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  PRODUCT_VISIBILITY_ERROR_CODES as E,
  isUuidShape,
  urlKeyTakenDetailsSchema,
  websiteRuleAuditSource,
  type CatalogAttributeReadPort,
  type CatalogProductReadPort,
  type CatalogueReferencePricePort,
  type ProductRuleAttributesResponse,
  type ProductRuleCreateBody,
  type ProductRuleDefinition,
  type ProductRuleDetail,
  type ProductRuleUpdateBody,
  type ProductRuleView,
  type ProductGlobalStatus,
  type ProductStatusHookData,
  type WebsiteRuleLeftOffQuery,
  type WebsiteRuleLeftOffResponse,
  type WebsiteRulePreviewCreateBody,
  type WebsiteRulePreviewResponse,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { EventBus } from '@endora-commerce/platform/events';
import { HttpError } from '@endora-commerce/platform/http';
import type { MembershipAdmissionRefusal, SalesChannelMembershipPort, SalesChannelResolutionPort } from '@endora-commerce/platform/kernel';
import {
  productRuleCreateCommand,
  productRuleDeleteCommand,
  productRuleUpdateCommand,
  websiteRuleAttachCommand,
  websiteRuleChangeCommand,
  websiteRuleDetachCommand,
  websiteRuleSweepDeletedChannelsCommand,
  type WebsiteRuleConfirmed,
} from '../commands/website-rule-commands.js';
import { ProductRule } from '../entities/product-rule.entity.js';
import { WebsiteRuleAttachment } from '../entities/website-rule-attachment.entity.js';
import { WebsiteRuleLeftOff, type LeftOffConflict } from '../entities/website-rule-left-off.entity.js';
import { WebsiteRulePreview } from '../entities/website-rule-preview.entity.js';
import type { WebsiteRuleGovernorHandle } from './membership-governor.js';
import {
  isLive,
  isRuleMember,
  ruleAttributeIndex,
  ruleCurrencies,
  validateRuleDefinition,
  type CataloguePriceFact,
  type ProductRuleFacts,
  type RuleAttributeIndex,
} from './product-rule-evaluator.js';
import { uuidArray } from '../sql-arrays.js';
import type { WebsiteRulePassFence } from '../workers/website-rule-worker.js';

/**
 * The website rule (research R-9 – R-11; FR-050 – FR-061,
 * FR-072, FR-079; threat model TM-10, TM-11).
 *
 * A named product rule governs the product membership of the sales channels it is attached to.
 * Attaching it or changing an attached rule's definition goes through a **preview**: a job
 * evaluates the draft over every product and stores the join / leave snapshot; the creator
 * confirms it (a Command), and the apply job writes **exactly** that snapshot (SC-004) with the
 * governor's write token, in transactions of {@link WebsiteRuleLimits.applyBatch}. From then on the
 * **steady state** keeps the channel in step: products marked by catalogue events and flag
 * refreshes are re-evaluated by a debounced job, window boundaries of a designated book schedule a
 * reconcile, and every governed channel is reconciled hourly.
 *
 * Every membership write is the kernel's (`SalesChannelMembershipPort`) with the governor token
 * and `source: website_rule:<id>` (FR-072); each runs inside an EventBus scope around its
 * transaction, so the audit rows, the events and the cache drops follow the commit (#1926). The
 * admissions ledger (`website_rule_admissions`) gains a row with each token add and loses it with
 * each token remove, in the same transaction (data-model N2).
 *
 * A channel that no longer exists is ignored everywhere: a preview does not evaluate it, a confirm
 * does not attach it, and the apply and steady-state jobs skip an attachment whose channel is gone.
 */

export interface WebsiteRuleLimits {
  /** TM-11: standing (pending or ready, unexpired) previews per administrator. */
  maxConcurrentPreviewsPerAdmin: number;
  /** TM-11: rows `website_rule_preview_changes` may hold in all. */
  maxPreviewChanges: number;
  /** Membership changes per apply transaction (R-11). */
  applyBatch: number;
}

export const DEFAULT_WEBSITE_RULE_LIMITS: Readonly<WebsiteRuleLimits> = Object.freeze({
  maxConcurrentPreviewsPerAdmin: 3,
  maxPreviewChanges: 2_000_000,
  applyBatch: 500,
});

/** A preview lives 15 minutes (data-model §3). */
export const PREVIEW_TTL_MS = 15 * 60_000;
/** Products read per evaluation batch (R-11 cost estimate). */
export const EVALUATION_BATCH = 1_000;
/** Marks taken per steady-state evaluation run. */
export const MARK_BATCH = 1_000;

/** Where the service asks for its jobs; the worker file implements it over BullMQ. */
export interface WebsiteRuleJobs {
  enqueuePreview(previewId: string): Promise<void>;
  enqueueApply(previewId: string): Promise<void>;
  enqueueEvaluate(): Promise<void>;
  /** A reconcile of every governed channel at `at` (a designated book's window boundary). */
  enqueueReconcileAt(at: Date, key: string): Promise<void>;
}

export interface WebsiteRuleServiceDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: CommandBus;
  readonly eventBus: Pick<EventBus, 'run'>;
  readonly membership: () => Pick<SalesChannelMembershipPort, 'addManyToChannel' | 'removeManyFromChannel' | 'removeFromChannel' | 'filterEntityIdsInChannel'>;
  readonly channels: () => Pick<SalesChannelResolutionPort, 'getById' | 'listAll'>;
  readonly products: () => Pick<CatalogProductReadPort, 'findByIds' | 'listPricingRefs' | 'listChannelStatuses'>;
  readonly attributes: () => Pick<CatalogAttributeReadPort, 'listAll'>;
  readonly prices: () => Pick<CatalogueReferencePricePort, 'designationStatuses'>;
  /** Holds the write token; kept in the module's closure, never the container (TM-10). */
  readonly governor: WebsiteRuleGovernorHandle;
  readonly jobs: WebsiteRuleJobs;
  /** Whether the rules were evaluated since the module was last switched off or on. */
  readonly current: () => Promise<boolean>;
  /** Told of the products a rule could not add to its channel. */
  readonly log?: { warn(details: object, message: string): void };
  readonly now?: () => Date;
  readonly limits?: Partial<WebsiteRuleLimits>;
}

/** A governed channel: an attachment whose channel still exists, with its rule. */
export interface GovernedChannel {
  readonly salesChannelId: string;
  readonly productRuleId: string;
  readonly productRuleName: string;
  /** The rule version applied to the channel. */
  readonly ruleVersion: number;
  readonly definition: ProductRuleDefinition;
}

/** One attachment row with its rule, as the governed-channel reads select it. */
interface GovernedRow {
  readonly sales_channel_id: string;
  readonly product_rule_id: string;
  readonly name: string;
  readonly applied_rule_version: number;
  readonly definition: ProductRuleDefinition;
}

function toGovernedChannel(r: GovernedRow): GovernedChannel {
  return { salesChannelId: r.sales_channel_id, productRuleId: r.product_rule_id, productRuleName: r.name, ruleVersion: r.applied_rule_version, definition: r.definition };
}

/** What the facts of one evaluation read: the attribute catalogue and the usable price flags. */
interface EvaluationContext {
  readonly attributes: RuleAttributeIndex;
  /** Currency → served generation, for the currencies whose flags a rule may read now. */
  readonly generations: ReadonlyMap<string, number>;
}

function chunks<T>(values: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < values.length; i += size) out.push(values.slice(i, i + size));
  return out;
}

/** The taken URL keys a refusal names; none when another check refused the product. */
function leftOffConflicts(refusal: MembershipAdmissionRefusal): LeftOffConflict[] {
  const parsed = refusal.code === ERROR_CODES.URL_KEY_TAKEN ? urlKeyTakenDetailsSchema.safeParse(refusal.details) : null;
  return (parsed?.data?.conflicts ?? []).map((c) => ({
    key: c.key,
    languageCode: c.claimLanguageCode ?? null,
    former: c.kind === 'redirect',
    heldByProductId: c.heldByProductId ?? null,
    heldByLanguageCode: c.languageCode ?? null,
  }));
}

function previewNotFound(): HttpError {
  return new HttpError(404, ERROR_CODES.NOT_FOUND, 'Website rule preview not found.');
}

export class WebsiteRuleService {
  readonly limits: Readonly<WebsiteRuleLimits>;

  constructor(private readonly deps: WebsiteRuleServiceDeps) {
    this.limits = Object.freeze({ ...DEFAULT_WEBSITE_RULE_LIMITS, ...deps.limits });
  }

  /** The same service on the same deps with some limits replaced; this one is left as it is. */
  withLimits(limits: Partial<WebsiteRuleLimits>): WebsiteRuleService {
    return new WebsiteRuleService({ ...this.deps, limits: { ...this.limits, ...limits } });
  }

  #now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  #em(): EntityManager {
    return this.deps.emFactory().fork();
  }

  // ── Product rules (FR-050, FR-056) ──────────────────────────────────────────────

  /** FR-050 — the attributes a rule may name, for the rule editor. */
  async listAttributes(): Promise<ProductRuleAttributesResponse> {
    const all = await this.deps.attributes().listAll();
    const index = ruleAttributeIndex(all);
    return {
      items: all
        .filter((a) => index.has(a.key))
        .map((a) => {
          const kind = index.get(a.key)!;
          return {
            key: a.key,
            labelDefault: a.labelDefault,
            label: a.label,
            kind: kind.kind,
            options: kind.kind === 'choice' ? a.options.map((o) => ({ key: o.value, labelDefault: o.labelDefault, label: o.label })) : [],
          };
        })
        .sort((a, b) => a.key.localeCompare(b.key)),
    };
  }

  async #assertDefinitionValid(definition: ProductRuleDefinition): Promise<void> {
    const issues = validateRuleDefinition(definition, ruleAttributeIndex(await this.deps.attributes().listAll()));
    if (issues.length > 0) {
      throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'The rule names an attribute or option it cannot use.', [...issues]);
    }
  }

  /**
   * T103 — a saved rule with the channels it governs, for the rule editor. A channel deleted while
   * governed is left out, as a change preview leaves it out.
   */
  async getRule(id: string): Promise<ProductRuleDetail> {
    const em = this.#em();
    const rule = await em.findOne(ProductRule, { id });
    if (!rule) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Product rule not found.');
    const dead = new Set(await this.#deadAttachments(id));
    const attachments = (await em.find(WebsiteRuleAttachment, { productRuleId: id }, { orderBy: { salesChannelId: 'asc' } }))
      .filter((a) => !dead.has(a.salesChannelId))
      .map((a) => ({ salesChannelId: a.salesChannelId, attachedAt: a.attachedAt.toISOString() }));
    return { ...view(rule), attachments };
  }

  async createRule(body: ProductRuleCreateBody): Promise<ProductRuleView> {
    await this.#assertDefinitionValid(body.definition);
    return view(await this.deps.commandBus.run(productRuleCreateCommand(body)));
  }

  async updateRule(id: string, body: ProductRuleUpdateBody, expectedVersion: number | undefined): Promise<ProductRuleView> {
    if (body.definition !== undefined) await this.#assertDefinitionValid(body.definition);
    return view(await this.deps.commandBus.run(productRuleUpdateCommand(id, body, expectedVersion, await this.#deadAttachments(id))));
  }

  async deleteRule(id: string, expectedVersion: number | undefined): Promise<void> {
    await this.deps.commandBus.run(productRuleDeleteCommand(id, expectedVersion, await this.#deadAttachments(id)));
  }

  /** Channels attached to `ruleId` that no longer exist (deleted while governed). */
  async #deadAttachments(ruleId: string): Promise<string[]> {
    const rows = await this.#em().find(WebsiteRuleAttachment, { productRuleId: ruleId });
    const dead: string[] = [];
    for (const r of rows) if ((await this.deps.channels().getById(r.salesChannelId)) === null) dead.push(r.salesChannelId);
    return dead;
  }

  // ── Previews (FR-053, TM-11) ─────────────────────────────────────────────────────

  /**
   * Enqueue a preview of attaching or changing a rule; the job evaluates it. With
   * `expectedVersion` (the `If-Match` of the version the administrator read) a rule that moved
   * since is refused, so a change drafted on an older definition cannot replace a newer one (T103).
   */
  async createPreview(
    adminUserId: string,
    body: WebsiteRulePreviewCreateBody,
    expectedVersion?: number,
  ): Promise<{ previewId: string }> {
    const em = this.#em();
    const rule = await em.findOne(ProductRule, { id: body.productRuleId });
    if (!rule) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Product rule not found.');
    if (expectedVersion !== undefined && rule.version !== expectedVersion) {
      throw new HttpError(409, ERROR_CODES.VERSION_CONFLICT, 'The product rule changed since it was read.', { currentVersion: rule.version });
    }
    const now = this.#now();

    let salesChannelIds: string[];
    let definition: ProductRuleDefinition;
    if (body.kind === 'attach') {
      salesChannelIds = [...new Set(body.salesChannelIds)].sort();
      definition = rule.definition;
      const held = await em.find(WebsiteRuleAttachment, { salesChannelId: { $in: salesChannelIds } });
      if (held.length > 0) {
        throw new HttpError(409, E.CHANNEL_ALREADY_GOVERNED, 'A sales channel of this preview already follows a product rule.', {
          channelCount: held.length,
        });
      }
      for (const id of salesChannelIds) {
        if ((await this.deps.channels().getById(id)) === null) {
          throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'A sales channel of this preview does not exist.', [
            { path: 'salesChannelIds', issue: 'unknown sales channel' },
          ]);
        }
      }
    } else {
      await this.#assertDefinitionValid(body.definition);
      definition = body.definition;
      const dead = new Set(await this.#deadAttachments(rule.id));
      salesChannelIds = (await em.find(WebsiteRuleAttachment, { productRuleId: rule.id }))
        .map((a) => a.salesChannelId)
        .filter((id) => !dead.has(id))
        .sort();
    }

    // TM-11 — standing previews of this administrator, and the snapshot table as a whole.
    const [standing] = await em.getConnection().execute<Array<{ n: number }>>(
      `select count(*)::int as n from "website_rule_previews"
        where "created_by_admin_user_id" = ? and "status" in ('pending', 'ready') and "expires_at" > ?`,
      [adminUserId, now],
    );
    if (standing!.n >= this.limits.maxConcurrentPreviewsPerAdmin) {
      throw new HttpError(409, E.WEBSITE_RULE_PREVIEW_LIMIT, 'Too many previews are waiting; confirm one or let it expire.', {
        limit: this.limits.maxConcurrentPreviewsPerAdmin,
      });
    }
    if ((await this.#previewChangeRows(em)) >= this.limits.maxPreviewChanges) {
      throw new HttpError(409, E.WEBSITE_RULE_PREVIEW_LIMIT, 'The preview store is full; try again when earlier previews expired.');
    }

    // command-coverage-ignore: a preview is a short-lived, per-administrator scratch snapshot (TTL,
    // swept on expiry) that changes no domain state; its confirm is the audited Command.
    const preview = em.create(WebsiteRulePreview, {
      kind: body.kind,
      productRuleId: rule.id,
      definition,
      ruleVersion: rule.version,
      salesChannelIds,
      createdByAdminUserId: adminUserId,
      expiresAt: new Date(now.getTime() + PREVIEW_TTL_MS),
    });
    await em.persist(preview).flush();
    await this.deps.jobs.enqueuePreview(preview.id);
    return { previewId: preview.id };
  }

  async #previewChangeRows(em: EntityManager): Promise<number> {
    const [row] = await em.getConnection().execute<Array<{ n: number }>>(`select count(*)::int as n from "website_rule_preview_changes"`);
    return row!.n;
  }

  /** The preview, to its creator only (TM-11: anyone else gets not found). */
  async getPreview(adminUserId: string, previewId: string): Promise<WebsiteRulePreviewResponse> {
    if (!isUuidShape(previewId)) throw previewNotFound();
    const preview = await this.#em().findOne(WebsiteRulePreview, { id: previewId });
    if (!preview || preview.createdByAdminUserId !== adminUserId) throw previewNotFound();
    const expired = (preview.status === 'pending' || preview.status === 'ready') && preview.expiresAt.getTime() <= this.#now().getTime();
    return { status: expired ? 'expired' : preview.status, counts: preview.counts ?? {}, expiresAt: preview.expiresAt.toISOString() };
  }

  /**
   * The preview job: evaluate the definition over every product for every channel the preview
   * names that still exists, and store the join / leave snapshot. A snapshot that would pass the
   * table cap fails the preview and keeps nothing (TM-11).
   */
  async runPreview(previewId: string): Promise<void> {
    const em = this.#em();
    const preview = await em.findOne(WebsiteRulePreview, { id: previewId });
    if (!preview || preview.status !== 'pending') return;
    const channelIds: string[] = [];
    for (const id of preview.salesChannelIds) if ((await this.deps.channels().getById(id)) !== null) channelIds.push(id);

    const counts: Record<string, { join: number; leave: number }> = Object.fromEntries(channelIds.map((id) => [id, { join: 0, leave: 0 }]));
    const budget = this.limits.maxPreviewChanges - (await this.#previewChangeRows(em));
    let written = 0;
    const fail = async (): Promise<void> => {
      await em.getConnection().execute(`delete from "website_rule_preview_changes" where "preview_id" = ?`, [previewId]);
      await em.getConnection().execute(`update "website_rule_previews" set "status" = 'failed' where "id" = ?`, [previewId]);
    };

    const context = await this.#context([preview.definition]);
    const ids = (await this.deps.products().listPricingRefs()).map((p) => p.id);
    for (const batch of chunks(ids, EVALUATION_BATCH)) {
      const facts = await this.#facts(batch, context);
      for (const channelId of channelIds) {
        const { joins, leaves } = await this.#diff(channelId, preview.definition, batch, facts, context);
        if (written + joins.length + leaves.length > budget) {
          await fail();
          return;
        }
        await this.#insertChanges(em, previewId, channelId, joins, 'join');
        await this.#insertChanges(em, previewId, channelId, leaves, 'leave');
        written += joins.length + leaves.length;
        counts[channelId]!.join += joins.length;
        counts[channelId]!.leave += leaves.length;
      }
    }
    await em
      .getConnection()
      .execute(`update "website_rule_previews" set "status" = 'ready', "counts" = ?::jsonb where "id" = ? and "status" = 'pending'`, [
        JSON.stringify(counts),
        previewId,
      ]);
  }

  async #insertChanges(em: EntityManager, previewId: string, channelId: string, productIds: readonly string[], op: 'join' | 'leave'): Promise<void> {
    if (productIds.length === 0) return;
    await em.getConnection().execute(
      `insert into "website_rule_preview_changes" ("preview_id", "sales_channel_id", "product_id", "op")
       select ?, ?, p, ? from unnest(?::uuid[]) as t(p) on conflict do nothing`,
      [previewId, channelId, op, uuidArray(productIds)],
    );
  }

  /** Confirm a ready preview: the attach / change Command, then the apply job (SC-004). */
  async confirmPreview(adminUserId: string, previewId: string): Promise<WebsiteRuleConfirmed> {
    if (!isUuidShape(previewId)) throw previewNotFound();
    const preview = await this.#em().findOne(WebsiteRulePreview, { id: previewId });
    if (!preview || preview.createdByAdminUserId !== adminUserId) throw previewNotFound();
    // A channel deleted since the preview ran is not attached (and its snapshot rows are skipped).
    const existing = new Set<string>();
    for (const id of Object.keys(preview.counts ?? {})) if ((await this.deps.channels().getById(id)) !== null) existing.add(id);
    const now = this.#now();
    const command =
      preview.kind === 'attach'
        ? websiteRuleAttachCommand(previewId, adminUserId, now, existing)
        : websiteRuleChangeCommand(previewId, adminUserId, now, preview.productRuleId ? await this.#deadAttachments(preview.productRuleId) : []);
    const confirmed = await this.deps.commandBus.run(command);
    await this.deps.jobs.enqueueApply(previewId);
    await this.scheduleWindowBoundaries();
    return confirmed;
  }

  /**
   * The apply job: write the confirmed preview's snapshot with the governor token, a batch per
   * transaction; each processed row is deleted with its batch, so a retried job continues where it
   * stopped. A join for a product no longer live is skipped (FR-079); a row whose channel is no
   * longer governed by this rule, or is at another version of it, is skipped. Each batch checks the pass's
   * `fence` first (FR-108): a fenced batch writes and deletes nothing, so a later pass applies it.
   */
  async applyPreview(previewId: string, fence: WebsiteRulePassFence): Promise<{ applied: number }> {
    const em = this.#em();
    const preview = await em.findOne(WebsiteRulePreview, { id: previewId });
    if (!preview || preview.status !== 'applied' || !preview.productRuleId) return { applied: 0 };
    const ruleId = preview.productRuleId;
    const version = (preview.ruleVersion ?? 0) + (preview.kind === 'change' ? 1 : 0);
    let written = 0;
    for (;;) {
      const next = await em.getConnection().execute<Array<{ sales_channel_id: string; product_id: string; op: 'join' | 'leave' }>>(
        `select "sales_channel_id", "product_id", "op" from "website_rule_preview_changes" where "preview_id" = ?
          order by "sales_channel_id", "op", "product_id" limit ?`,
        [previewId, this.limits.applyBatch],
      );
      if (next.length === 0) break;
      // One channel per transaction: a join locks its channel, then its products, so a second channel
      // locked after those could wait in a circle with a write that holds it (issue #3268).
      const channelId = next[0]!.sales_channel_id;
      const rows = next.filter((row) => row.sales_channel_id === channelId);
      const live = await this.#liveIds(rows.filter((r) => r.op === 'join').map((r) => r.product_id));
      written += await this.#inTransaction(async (tx) => {
        await fence.assertCurrent(tx);
        let changed = 0;
        const applied = await this.#appliedVersion(tx, channelId, ruleId);
        // A later change of the rule has a snapshot of its own: this one's rows only go.
        if (applied === version) {
          const ids = (op: 'join' | 'leave') => rows.filter((row) => row.op === op && (op === 'leave' || live.has(row.product_id))).map((row) => row.product_id);
          changed += await this.#writeMany(tx, channelId, ids('join'), 'join', ruleId);
          changed += await this.#writeMany(tx, channelId, ids('leave'), 'leave', ruleId);
        }
        await tx.getConnection().execute(
          `delete from "website_rule_preview_changes" where "preview_id" = ? and ("sales_channel_id", "product_id", "op") in
             (select * from unnest(?::uuid[], ?::uuid[], ?::varchar[]))`,
          [
            previewId,
            uuidArray(rows.map((r) => r.sales_channel_id)),
            uuidArray(rows.map((r) => r.product_id)),
            `{${rows.map((r) => r.op).join(',')}}`,
          ],
          'run',
          tx.getTransactionContext(),
        );
        return changed;
      });
    }
    await this.#checked(Object.keys(preview.counts ?? {}), ruleId, version);
    return { applied: written };
  }

  /** Detach (FR-058). */
  async detach(salesChannelId: string): Promise<void> {
    if (!isUuidShape(salesChannelId)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'No product rule governs this sales channel.');
    await this.deps.commandBus.run(websiteRuleDetachCommand(salesChannelId));
  }

  /**
   * Issue #3495 — a page of the products the rule of `salesChannelId` could not add to it, named for
   * a caller who may see the products `visible` answers. A hidden product is counted only, and a
   * hidden holder of a URL key is left out.
   */
  async listLeftOff(
    salesChannelId: string,
    query: WebsiteRuleLeftOffQuery,
    visible: (productIds: readonly string[]) => Promise<ReadonlySet<string>>,
  ): Promise<WebsiteRuleLeftOffResponse> {
    const notGoverned = () => new HttpError(404, ERROR_CODES.NOT_FOUND, 'No product rule governs this sales channel.');
    if (!isUuidShape(salesChannelId)) throw notGoverned();
    const em = this.#em();
    const attachment = await em.findOne(WebsiteRuleAttachment, { salesChannelId });
    if (attachment === null) throw notGoverned();
    const { page, pageSize } = query;
    if (!attachment.leftOffsCheckedAt || !(await this.deps.current())) {
      return { items: [], hidden: 0, checkedAt: null, page, pageSize, total: 0 };
    }
    const [rows, total] = await em.findAndCount(
      WebsiteRuleLeftOff,
      { salesChannelId },
      { orderBy: { productId: 'asc' }, limit: pageSize, offset: (page - 1) * pageSize },
    );
    const ids = [...new Set(rows.flatMap((row) => [row.productId, ...row.conflicts.flatMap((c) => c.heldByProductId ?? [])]))];
    const seen = ids.length === 0 ? new Set<string>() : await visible(ids);
    const products = new Map((await this.deps.products().findByIds(ids.filter((id) => seen.has(id)))).map((p) => [p.id, p]));
    const items = rows.flatMap((row) => {
      const product = products.get(row.productId);
      if (product === undefined) return [];
      const conflicts = row.conflicts.map(({ key, languageCode, former, heldByProductId, heldByLanguageCode }) => {
        const holder = heldByProductId === null ? undefined : products.get(heldByProductId);
        return { key, languageCode, former, ...(holder ? { heldBy: { productId: holder.id, name: holder.name, languageCode: heldByLanguageCode } } : {}) };
      });
      return [{ productId: product.id, name: product.name, sku: product.sku, conflicts }];
    });
    return { items, hidden: rows.length - items.length, checkedAt: attachment.leftOffsCheckedAt.toISOString(), page, pageSize, total };
  }

  // ── Steady state (R-11, SC-005, Q2 A) ───────────────────────────────────────────

  /** Mark products for re-evaluation on every governed channel; durable before it returns. */
  async markProducts(productIds: readonly string[]): Promise<void> {
    const ids = [...new Set(productIds.filter(isUuidShape))];
    if (ids.length === 0) return;
    await this.#em().getConnection().execute(
      `insert into "website_rule_stale_products" ("product_id", "marked_at")
       select p, clock_timestamp() from unnest(?::uuid[]) as t(p)
       on conflict ("product_id") do update set "marked_at" = excluded."marked_at"`,
      [uuidArray(ids)],
    );
  }

  // ── Reactivation (FR-092, FR-093, H2 A, Q1 A, N2, N3) ─────────────────────────

  /**
   * The `beforeCommit` hook of every catalog status writer (`CATALOG_HOOKABLE_ACTIONS`), on the
   * writing Command's transaction. A product that becomes live again — its global status to
   * active, or un-archived, while not deleted — leaves every governed channel; a **channel** status
   * (scope level `channel`; a per-language status never counts) whose effective value moves to
   * active — a stored `null` reads the global status — leaves that governed channel. Except the
   * first channel-status write on a channel after the product's admission (Q1 A), which only sets
   * `post_admission_status_seen` — and only while the effective status it starts from is the one
   * admission recorded (`admitted_channel_status`, R-11): a write the hook never saw in between (a
   * bulk channel status, FR-113) makes the next one an ordinary write
   * ({@link channelStatusWriteOutcome}). Each removal is the governor token's, deletes the admissions row
   * (N2) and marks the product, so the rule re-admits it on its next evaluation (SC-005).
   */
  async applyStatusWrite(tx: EntityManager, data: ProductStatusHookData): Promise<void> {
    const changes = data.products.filter(
      (p): p is typeof p & { before: ProductGlobalStatus; after: ProductGlobalStatus } => p.before !== null && p.after !== null,
    );
    if (changes.length === 0) return;
    const conn = tx.getConnection();
    const trx = tx.getTransactionContext();
    const attached = await conn.execute<Array<{ sales_channel_id: string; product_rule_id: string }>>(
      `select "sales_channel_id", "product_rule_id" from "website_rule_attachments"`,
      [],
      'all',
      trx,
    );
    if (attached.length === 0) return;
    const ruleOf = new Map(attached.map((a) => [a.sales_channel_id, a.product_rule_id]));
    const ids = changes.map((p) => p.productId);
    const ledger = await conn.execute<Array<{ sales_channel_id: string; product_id: string; seen: boolean; admitted: ChannelStatus | null }>>(
      `select "sales_channel_id", "product_id", "post_admission_status_seen" as "seen", "admitted_channel_status" as "admitted"
         from "website_rule_admissions" where "product_id" = any(?::uuid[]) for update`,
      [uuidArray(ids)],
      'all',
      trx,
    );
    const key = (channelId: string, productId: string) => `${channelId}|${productId}`;
    const admissions = new Map(ledger.map((r) => [key(r.sales_channel_id, r.product_id), { seen: r.seen, admittedStatus: r.admitted }]));
    const live = (g: ProductGlobalStatus) => g.status === 'active' && !g.archived && !g.deleted;

    const removals: Array<{ channelId: string; productId: string }> = [];
    const firstWrites: Array<{ channelId: string; productId: string }> = [];
    for (const p of changes) {
      if (!live(p.before) && live(p.after)) {
        for (const channelId of ruleOf.keys()) removals.push({ channelId, productId: p.productId });
        continue;
      }
      for (const cell of p.channelStatuses) {
        if (cell.languageCode !== null || !ruleOf.has(cell.salesChannelId)) continue;
        const admission = admissions.get(key(cell.salesChannelId, p.productId));
        const outcome = channelStatusWriteOutcome(admission, cell.before ?? p.before.status, cell.after ?? p.after.status);
        if (outcome === 'reactivation') removals.push({ channelId: cell.salesChannelId, productId: p.productId });
        else if (admission?.seen === false) firstWrites.push({ channelId: cell.salesChannelId, productId: p.productId });
      }
    }

    for (const w of firstWrites) {
      await conn.execute(
        `update "website_rule_admissions" set "post_admission_status_seen" = true where "sales_channel_id" = ? and "product_id" = ?`,
        [w.channelId, w.productId],
        'run',
        trx,
      );
    }
    for (const r of removals) {
      const options = { em: tx, governorToken: this.deps.governor.token(), source: websiteRuleAuditSource(ruleOf.get(r.channelId)!) };
      await this.deps.membership().removeFromChannel(r.channelId, 'product', r.productId, options);
      await conn.execute(
        `delete from "website_rule_admissions" where "sales_channel_id" = ? and "product_id" = ?`,
        [r.channelId, r.productId],
        'run',
        trx,
      );
    }
    const reactivated = [...new Set(removals.map((r) => r.productId))];
    if (reactivated.length > 0) {
      await conn.execute(
        `insert into "website_rule_stale_products" ("product_id", "marked_at")
         select p, clock_timestamp() from unnest(?::uuid[]) as t(p)
         on conflict ("product_id") do update set "marked_at" = excluded."marked_at"`,
        [uuidArray(reactivated)],
        'run',
        trx,
      );
    }
  }

  /**
   * The debounced job: evaluate marked products on every governed channel and apply the
   * difference. With no governed channel the marks are simply cleared.
   *
   * A mark is cleared only as it was read: the delete is keyed by `(product_id, marked_at)`, so a
   * mark re-taken after the read — by a transaction that commits while this evaluation runs (a
   * flags generation swap, a flag refresh) — keeps its newer `marked_at` and is evaluated by the
   * next round. A clock alone cannot tell: a re-mark stamped before the clock but committed after
   * the read would match `marked_at < clock` once its row lock is released. `marked_at` travels as
   * text, which keeps the column's microseconds (a `Date` keeps milliseconds and would match
   * nothing). The clock only bounds the read, so marks taken meanwhile wait for the next round.
   *
   * A fenced batch (FR-108) throws before the marks it read are deleted, so they stay for the next
   * pass. Marks evaluated while a rule changed stay too, and the next round evaluates them under
   * the new conditions (#3649).
   */
  async evaluateMarked(fence: WebsiteRulePassFence): Promise<{ evaluated: number; changed: number }> {
    const em = this.#em();
    let evaluated = 0;
    let changed = 0;
    for (;;) {
      const [clock] = await em.getConnection().execute<Array<{ at: Date }>>(`select clock_timestamp() as "at"`);
      const marks = await em.getConnection().execute<Array<{ product_id: string; marked_at_text: string }>>(
        `select "product_id", "marked_at"::text as "marked_at_text" from "website_rule_stale_products"
          where "marked_at" < ? order by "marked_at" limit ?`,
        [clock!.at, MARK_BATCH],
      );
      if (marks.length === 0) break;
      const ids = marks.map((m) => m.product_id);
      const governed = await this.governedChannels();
      if (governed.length > 0) {
        changed += await this.#reconcile(governed, ids, fence);
        if (!sameRules(governed, await this.governedChannels())) continue;
        evaluated += ids.length;
      }
      await em.getConnection().execute(
        `delete from "website_rule_stale_products" s
          using jsonb_to_recordset(?::jsonb) as r("product_id" uuid, "marked_at" timestamptz)
          where s."product_id" = r."product_id" and s."marked_at" = r."marked_at"`,
        [JSON.stringify(marks.map((m) => ({ product_id: m.product_id, marked_at: m.marked_at_text })))],
      );
    }
    return { evaluated, changed };
  }

  /**
   * The hourly reconcile (and a window boundary's): every governed channel against every product;
   * then any confirmed preview whose snapshot is still unapplied, and expired previews are swept.
   */
  async reconcileAll(fence: WebsiteRulePassFence): Promise<{ changed: number }> {
    // First the rows of channels deleted while the module was off (no event reached it).
    await this.sweepDeletedChannels();
    const governed = await this.governedChannels();
    let changed = 0;
    if (governed.length > 0) {
      const ids = (await this.deps.products().listPricingRefs()).map((p) => p.id);
      for (const batch of chunks(ids, EVALUATION_BATCH)) changed += await this.#reconcile(governed, batch, fence);
      for (const g of governed) await this.#checked([g.salesChannelId], g.productRuleId, g.ruleVersion);
    }
    const em = this.#em();
    const unapplied = await em.getConnection().execute<Array<{ id: string }>>(
      `select distinct "preview_id" as id from "website_rule_preview_changes" c
         join "website_rule_previews" p on p."id" = c."preview_id" where p."status" = 'applied'`,
    );
    for (const { id } of unapplied) changed += (await this.applyPreview(id, fence)).applied;
    await em.getConnection().execute(
      `delete from "website_rule_previews" where ("status" in ('pending', 'ready', 'failed', 'expired') and "expires_at" < ?)
          or ("status" = 'applied' and "expires_at" < ? and not exists (select 1 from "website_rule_preview_changes" c where c."preview_id" = "website_rule_previews"."id"))`,
      [this.#now(), this.#now()],
    );
    await this.scheduleWindowBoundaries();
    return { changed };
  }

  /**
   * Delete the attachment and admissions rows of every channel that no longer resolves. A
   * sales channel deleted while governed leaves them (no foreign key leaves this module,
   * data-model §0). Run on every `sales_channels.lifecycle_changed` — a delete emits it, and there
   * is no dedicated delete event — and at the start of the hourly reconcile. Idempotent; a
   * deactivated channel still resolves and keeps its rows. Answers the channels swept.
   *
   * The rows are operator configuration, so the delete is one Command with one audit entry
   * ({@link websiteRuleSweepDeletedChannelsCommand}, Constitution XIII); both callers run in the
   * system scope (the lifecycle subscriber and the reconcile worker), which the Command Bus needs.
   * Nothing gone: no Command, no entry.
   */
  async sweepDeletedChannels(): Promise<string[]> {
    const conn = this.#em().getConnection();
    const rows = await conn.execute<Array<{ sales_channel_id: string }>>(
      `select "sales_channel_id" from "website_rule_attachments"
       union select "sales_channel_id" from "website_rule_admissions"`,
    );
    if (rows.length === 0) return [];
    const live = await this.#liveChannelIds();
    const gone = rows.map((r) => r.sales_channel_id).filter((id) => !live.has(id));
    if (gone.length === 0) return [];
    return this.deps.commandBus.run(websiteRuleSweepDeletedChannelsCommand(gone));
  }

  /**
   * Window boundaries (R-11): a designated book entering or leaving its window changes whether a
   * price condition on its currency can be met, with no event to say so. Each future boundary of
   * a currency an attached rule names schedules a reconcile at that instant (one job per boundary).
   */
  async scheduleWindowBoundaries(): Promise<number> {
    const governed = await this.governedChannels();
    const currencies = [...new Set(governed.flatMap((g) => ruleCurrencies(g.definition)))];
    if (currencies.length === 0) return 0;
    const rows = await this.#em().getConnection().execute<Array<{ currency_code: string; price_list_id: string; sales_channel_id: string }>>(
      `select "currency_code", "price_list_id", "sales_channel_id" from "catalogue_price_designations" where "currency_code" = any(?::text[])`,
      [`{${currencies.join(',')}}`],
    );
    if (rows.length === 0) return 0;
    const designated = rows.map((r) => ({ currencyCode: r.currency_code.trim(), priceListId: r.price_list_id, salesChannelId: r.sales_channel_id }));
    const statuses = await this.deps.prices().designationStatuses(designated);
    const now = this.#now().getTime();
    let scheduled = 0;
    for (const [i, status] of statuses.entries()) {
      for (const boundary of [status.window?.startsAt, status.window?.endsAt]) {
        if (!boundary) continue;
        const at = new Date(boundary);
        if (at.getTime() <= now) continue;
        await this.deps.jobs.enqueueReconcileAt(at, `${designated[i]!.currencyCode}:${at.toISOString()}`);
        scheduled += 1;
      }
    }
    return scheduled;
  }

  // ── Port (FR-055) ───────────────────────────────────────────────────────────────

  /**
   * Every attachment whose channel still exists, with its rule: the attachments in one statement
   * and their channels resolved in one batch, not one lookup per attachment.
   */
  async governedChannels(): Promise<GovernedChannel[]> {
    const rows = await this.#em().getConnection().execute<GovernedRow[]>(
      `select a."sales_channel_id", a."product_rule_id", a."applied_rule_version", r."name", r."definition"
         from "website_rule_attachments" a join "product_rules" r on r."id" = a."product_rule_id"
        order by a."sales_channel_id"`,
    );
    if (rows.length === 0) return [];
    const live = await this.#liveChannelIds();
    return rows.filter((r) => live.has(r.sales_channel_id)).map(toGovernedChannel);
  }

  /** The rule governing `salesChannelId`, or `null` (not governed, or the channel is gone). */
  async governingFor(salesChannelId: string): Promise<GovernedChannel | null> {
    if (!isUuidShape(salesChannelId)) return null;
    const [row] = await this.#em().getConnection().execute<GovernedRow[]>(
      `select a."sales_channel_id", a."product_rule_id", a."applied_rule_version", r."name", r."definition"
         from "website_rule_attachments" a join "product_rules" r on r."id" = a."product_rule_id"
        where a."sales_channel_id" = ?`,
      [salesChannelId],
    );
    if (row === undefined || (await this.deps.channels().getById(salesChannelId)) === null) return null;
    return toGovernedChannel(row);
  }

  /** The ids of every channel that still exists, in one read. */
  async #liveChannelIds(): Promise<ReadonlySet<string>> {
    return new Set((await this.deps.channels().listAll()).map((c) => c.id));
  }

  /** Whether each product meets the rule governing the channel now; `null` ⇒ not governed. */
  async meetsRule(salesChannelId: string, productIds: readonly string[]): Promise<ReadonlyMap<string, boolean> | null> {
    if (!isUuidShape(salesChannelId)) return null;
    const governed = await this.governingFor(salesChannelId);
    if (!governed) return null;
    const ids = [...new Set(productIds)].filter(isUuidShape);
    const context = await this.#context([governed.definition]);
    const out = new Map<string, boolean>(productIds.map((id) => [id, false]));
    for (const batch of chunks(ids, EVALUATION_BATCH)) {
      const facts = await this.#facts(batch, context);
      for (const id of batch) {
        const f = facts.get(id);
        out.set(id, f !== undefined && isRuleMember(governed.definition, f, context.attributes));
      }
    }
    return out;
  }

  // ── Internals ─────────────────────────────────────────────────────────────────────────

  /**
   * Re-evaluate `productIds` on every governed channel and apply the difference, each batch behind
   * the pass's `fence` (FR-108): checked first, before anything is read or written on the batch.
   * A batch evaluated under an earlier version of the rule writes nothing.
   */
  async #reconcile(governed: readonly GovernedChannel[], productIds: readonly string[], fence: WebsiteRulePassFence): Promise<number> {
    const context = await this.#context(governed.map((g) => g.definition));
    const facts = await this.#facts(productIds, context);
    let changed = 0;
    for (const g of governed) {
      const { joins, leaves } = await this.#diff(g.salesChannelId, g.definition, productIds, facts, context);
      const joining = new Set(joins);
      await this.#settle(g, productIds.filter((id) => !joining.has(id)), fence);
      const writes = [...joins.map((p) => [p, 'join'] as const), ...leaves.map((p) => [p, 'leave'] as const)];
      for (const batch of chunks(writes, this.limits.applyBatch)) {
        changed += await this.#inTransaction(async (tx) => {
          await fence.assertCurrent(tx);
          const applied = await this.#appliedVersion(tx, g.salesChannelId, g.productRuleId);
          // The rule changed since the products were evaluated, or governs the channel no more (#3649).
          if (applied !== g.ruleVersion) return 0;
          const ids = (op: 'join' | 'leave') => batch.filter(([, o]) => o === op).map(([productId]) => productId);
          return (
            (await this.#writeMany(tx, g.salesChannelId, ids('join'), 'join', g.productRuleId)) +
            (await this.#writeMany(tx, g.salesChannelId, ids('leave'), 'leave', g.productRuleId))
          );
        });
      }
    }
    return changed;
  }

  /**
   * Issue #3495 — every product was evaluated on these channels under this version of the rule. A
   * version applied meanwhile has its own evaluation still to come.
   */
  async #checked(channelIds: readonly string[], ruleId: string, ruleVersion: number): Promise<void> {
    await this.#em()
      .getConnection()
      .execute(
        `update "website_rule_attachments" set "left_offs_checked_at" = now()
          where "sales_channel_id" = any(?::uuid[]) and "product_rule_id" = ? and "applied_rule_version" = ?`,
        [uuidArray(channelIds), ruleId, ruleVersion],
      );
  }

  /** Issue #3495 — products the rule does not have to add any more are no longer listed as left off. */
  async #settle(g: GovernedChannel, productIds: readonly string[], fence: WebsiteRulePassFence): Promise<void> {
    const listed = await this.#em().find(WebsiteRuleLeftOff, { salesChannelId: g.salesChannelId, productId: { $in: [...productIds] } });
    if (listed.length === 0) return;
    await this.#inTransaction(async (tx) => {
      await fence.assertCurrent(tx);
      if ((await this.#appliedVersion(tx, g.salesChannelId, g.productRuleId)) !== g.ruleVersion) return;
      // command-coverage-ignore: a list the system's own check derives from the rule and the catalogue —
      // no one's decision and no membership; the memberships it reports on are audited where they are
      // written, through the kernel's batch mutator.
      await tx.nativeDelete(WebsiteRuleLeftOff, { salesChannelId: g.salesChannelId, productId: { $in: listed.map((row) => row.productId) } });
    });
  }

  /** Issue #3495 — of the products just tried on the channel, exactly the refused ones are listed as left off. */
  async #recordLeftOff(tx: EntityManager, channelId: string, tried: readonly string[], refusals: readonly MembershipAdmissionRefusal[]): Promise<void> {
    const refused = refusals.map((refusal) => ({ product_id: refusal.entityId, conflicts: leftOffConflicts(refusal) }));
    const conn = tx.getConnection();
    const trx = tx.getTransactionContext();
    await conn.execute(
      `delete from "website_rule_left_offs" where "sales_channel_id" = ? and "product_id" = any(?::uuid[]) and not ("product_id" = any(?::uuid[]))`,
      [channelId, uuidArray(tried), uuidArray(refused.map((r) => r.product_id))],
      'run',
      trx,
    );
    if (refused.length === 0) return;
    await conn.execute(
      `insert into "website_rule_left_offs" ("sales_channel_id", "product_id", "conflicts")
       select ?, r."product_id", r."conflicts" from jsonb_to_recordset(?::jsonb) as r("product_id" uuid, "conflicts" jsonb)
       on conflict ("sales_channel_id", "product_id") do update set "conflicts" = excluded."conflicts"
         where "website_rule_left_offs"."conflicts" is distinct from excluded."conflicts"`,
      [channelId, JSON.stringify(refused)],
      'run',
      trx,
    );
  }

  /**
   * The governor-token membership writes of one channel and one direction, set-based through the
   * kernel's batch mutator (R-11: a rule attach moves tens of thousands), and their
   * admissions-ledger rows (N2): a join records each admitted product's effective channel status
   * (read for the whole batch, on the admitting transaction), a leave deletes the rows. A product
   * that cannot join (its URL key is another's there) is left off, logged and listed. The caller
   * has read, on `tx`, that the rule is at the version the products were evaluated under. Answers
   * how many memberships changed.
   */
  async #writeMany(
    tx: EntityManager,
    channelId: string,
    productIds: readonly string[],
    op: 'join' | 'leave',
    ruleId: string,
  ): Promise<number> {
    if (productIds.length === 0) return 0;
    const options = { em: tx, governorToken: this.deps.governor.token(), source: websiteRuleAuditSource(ruleId) };
    const conn = tx.getConnection();
    if (op === 'join') {
      // Read ahead of the join: it is on a connection of its own, and the join may hold the channel.
      const statusOf = new Map((await this.deps.products().findByIds(productIds)).map(({ id, status }) => [id, status]));
      const { changedIds, admissionRefusals = [] } = await this.deps.membership().addManyToChannel(channelId, 'product', productIds, options);
      await this.#recordLeftOff(tx, channelId, productIds, admissionRefusals);
      if (admissionRefusals.length > 0) {
        this.deps.log?.warn(
          {
            salesChannelId: channelId,
            productRuleId: ruleId,
            count: admissionRefusals.length,
            first: admissionRefusals.slice(0, 5).map(({ entityId, message }) => ({ productId: entityId, reason: message })),
          },
          'product_visibility_rules: products the rule selects were left off the sales channel',
        );
      }
      if (changedIds.length === 0) return 0;
      const statuses = await this.#effectiveChannelStatuses(tx, channelId, changedIds, statusOf);
      await conn.execute(
        `insert into "website_rule_admissions" ("sales_channel_id", "product_id", "admitted_at", "post_admission_status_seen", "admitted_channel_status")
         select ?, t.p, now(), false, t.s from unnest(?::uuid[], ?::varchar[]) as t(p, s)
         on conflict ("sales_channel_id", "product_id") do update set "admitted_at" = excluded."admitted_at",
           "post_admission_status_seen" = false, "admitted_channel_status" = excluded."admitted_channel_status"`,
        [channelId, uuidArray(changedIds), `{${changedIds.map((id) => statuses.get(id) ?? 'NULL').join(',')}}`],
        'run',
        tx.getTransactionContext(),
      );
      return changedIds.length;
    }
    const { changedIds } = await this.deps.membership().removeManyFromChannel(channelId, 'product', productIds, options);
    if (changedIds.length > 0) {
      await conn.execute(
        `delete from "website_rule_admissions" where "sales_channel_id" = ? and "product_id" = any(?::uuid[])`,
        [channelId, uuidArray(changedIds)],
        'run',
        tx.getTransactionContext(),
      );
    }
    return changedIds.length;
  }

  /**
   * Each product's effective channel status on the channel (R-11): the stored channel cell, read
   * on the admitting transaction, else the global status; absent when the product cannot be read.
   * One read for the whole batch; `statusOf` holds the global statuses.
   */
  async #effectiveChannelStatuses(
    tx: EntityManager,
    channelId: string,
    productIds: readonly string[],
    statusOf: ReadonlyMap<string, ChannelStatus>,
  ): Promise<Map<string, ChannelStatus>> {
    const stored = await this.deps.products().listChannelStatuses(channelId, productIds, { em: tx });
    const out = new Map<string, ChannelStatus>();
    for (const id of productIds) {
      const status = stored.get(id) ?? statusOf.get(id);
      if (status !== undefined) out.set(id, status);
    }
    return out;
  }

  /** One transaction inside an EventBus scope: audit, events and cache drops follow the commit (#1926). */
  #inTransaction<T>(work: (tx: EntityManager) => Promise<T>): Promise<T> {
    return this.deps.eventBus.run(() => this.#em().transactional((tx) => work(tx as EntityManager)));
  }

  /**
   * The version of `ruleId` applied to `channelId`; `null` when the rule no longer governs it. Read
   * under a lock in the writing transaction, so that a change of the rule waits for the write.
   */
  async #appliedVersion(tx: EntityManager, channelId: string, ruleId: string): Promise<number | null> {
    const rows = await tx
      .getConnection()
      .execute<Array<{ product_rule_id: string; applied_rule_version: number }>>(
        `select "product_rule_id", "applied_rule_version" from "website_rule_attachments" where "sales_channel_id" = ? for share`,
        [channelId],
        'all',
        tx.getTransactionContext(),
      );
    const [row] = rows;
    if (row?.product_rule_id !== ruleId || (await this.deps.channels().getById(channelId)) === null) return null;
    return row.applied_rule_version;
  }

  /** The joins and leaves of `productIds` on `channelId` under `definition`. */
  async #diff(
    channelId: string,
    definition: ProductRuleDefinition,
    productIds: readonly string[],
    facts: ReadonlyMap<string, ProductRuleFacts>,
    context: EvaluationContext,
  ): Promise<{ joins: string[]; leaves: string[] }> {
    const members = new Set(await this.deps.membership().filterEntityIdsInChannel(channelId, 'product', productIds));
    const joins: string[] = [];
    const leaves: string[] = [];
    for (const id of productIds) {
      const f = facts.get(id);
      const wanted = f !== undefined && isRuleMember(definition, f, context.attributes);
      if (wanted && !members.has(id)) joins.push(id);
      else if (!wanted && members.has(id) && f !== undefined) leaves.push(id);
    }
    return { joins, leaves };
  }

  async #liveIds(productIds: readonly string[]): Promise<Set<string>> {
    if (productIds.length === 0) return new Set();
    const products = await this.deps.products().findByIds([...new Set(productIds)]);
    return new Set(
      products.filter((p) => isLive({ status: p.status, archived: p.archivedAt !== null, deleted: p.deletedAt !== null })).map((p) => p.id),
    );
  }

  /**
   * The attribute catalogue as it is now (TM-11), and the flag generation each currency a rule
   * names may be read at: the **served** one (Q2 A — a rebuild in progress changes nothing until
   * its swap), and only while the currency's designated book, if any, is in force.
   */
  async #context(definitions: readonly ProductRuleDefinition[]): Promise<EvaluationContext> {
    const attributes = ruleAttributeIndex(await this.deps.attributes().listAll());
    const currencies = [...new Set(definitions.flatMap(ruleCurrencies))];
    const generations = new Map<string, number>();
    if (currencies.length === 0) return { attributes, generations };
    const conn = this.#em().getConnection();
    const served = await conn.execute<Array<{ currency_code: string; served_generation: number }>>(
      `select "currency_code", "served_generation" from "catalogue_price_generations" where "currency_code" = any(?::text[]) and "served_generation" > 0`,
      [`{${currencies.join(',')}}`],
    );
    const designations = await conn.execute<Array<{ currency_code: string; price_list_id: string; sales_channel_id: string }>>(
      `select "currency_code", "price_list_id", "sales_channel_id" from "catalogue_price_designations" where "currency_code" = any(?::text[])`,
      [`{${currencies.join(',')}}`],
    );
    const designated = designations.map((d) => ({ currencyCode: d.currency_code.trim(), priceListId: d.price_list_id, salesChannelId: d.sales_channel_id }));
    const statuses = designated.length > 0 ? await this.deps.prices().designationStatuses(designated) : [];
    const notInForce = new Set(designated.filter((_, i) => statuses[i]?.inForce !== true).map((d) => d.currencyCode));
    for (const row of served) {
      const code = row.currency_code.trim();
      if (!notInForce.has(code)) generations.set(code, row.served_generation);
    }
    return { attributes, generations };
  }

  /** Facts of `productIds` (those that exist), with their price flags at the context's generations. */
  async #facts(productIds: readonly string[], context: EvaluationContext): Promise<Map<string, ProductRuleFacts>> {
    if (productIds.length === 0) return new Map();
    const products = await this.deps.products().findByIds(productIds);
    const prices = new Map<string, Map<string, CataloguePriceFact>>();
    for (const [code, generation] of context.generations) {
      const rows = await this.#em().getConnection().execute<Array<{ product_id: string; has_positive: boolean }>>(
        `select "product_id", "has_positive" from "product_catalogue_prices"
          where "currency_code" = ? and "generation" = ? and "product_id" = any(?::uuid[])`,
        [code, generation, uuidArray(productIds)],
      );
      for (const r of rows) {
        let map = prices.get(r.product_id);
        if (!map) prices.set(r.product_id, (map = new Map()));
        map.set(code, { hasPositive: r.has_positive });
      }
    }
    const out = new Map<string, ProductRuleFacts>();
    for (const p of products) {
      out.set(p.id, {
        status: p.status,
        archived: p.archivedAt !== null,
        deleted: p.deletedAt !== null,
        attributeValues: p.attributeValues ?? {},
        prices: prices.get(p.id) ?? new Map(),
      });
    }
    return out;
  }
}

/** Whether every channel of `before` is still governed by the same version of the same rule. */
function sameRules(before: readonly GovernedChannel[], after: readonly GovernedChannel[]): boolean {
  const key = (g: GovernedChannel) => `${g.salesChannelId}|${g.productRuleId}|${g.ruleVersion}`;
  const now = new Set(after.map(key));
  return before.every((g) => now.has(key(g)));
}

type ChannelStatus = 'active' | 'inactive';

/**
 * What one channel-status write (scope level `channel`, effective values either side) on a
 * governed channel means for the product's membership (FR-092, FR-093 Q1 A, R-11):
 *
 * - `exempt` — the first write after admission (`seen` false) starting from the effective status
 *   admission recorded: nobody changed it since, so it is the connector's first sync, not a
 *   reactivation, even inactive → active;
 * - `reactivation` — otherwise, the effective status moving to active: the membership leaves;
 * - `none` — anything else.
 *
 * A recorded status of `null` (unknown: a row from before R-11) never exempts.
 */
export function channelStatusWriteOutcome(
  admission: { readonly seen: boolean; readonly admittedStatus: ChannelStatus | null } | undefined,
  before: ChannelStatus,
  after: ChannelStatus,
): 'exempt' | 'reactivation' | 'none' {
  if (admission !== undefined && !admission.seen && admission.admittedStatus !== null && admission.admittedStatus === before) return 'exempt';
  return before !== 'active' && after === 'active' ? 'reactivation' : 'none';
}

function view(rule: ProductRule): ProductRuleView {
  return { id: rule.id, name: rule.name, version: rule.version, definition: rule.definition };
}
