import { isDeepStrictEqual } from 'node:util';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  compareDecimals,
  DictionaryReferenceError,
  ERROR_CODES,
  dispatchValidatorMode,
  type AttributeValueType,
  type CartSnapshot,
  type CatalogProductReadPort,
  type DictionaryValidator,
  type PromotionAction,
  type PromotionApplication,
  type PromotionCriterion,
  type PromotionRule,
  type PromotionStatus,
  isUuidShape,
} from '@endora-commerce/contracts';
import { lineGrossExact, linesGross, linesSubtotal, percentOf, round2 } from '../actions/util.js';
import { HttpError } from '@endora-commerce/platform/http';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import { Promotion } from '../entities/promotion.entity.js';
import { PromotionRuleEntity } from '../entities/promotion-rule.entity.js';
import { PromotionCoupon } from '../entities/promotion-coupon.entity.js';
import {
  lineMatchesAllCriteria,
  type PromotionRuleAttributeLookup,
  type PromotionRuleEvaluationContext,
} from './promotion-rule-service.js';
import {
  evaluatePromotionRule,
  type PromotionRuleContext,
} from './promotion-rule-evaluator.js';
import {
  createPromotionActionRegistry,
  type PromotionActionRegistry,
} from './promotion-action-registry.js';
import {
  PromotionUsageService,
  type FinalizeAppliedPromotion,
  type UsageContext,
} from './promotion-usage-service.js';
import type { CartApplyContext } from '../actions/types.js';
import { LineDiscounts } from './line-discounts.js';
import { makeCreatePromotionCommand, type PromotionInputValidator } from '../commands/create-promotion.command.js';
import { makeUpdatePromotionCommand } from '../commands/update-promotion.command.js';
import { makeDeletePromotionCommand, PromotionToDeleteMissingError } from '../commands/delete-promotion.command.js';
import type { UpsertPromotionInput } from './promotion-data.js';
import { codeTaken, refusingTakenCode } from './promotion-code-taken.js';
import { promotionStatusWhere } from './promotion-status.js';
import { assertRuleValues } from './rule-values-refusal.js';

export type { UpsertPromotionInput } from './promotion-data.js';

/**
 * The one question this service asks about promotion-rule attribute metadata.
 * `catalog`'s `CatalogPromoAttributePort` (feature 075, Phase P) satisfies it,
 * and `backend.ts` resolves that port by its published contract type; the
 * narrower shape stays here because a rule evaluation never needs the port's
 * other method.
 */
export interface PromotionRuleCatalogPort {
  getAttributeWithOptions(key: string): Promise<{
    id: string;
    key: string;
    valueType: AttributeValueType;
    isPromoRule: boolean;
    options: Array<{ value: string; label: Record<string, string>; labelDefault: string }>;
  } | null>;
}

/** Audit-log sink for FR-039 skip events. Defaults to `console.info`. */
export interface PromotionAuditLogger {
  info(message: string, fields?: Record<string, unknown>): void;
}

/**
 * PromotionService (T132 / FR-052).
 *
 * `applyToCart(snapshot)` walks every active, in-window promotion and
 * applies the ones the cart is eligible for, returning the adjusted
 * subtotal / discountTotal / deliveryTotal / total + a per-promotion
 * audit list.
 *
 * Application order: code-presented promotions first (so a coupon
 * always trumps an automatic), then automatic ones in `value` desc.
 * Discounts never push the subtotal below zero or delivery below zero.
 */
export class PromotionService {
  constructor(
    private readonly emFactory: () => EntityManager,
    /**
     * Feature 012 / US8 — `catalogPromoAttributePort`, owned by `catalog`: the
     * attribute metadata a rule criterion is validated and evaluated against.
     *
     * **Required** (issue #164). It used to be optional "so legacy tests /
     * composition setups that don't wire this stay green", and production
     * always passed it — an optional dependency nobody omits is a lie in the
     * type: it tells every reader that absence is supported, and it makes the
     * absent branch untested by construction. Both consequences were real.
     * `validateCriteria` opened by returning early, so a composition without
     * the port **accepted a promotion naming an attribute that does not
     * exist**; and no test covered that, because the ten call sites that
     * omitted the port were the ones that never exercised attributes.
     *
     * There is no degrade left to express. Absence is not a state the platform
     * can be in: the container resolves this port for every composition, and
     * `catalog` being switched off makes the call **throw**
     * `ModuleDisabledError` at the resolution seam — which is the explicit
     * answer, and it is the owner's to give. What remains is
     * `getAttributeWithOptions` answering `null`, already explicit in its
     * return type and meaning what it says: no such attribute.
     */
    private readonly catalogPort: PromotionRuleCatalogPort,
    /**
     * Feature 075 Phase C — `catalogProductReadPort`, owned by `catalog`. It
     * replaced an `em.find(Product, …)` this module wrote against `catalog`'s
     * table to hydrate a cart line's attribute values, and it is required for
     * the reason above: a composition that could not read products evaluated
     * every attribute criterion against a line with no attribute values, which
     * is not a degrade an operator would recognise as one.
     */
    private readonly productReadPort: CatalogProductReadPort,
    /**
     * Feature 005 / T027b — the sanctioned bridge accessor for
     * `sales_channel_promotions`: it auto-binds a newly-created Promotion to
     * the system-default channel, and it answers which promotions a channel
     * holds when a cart is evaluated.
     *
     * **Required** (issue #251), and of the four this is the one whose absent
     * form was a Principle XII hole rather than a quiet one. Omitting it did
     * two things at once: a new promotion bound to **no** channel, and
     * `applyToCart` skipped channel filtering altogether — so a promotion an
     * operator scoped to one channel applied in every one of them. Both roots
     * passed the service, so nothing was live; every service built by
     * `test/helpers/promotion-service.ts` was not, which is ten suites
     * asserting against a promotion engine with no channel scope.
     *
     * There is no degrade to express in a return type. `sales_channels` is
     * `nonDeactivatable` and `salesChannelMembershipPort` is a
     * platform-owned container name besides, so absence is not a state a
     * composition can reach.
     */
    private readonly salesChannelMembership: SalesChannelMembershipPort,
    /**
     * Feature 037 — the dictionary reference validator, owned by
     * `dictionaries`: it is what makes a promotion's `currency` a code the
     * platform actually knows.
     *
     * **Required** (issue #251). `validateCurrency` opened with "no validator,
     * no validation" and returned, so a composition without it stored a
     * promotion denominated in a currency that does not exist — and the
     * failure surfaced far downstream, at the cart, as a discount in a
     * currency nothing could price. `dictionaries` is a declared dependency
     * and is `nonDeactivatable`, so absence is not a state a composition can
     * reach; an unknown or withdrawn code is already explicit, as the 409 this
     * method raises.
     */
    private readonly dictionaryValidator: DictionaryValidator,
    /**
     * Feature 026 US5 — the Organization status gate: an org-targeted
     * promotion only applies while its Organization is `active`.
     *
     * **Required** (issue #251), and the one `backend.ts` already named in its
     * own comment as *"a gate whose absent form is open"*. Omitted, the check
     * was skipped entirely, so a `blocked` (formerly `suspended`) or
     * `pending_verification` customer kept collecting its negotiated
     * discounts — the exact thing US5 exists to stop.
     *
     * The degrade that **is** real stays in the return type, the way
     * `allowedIdsFor(): Promise<string[] | null>` does: `null` means the
     * Organization could not be read (missing or soft-deleted), and a status
     * that is not `active` — `null` included — skips the org-targeted
     * promotion. That is a closed answer, and it is the only absence this
     * argument has.
     */
    private readonly resolveOrganizationStatus: (orgId: string) => Promise<string | null>,
    /**
     * Issue #1844 — the Command Bus the promotion create and edit run through
     * (Principle XIII). Both are hookable (`PROMOTION_HOOKABLE_ACTIONS`), so the
     * bus records their one audit entry and runs the hooks on their
     * transaction. The delete runs through it too since issue #2474, which
     * retired the hand-written audit sink this argument list used to carry.
     * **Required**, for the reason the four before it are: every composition
     * has a bus.
     */
    private readonly commandBus: Pick<CommandBus, 'run'>,
    /** Feature 012 / US8 — audit sink for FR-039 skip-on-toggle events. */
    private readonly auditLogger: PromotionAuditLogger = {
      info: (message, fields) => console.warn(`[audit] ${message}`, fields ?? {}),
    },
    /** Feature 045 — pluggable action catalogue. Defaults to the built-ins. */
    private readonly actionRegistry: PromotionActionRegistry = createPromotionActionRegistry(),
  ) {
    this.usageService = new PromotionUsageService(emFactory);
  }

  private readonly usageService: PromotionUsageService;

  /**
   * Feature 045 (US5) — finalize usage for a placed order. MUST run inside the
   * order-placement transaction (the passed `em` is that tx). Throws 409 if a
   * usage cap is hit at the last moment so the transaction rolls back.
   */
  async finalizeUsage(
    em: EntityManager,
    input: { orderId: string; currency: string; ctx: UsageContext; applied: FinalizeAppliedPromotion[] },
  ): Promise<void> {
    await this.usageService.finalize(em, input);
  }

  /** Expose the action catalogue for the admin `action-types` endpoint. */
  listActionTypes(): Array<{ type: string; labelKey: string }> {
    return this.actionRegistry.list().map((d) => ({ type: d.type, labelKey: d.labelKey }));
  }

  async list(): Promise<Promotion[]> {
    return this.emFactory().find(Promotion, {}, { orderBy: { name: 'asc' } });
  }

  /**
   * One page of promotions by name, and the total across every page (issue
   * #1664). `id` breaks a name tie, or a page boundary could repeat a row and
   * skip another. No `limit` reads the whole list. `status` keeps the ones that stand there at `now`.
   */
  async listPage(page: {
    offset: number;
    limit?: number;
    status?: PromotionStatus | undefined;
    now?: Date;
  }): Promise<{ rows: Promotion[]; total: number; usedUp: ReadonlySet<string> }> {
    const usedUp = await this.usedUp();
    const [rows, total] = await this.emFactory().findAndCount(
      Promotion,
      page.status === undefined ? {} : promotionStatusWhere(page.status, page.now ?? new Date(), usedUp),
      {
        orderBy: { name: 'asc', id: 'asc' },
        offset: page.offset,
        ...(page.limit === undefined ? {} : { limit: page.limit }),
      },
    );
    return { rows, total, usedUp };
  }

  /** The promotions whose total limit of uses is reached. */
  usedUp(): Promise<ReadonlySet<string>> {
    return this.usageService.usedUp();
  }

  async getById(id: string): Promise<Promotion> {
    if (!isUuidShape(id)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Promotion ${id} not found.`);
    const row = await this.emFactory().findOne(Promotion, { id });
    if (!row) throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Promotion ${id} not found.`);
    return row;
  }

  /**
   * Create a promotion — the `promotion.create` Command (issue #1844). It is
   * bound to the system-default channel after its Command commits, as it was
   * before the write was a Command. A code another promotion has is refused
   * (issue #4014).
   */
  async create(input: UpsertPromotionInput): Promise<Promotion> {
    const row = await refusingTakenCode(input, () =>
      this.commandBus.run(makeCreatePromotionCommand({ input, validate: this.#validate })),
    );
    await this.salesChannelMembership.bindToDefaultIfEmpty('promotion', row.id);
    return row;
  }

  /** Feature 045 — update an existing promotion by id (admin edit path): the `promotion.update` Command. */
  async updateById(id: string, input: UpsertPromotionInput): Promise<Promotion> {
    const { promotion } = await refusingTakenCode(input, () =>
      this.commandBus.run(makeUpdatePromotionCommand({ promotionId: id, input, validate: this.#validate })),
    );
    return promotion;
  }

  /** The input checks, as the promotion Commands run them on their own transaction. */
  readonly #validate: PromotionInputValidator = (em, input, existing) =>
    this.validateUpsertInput(em, input, existing);

  private async validateUpsertInput(
    em: EntityManager,
    input: UpsertPromotionInput,
    existing: Promotion | null,
  ): Promise<void> {
    if (input.criteria) {
      // A criterion already stored, sent back unchanged, is not refused: removing another one must not
      // fail because an attribute has since been taken out of promotion rules.
      await this.validateCriteria(
        input.criteria.filter((criterion) => !existing?.criteria.some((stored) => isDeepStrictEqual(stored, criterion))),
      );
    }
    if (input.code && input.code !== existing?.code && (await em.count(Promotion, { code: input.code })) > 0) {
      throw codeTaken(input.code);
    }
    assertEndAfterStart(input, existing);
    assertRuleValues(input.rule, existing?.ruleDefinition);
    if (input.action && !this.actionRegistry.has(input.action.type)) {
      throw new HttpError(
        400,
        ERROR_CODES.VALIDATION_FAILED,
        `unknown_promotion_action: ${input.action.type}`,
      );
    }
    if (input.ruleId) {
      if (!isUuidShape(input.ruleId)) {
        throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, `rule_not_found: ${input.ruleId}`);
      }
      const ruleRow = await em.findOne(PromotionRuleEntity, { id: input.ruleId });
      if (!ruleRow) {
        throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, `rule_not_found: ${input.ruleId}`);
      }
    }
    if (input.currency != null) {
      await this.validateCurrency(
        input.currency,
        existing ? dispatchValidatorMode(existing.currency, input.currency) : 'create-or-change',
      );
    }
  }

  /**
   * The `promotion.delete` Command (issue #2474). An id that is not a uuid, or
   * names no promotion, is a quiet no-op that records nothing and runs no hook.
   */
  async remove(id: string): Promise<void> {
    if (!isUuidShape(id)) return;
    try {
      await this.commandBus.run(makeDeletePromotionCommand(id));
    } catch (err) {
      if (!(err instanceof PromotionToDeleteMissingError)) throw err;
    }
  }

  private async validateCurrency(
    currency: string,
    mode: 'create-or-change' | 'unchanged',
  ): Promise<void> {
    try {
      await this.dictionaryValidator.validateCurrencyCode(currency, mode);
    } catch (err) {
      if (err instanceof DictionaryReferenceError) {
        throw new HttpError(
          409,
          err.code,
          err.code === 'DICTIONARY_ENTRY_INACTIVE'
            ? `Currency code ${err.entryCode} is no longer available for promotions.`
            : `Currency code ${err.entryCode} is not recognised.`,
          [{ path: 'currency', issue: err.code }],
        );
      }
      throw err;
    }
  }

  async applyToCart(snapshot: CartSnapshot): Promise<PromotionApplication> {
    const em = this.emFactory();
    const now = new Date();

    // The net subtotal, answered as `subtotal`, and the goods gross: what the
    // buyer pays, what a percent-off or free-unit action computes on (issue
    // #1350, owner ruling 2026-11-16), and what a minimum spend, a cart-total
    // threshold, a "spend X" step and a fixed amount's cap compare (issue
    // #1396, owner ruling 2026-11-17).
    const subtotal = linesSubtotal(snapshot.lines);
    const grossSubtotal = linesGross(snapshot.lines);

    const all = await em.find(Promotion, { isActive: true });

    // Feature 045 (US3) — resolve a presented code through the coupon table
    // (legacy `promotions.code` gating is preserved below for back-compat).
    let couponMatch: { promotionId: string; couponId: string; coupon: PromotionCoupon } | null = null;
    const couponedPromotionIds = new Set<string>();
    if (all.length > 0) {
      const coupons = await em.find(PromotionCoupon, {
        promotionId: { $in: all.map((p) => p.id) },
        isActive: true,
      });
      for (const c of coupons) couponedPromotionIds.add(c.promotionId);
      if (snapshot.promotionCode) {
        const match = coupons.find((c) => c.code === snapshot.promotionCode);
        if (match) couponMatch = { promotionId: match.promotionId, couponId: match.id, coupon: match };
      }
    }

    // Feature 026 US5 — when org-targeted promotions are present and the
    // snapshot carries an organizationId, resolve that org's status once.
    // Org-targeted promotions only apply if the org is `active`; `null` (org
    // missing or soft-deleted) skips them too. The resolver is required since
    // issue #251 — "no resolver wired, no gate" used to be a branch, and it
    // was the branch every helper-built service took.
    let orgStatusCheckResult: 'allow' | 'skip-org-targeted' = 'allow';
    if (snapshot.organizationId) {
      const hasOrgTargeted = all.some((p) => p.organizationId === snapshot.organizationId);
      if (hasOrgTargeted) {
        const status = await this.resolveOrganizationStatus(snapshot.organizationId);
        if (status !== 'active') {
          orgStatusCheckResult = 'skip-org-targeted';
        }
      }
    }

    // Feature 052 (US3) — sales-channel gate (FR-004 / FR-005). Resolve the set
    // of promotion ids bound to the cart's resolved channel and reject any
    // promotion whose `sales_channel_promotions` binding excludes it. The cart's
    // channel is `snapshot.salesChannelId`, which the cart→snapshot mappers always
    // populate explicitly (a uuid, or `null` when the cart resolved to no channel):
    //   - a uuid  → keep only promotions bound to that channel;
    //   - `null`  → the cart resolved to no channel → nothing matches (fail closed);
    //   - absent  → a legacy caller that does not participate in channel scoping →
    //               the gate is skipped (neutrality; every real caller sends the field).
    // The bridge is read only through SalesChannelMembershipPort (Principle
    // XII's accessor clause, enforced by `check:module-boundary`'s `sql`
    // predicate since D-87). The accessor is required since issue #251: it used
    // to be optional, and "not wired ⇒ no channel filtering" is the shape
    // Principle XII exists to forbid. This is an interim predicate subsumed by
    // the future unified channel resolver (spec 03).
    let channelPromotionIds: Set<string> | null = null;
    if (all.length > 0 && snapshot.salesChannelId !== undefined) {
      if (snapshot.salesChannelId) {
        const ids = new Set<string>();
        const pageSize = 500;
        let page = 0;
        for (;;) {
          const { entityIds, total } = await this.salesChannelMembership.listEntityIdsForChannel(
            snapshot.salesChannelId,
            'promotion',
            page,
            pageSize,
          );
          for (const id of entityIds) ids.add(id);
          if (entityIds.length === 0 || ids.size >= total) break;
          page += 1;
        }
        channelPromotionIds = ids;
      } else {
        // Null / unresolved channel → nothing matches (fail closed, FR-005).
        channelPromotionIds = new Set<string>();
      }
    }

    let eligible = all.filter((p) => {
      if (channelPromotionIds && !channelPromotionIds.has(p.id)) return false;
      if (p.validFrom && now < p.validFrom) return false;
      if (p.validUntil && now > p.validUntil) return false;
      if (
        p.minCartSubtotal != null &&
        compareDecimals(p.minCartSubtotal, grossSubtotal) > 0
      ) {
        return false;
      }
      if (p.organizationId && p.organizationId !== snapshot.organizationId) return false;
      // Org-targeted promotions only fire for an active Organization.
      if (
        p.organizationId &&
        orgStatusCheckResult === 'skip-org-targeted'
      ) {
        return false;
      }
      if (p.customerGroupId && p.customerGroupId !== snapshot.customerGroupId) return false;
      // Legacy `promotions.code` gating.
      if (p.code) {
        if (!snapshot.promotionCode) return false;
        if (snapshot.promotionCode !== p.code) return false;
      }
      // Feature 045 (US3) — coupon-table gating: a promotion carrying coupons
      // applies only when the presented code resolves to one of its coupons.
      if (couponedPromotionIds.has(p.id) && couponMatch?.promotionId !== p.id) return false;
      return true;
    });

    // Feature 045 (US5) — soft-exclude promotions whose limits are already met
    // (best-effort; the atomic gate at placement is authoritative).
    const exhausted = await this.usageService.filterExhausted(eligible, {
      organizationId: snapshot.organizationId,
      customerAccountId: snapshot.customerAccountId ?? null,
    }, couponMatch?.coupon ?? null);
    if (exhausted.size > 0) eligible = eligible.filter((p) => !exhausted.has(p.id));

    // Feature 045 — apply in priority order (DESC) with deterministic
    // tie-break (createdAt ASC, then id). Coupon-presented promotions keep
    // their precedence within equal priority.
    eligible.sort((a, b) => {
      if (a.priority !== b.priority) return b.priority - a.priority;
      if (a.code && !b.code) return -1;
      if (!a.code && b.code) return 1;
      const t = a.createdAt.getTime() - b.createdAt.getTime();
      if (t !== 0) return t;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });

    // Feature 012 / US8 + 045 — pre-build the per-key attribute lookup for
    // every attribute referenced by a promotion's criteria OR its rule.
    const referencedKeys = new Set<string>();
    for (const p of eligible) {
      for (const c of p.criteria) {
        if (c.type === 'attribute') referencedKeys.add(c.attributeKey);
      }
    }
    // Feature 045 — pre-load named rules referenced by eligible promotions.
    const ruleIds = [...new Set(eligible.map((p) => p.ruleId).filter((id): id is string => !!id))];
    const rulesById = new Map<string, PromotionRule>();
    if (ruleIds.length > 0) {
      const rows = await em.find(PromotionRuleEntity, { id: { $in: ruleIds } });
      for (const r of rows) rulesById.set(r.id, r.definition);
    }
    for (const p of eligible) {
      if (!p.actionType) continue;
      const rule = resolveRule(p, rulesById);
      for (const key of extractRuleAttributeKeys(rule)) referencedKeys.add(key);
    }
    const attributeLookup = await this.buildAttributeLookup([...referencedKeys]);

    // Hydrate per-line `attributeValues` for any referenced key.
    const hydratedSnapshot =
      referencedKeys.size === 0
        ? snapshot
        : await this.hydrateLineAttributeValues(snapshot, [...referencedKeys]);

    const ruleCtx = buildRuleContext(hydratedSnapshot, grossSubtotal, attributeLookup, (info) =>
      this.auditLogger.info('promotion_rule_attribute_skipped', info),
    );

    // Every discount is a gross reduction (#926 D1): it comes off both running
    // bases, and the gross is the cap — 100 % off frees the goods VAT included.
    let workingSubtotal = subtotal;
    let workingGross = grossSubtotal;
    let workingDelivery = snapshot.deliveryTotal;
    let discountTotal = 0;
    const applied: PromotionApplication['appliedPromotions'] = [];
    // Issue #926 — which line each discount comes off, so its VAT falls at that line's rate.
    const lineDiscounts = new LineDiscounts(hydratedSnapshot.lines);

    for (const promotion of eligible) {
      // Feature 045 — action-based promotion: evaluate the typed rule, then
      // run the configured action through the registry against running totals.
      if (promotion.actionType) {
        const rule = resolveRule(promotion, rulesById);
        if (!evaluatePromotionRule(rule, ruleCtx)) continue;
        const action = joinAction(promotion);
        if (!action) continue;
        const applyCtx: CartApplyContext = {
          lines: hydratedSnapshot.lines,
          subtotal: workingSubtotal,
          grossSubtotal: workingGross,
          deliveryTotal: workingDelivery,
          currency: snapshot.currency,
        };
        const result = this.actionRegistry.apply(action, applyCtx);
        // What was really taken: less than asked where earlier promotions emptied the lines it applies to.
        const subDelta = lineDiscounts.take(
          round2(Math.max(0, Math.min(result.discountSubtotalDelta, workingGross))),
          lineDiscounts.weightsOf(result),
        );
        const delDelta = round2(Math.max(0, Math.min(result.discountDeliveryDelta, workingDelivery)));
        const amount = round2(subDelta + delDelta);
        if (amount <= 0) continue;
        workingSubtotal = Math.max(0, round2(workingSubtotal - subDelta));
        workingGross = round2(workingGross - subDelta);
        workingDelivery = round2(workingDelivery - delDelta);
        discountTotal = round2(discountTotal + amount);
        applied.push({
          promotionId: promotion.id,
          kind: null,
          actionType: promotion.actionType,
          couponId: couponMatch?.promotionId === promotion.id ? couponMatch.couponId : null,
          amount,
        });
        if (promotion.stopFurther) break;
        continue;
      }

      // Legacy kind/value promotion.
      // free_delivery reads no line; the others take the matching lines' exact sum (#417).
      const matching =
        promotion.kind === 'free_delivery' ? [] : this.matchingLines(hydratedSnapshot, promotion, attributeLookup);
      const lineBase = promotion.kind === 'free_delivery' ? snapshot.deliveryTotal : linesSubtotal(matching);
      if (lineBase <= 0 && promotion.kind !== 'free_delivery') continue;

      let amount = 0;
      if (promotion.kind === 'percentage_off') {
        // Of what the buyer pays for the matching lines (issue #1350).
        amount = percentOf(linesGross(matching), promotion.value ?? 0);
      } else if (promotion.kind === 'amount_off') {
        if (promotion.currency && promotion.currency !== snapshot.currency) continue;
        // Capped at what the buyer pays for the matching lines (issue #1396).
        amount = round2(Math.min(Number(promotion.value), linesGross(matching)));
      } else if (promotion.kind === 'free_delivery') {
        amount = round2(workingDelivery);
        workingDelivery = 0;
      }
      if (amount <= 0) continue;

      if (promotion.kind !== 'free_delivery') {
        // An earlier promotion may have left less of the matching lines than this one takes.
        amount = lineDiscounts.take(
          Math.min(amount, workingGross),
          hydratedSnapshot.lines.map((line) => (matching.includes(line) ? lineGrossExact(line) : 0)),
        );
        if (amount <= 0) continue;
        workingSubtotal = Math.max(0, round2(workingSubtotal - amount));
        workingGross = Math.max(0, round2(workingGross - amount));
      }
      discountTotal = round2(discountTotal + amount);
      applied.push({
        promotionId: promotion.id,
        kind: promotion.kind ?? null,
        actionType: null,
        couponId: couponMatch?.promotionId === promotion.id ? couponMatch.couponId : null,
        amount,
      });
      if (promotion.stopFurther) break;
    }

    // What the buyer still pays: the goods gross left plus the delivery left.
    const total = round2(workingGross + workingDelivery);
    return {
      subtotal,
      discountTotal,
      deliveryTotal: workingDelivery,
      total,
      appliedPromotions: applied,
      lineDiscounts: lineDiscounts.taken,
    };
  }

  /**
   * Feature 012 / US8 — validate a criteria array against the catalog
   * port. Throws `HttpError(400, ...)` for the documented error codes
   * (`attribute_not_found`, `attribute_not_promo_eligible`,
   * `invalid_criterion_op`, `invalid_criterion_values`,
   * `invalid_option_value`).
   */
  private async validateCriteria(criteria: PromotionCriterion[]): Promise<void> {
    for (const c of criteria) {
      if (c.type !== 'attribute') continue;
      const meta = await this.catalogPort.getAttributeWithOptions(c.attributeKey);
      if (!meta) {
        throw new HttpError(
          400,
          ERROR_CODES.VALIDATION_FAILED,
          `attribute_not_found: ${c.attributeKey}`,
        );
      }
      if (!meta.isPromoRule) {
        // The attribute exists and its own flag refuses it — catalogue
        // configuration the operator can change, so a code of its own rather
        // than `VALIDATION_FAILED` (issue #628).
        throw new HttpError(
          400,
          ERROR_CODES.PROMOTION_ATTRIBUTE_NOT_ELIGIBLE,
          `The attribute ${c.attributeKey} is not usable in promotion rules.`,
          { attributeKey: c.attributeKey },
        );
      }
      const allowed = allowedOpsFor(meta.valueType);
      if (!allowed.includes(c.op)) {
        throw new HttpError(
          400,
          ERROR_CODES.VALIDATION_FAILED,
          `invalid_criterion_op: ${c.op} not in [${allowed.join(', ')}] for ${meta.valueType}`,
        );
      }
      validateValuesShape(c.op, c.values, meta.valueType);
      // Per-option-value membership for select-style attributes.
      if (meta.valueType === 'select' || meta.valueType === 'enum' || meta.valueType === 'multiselect') {
        const allowedValues = new Set(meta.options.map((o) => o.value));
        for (const v of c.values) {
          if (!allowedValues.has(String(v))) {
            throw new HttpError(
              400,
              ERROR_CODES.VALIDATION_FAILED,
              `invalid_option_value: ${String(v)}`,
            );
          }
        }
      }
    }
  }

  private async buildAttributeLookup(keys: string[]): Promise<PromotionRuleAttributeLookup> {
    const map = new Map<
      string,
      {
        id: string;
        key: string;
        valueType: AttributeValueType;
        isPromoRule: boolean;
        options: Array<{ value: string }>;
      }
    >();
    if (keys.length === 0) {
      return { get: (k) => map.get(k) ?? null };
    }
    for (const key of keys) {
      const meta = await this.catalogPort.getAttributeWithOptions(key);
      if (meta) {
        map.set(key, {
          id: meta.id,
          key: meta.key,
          valueType: meta.valueType,
          isPromoRule: meta.isPromoRule,
          options: meta.options.map((o) => ({ value: o.value })),
        });
      }
    }
    return { get: (k) => map.get(k) ?? null };
  }

  private async hydrateLineAttributeValues(
    snapshot: CartSnapshot,
    referencedKeys: string[],
  ): Promise<CartSnapshot> {
    const productIds = [
      ...new Set(
        snapshot.lines
          .filter((l) => !l.attributeValues)
          .map((l) => l.productId),
      ),
    ];
    if (productIds.length === 0) return snapshot;

    const products = await this.productReadPort.findByIds(productIds);
    const valuesByProductId = new Map<string, Record<string, unknown>>();
    for (const p of products) {
      const values = p.attributeValues ?? {};
      const subset: Record<string, unknown> = {};
      for (const k of referencedKeys) {
        if (k in values) subset[k] = values[k];
      }
      valuesByProductId.set(p.id, subset);
    }
    return {
      ...snapshot,
      lines: snapshot.lines.map((l) =>
        l.attributeValues
          ? l
          : { ...l, attributeValues: valuesByProductId.get(l.productId) ?? {} },
      ),
    };
  }

  /** The lines a legacy promotion's product, category and criteria scope selects. */
  private matchingLines(
    snapshot: CartSnapshot,
    p: Promotion,
    attributeLookup: PromotionRuleAttributeLookup,
  ): CartSnapshot['lines'] {
    const ctx: PromotionRuleEvaluationContext = {
      attributeLookup,
      promotionId: p.id,
      onSkip: ({ promotionId, criterionAttributeKey, reason }) => {
        this.auditLogger.info('promotion_criterion_skipped', {
          promotionId,
          criterionAttributeKey,
          reason,
        });
      },
    };

    return snapshot.lines.filter((line) => {
      if (p.productId && line.productId !== p.productId) return false;
      if (p.categoryId && !line.categoryIds.includes(p.categoryId)) return false;
      return p.criteria.length === 0 || lineMatchesAllCriteria(p.criteria, line, ctx);
    });
  }
}

function allowedOpsFor(
  valueType: AttributeValueType,
): Array<'equals' | 'in' | 'range'> {
  switch (valueType) {
    case 'string':
      return ['equals', 'in'];
    case 'select':
    case 'enum':
      return ['equals', 'in'];
    case 'multiselect':
      return ['in'];
    case 'number':
    case 'price':
      return ['equals', 'range'];
    case 'boolean':
      return ['equals'];
    case 'date':
      return ['equals', 'range'];
    default:
      return [];
  }
}

function validateValuesShape(
  op: 'equals' | 'in' | 'range',
  values: readonly unknown[],
  valueType: AttributeValueType,
): void {
  if (op === 'equals' && values.length !== 1) {
    throw new HttpError(
      400,
      ERROR_CODES.VALIDATION_FAILED,
      'invalid_criterion_values: equals expects a single-element values array',
    );
  }
  if (op === 'range') {
    if (values.length !== 2) {
      throw new HttpError(
        400,
        ERROR_CODES.VALIDATION_FAILED,
        'invalid_criterion_values: range expects exactly [min, max]',
      );
    }
    const [min, max] = values;
    if (valueType === 'date') {
      if (!Number.isFinite(Date.parse(String(min))) || !Number.isFinite(Date.parse(String(max)))) {
        throw new HttpError(
          400,
          ERROR_CODES.VALIDATION_FAILED,
          'invalid_criterion_values: range requires ISO date-time bounds',
        );
      }
    } else {
      if (!Number.isFinite(Number(min)) || !Number.isFinite(Number(max))) {
        throw new HttpError(
          400,
          ERROR_CODES.VALIDATION_FAILED,
          'invalid_criterion_values: range requires numeric bounds',
        );
      }
    }
  }
  if (op === 'in' && values.length === 0) {
    throw new HttpError(
      400,
      ERROR_CODES.VALIDATION_FAILED,
      'invalid_criterion_values: in expects a non-empty values array',
    );
  }
  if (valueType === 'boolean' && op === 'equals') {
    if (typeof values[0] !== 'boolean') {
      throw new HttpError(
        400,
        ERROR_CODES.VALIDATION_FAILED,
        'invalid_criterion_values: boolean equals expects [true|false]',
      );
    }
  }
}

/** Reconstruct a `PromotionAction` from the stored `(type, config)` pair. */
function joinAction(promotion: Promotion): PromotionAction | null {
  if (!promotion.actionType) return null;
  return { type: promotion.actionType, ...promotion.actionConfig } as PromotionAction;
}

/** Resolve a promotion's effective rule (inline, named, or match-all). */
function resolveRule(promotion: Promotion, rulesById: Map<string, PromotionRule>): PromotionRule {
  if (promotion.ruleDefinition) return promotion.ruleDefinition;
  if (promotion.ruleId) return rulesById.get(promotion.ruleId) ?? { kind: 'all' };
  return { kind: 'all' };
}

/** Collect attribute keys referenced anywhere in a rule tree. */
function extractRuleAttributeKeys(rule: PromotionRule): string[] {
  const keys: string[] = [];
  const walk = (node: PromotionRule): void => {
    if (node.kind === 'group') {
      node.children.forEach(walk);
    } else if (node.kind === 'condition' && node.field.kind === 'attribute') {
      keys.push(node.field.attributeKey);
    }
  };
  walk(rule);
  return keys;
}

function coerceRuleValue(v: unknown): string | number | boolean {
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v;
  return String(v);
}

/** Build the cart-level rule-evaluation context from a hydrated snapshot. */
function buildRuleContext(
  snapshot: CartSnapshot,
  /** The goods gross the buyer pays — what `cartTotal` compares (issue #1396). */
  grossSubtotal: number,
  attributeLookup: PromotionRuleAttributeLookup,
  onSkip: (info: { attributeKey: string; reason: 'attribute_not_promo_eligible' }) => void,
): PromotionRuleContext {
  const attributeValues: Record<string, Array<string | number | boolean>> = {};
  for (const line of snapshot.lines) {
    const av = line.attributeValues ?? {};
    for (const [k, raw] of Object.entries(av)) {
      const bucket = (attributeValues[k] ??= []);
      if (Array.isArray(raw)) {
        for (const item of raw) bucket.push(coerceRuleValue(item));
      } else if (raw != null) {
        bucket.push(coerceRuleValue(raw));
      }
    }
  }
  const categoryIds = [...new Set(snapshot.lines.flatMap((l) => l.categoryIds))];
  return {
    cartTotal: grossSubtotal,
    paymentMethodCode: snapshot.paymentMethodCode ?? null,
    deliveryMethodCode: snapshot.deliveryMethodCode ?? null,
    deliveryCountry: snapshot.deliveryCountry ?? null,
    deliveryPostalCode: snapshot.deliveryPostalCode ?? null,
    organizationId: snapshot.organizationId,
    customerGroupId: snapshot.customerGroupId,
    categoryIds,
    attributeValues,
    isPromoEligibleAttribute: (key) => attributeLookup.get(key)?.isPromoRule ?? false,
    onSkip,
  };
}

/** Refuses dates that end a promotion before it starts; dates already stored, sent back unchanged, are not refused. */
function assertEndAfterStart(input: UpsertPromotionInput, existing: Promotion | null): void {
  const timeOf = (sent: string | null | undefined, stored: Date | null | undefined): number | null =>
    sent === undefined ? (stored?.getTime() ?? null) : sent === null ? null : new Date(sent).getTime();
  const from = timeOf(input.validFrom, existing?.validFrom);
  const until = timeOf(input.validUntil, existing?.validUntil);
  if (from === null || until === null || until > from) return;
  if (existing && from === existing.validFrom?.getTime() && until === existing.validUntil?.getTime()) return;
  throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, 'The end of a promotion must be later than its start.', [
    { path: 'validUntil', issue: 'ends_before_start' },
  ]);
}
