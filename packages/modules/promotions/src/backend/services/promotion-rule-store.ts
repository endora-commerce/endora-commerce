import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, type PromotionRule, isUuidShape } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { PromotionRuleEntity } from '../entities/promotion-rule.entity.js';
import {
  makeCreatePromotionRuleCommand,
  makeDeletePromotionRuleCommand,
  makeUpdatePromotionRuleCommand,
  promotionsUsingRule,
} from '../commands/promotion-rule.commands.js';

/**
 * Feature 045 (US6) — CRUD for standalone, named promotion rules and the
 * dependency lookup used to surface / block deletion of in-use rules.
 *
 * The create, edit and removal are the `promotion_rule.create`, `.update` and
 * `.delete` Commands (issue #2474), so the bus records each write's one audit
 * entry on its transaction.
 */
export class PromotionRuleStore {
  constructor(
    private readonly emFactory: () => EntityManager,
    /** Issue #2474 — the Command Bus the three writes run through (Principle XIII). Only `run` is asked of it. */
    private readonly commandBus: Pick<CommandBus, 'run'>,
  ) {}

  async list(): Promise<PromotionRuleEntity[]> {
    return this.emFactory().find(PromotionRuleEntity, {}, { orderBy: { name: 'asc' } });
  }

  async getById(id: string): Promise<PromotionRuleEntity> {
    if (!isUuidShape(id)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Rule ${id} not found.`);
    const row = await this.emFactory().findOne(PromotionRuleEntity, { id });
    if (!row) throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Rule ${id} not found.`);
    return row;
  }

  /** Promotions referencing a named rule, for dependency surfacing (FR-019). */
  async usedBy(id: string): Promise<Array<{ id: string; name: string }>> {
    return promotionsUsingRule(this.emFactory(), id);
  }

  /** The `promotion_rule.create` Command. */
  async create(input: { name: string; description?: string | null; definition: PromotionRule }): Promise<PromotionRuleEntity> {
    return this.commandBus.run(makeCreatePromotionRuleCommand(input));
  }

  /** The `promotion_rule.update` Command. */
  async update(
    id: string,
    input: { name: string; description?: string | null; definition: PromotionRule },
  ): Promise<PromotionRuleEntity> {
    return this.commandBus.run(makeUpdatePromotionRuleCommand(id, input));
  }

  /** The `promotion_rule.delete` Command; an id that is not a uuid is a quiet no-op, as an unknown one is. */
  async remove(id: string): Promise<void> {
    if (!isUuidShape(id)) return;
    await this.commandBus.run(makeDeletePromotionRuleCommand(id));
  }
}
