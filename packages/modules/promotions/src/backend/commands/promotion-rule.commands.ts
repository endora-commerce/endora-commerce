import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, isUuidShape, type PromotionRule } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { PromotionRuleEntity } from '../entities/promotion-rule.entity.js';
import { Promotion } from '../entities/promotion.entity.js';
import { assertRuleValues } from '../services/rule-values-refusal.js';

/**
 * The named promotion rule Commands (issue #2474, Constitution XIII). `POST`,
 * `PUT` and `DELETE /api/v1/admin/promotion-rules` run `promotion_rule.create`,
 * `.update` and `.delete`; the Command Bus records each write's one audit
 * entry, with the actor it derives from the request, in the write's own
 * transaction. Until then `PromotionRuleStore` wrote the entry by hand.
 *
 * The action names, the object and the recorded state are the ones written by
 * hand before: the rule's name after a create and an edit, before a removal. A
 * rule is `@GlobalEntity` and is about no tenant-scoped record, so its entry
 * may carry its name (`specs/conventions/audit-state.md` §5).
 *
 * Not hookable, and not reversible.
 */
export interface PromotionRuleInput {
  name: string;
  description?: string | null;
  definition: PromotionRule;
}

/** Another rule already has this name (issue #628) — on create and on rename. */
function nameTaken(name: string): HttpError {
  return new HttpError(409, ERROR_CODES.PROMOTION_RULE_NAME_TAKEN, `A rule named ${name} already exists.`, { name });
}

function notFound(id: string): HttpError {
  return new HttpError(404, ERROR_CODES.NOT_FOUND, `Rule ${id} not found.`);
}

/** The promotions that reference a named rule, for dependency surfacing (FR-019). */
export async function promotionsUsingRule(
  em: EntityManager,
  ruleId: string,
): Promise<Array<{ id: string; name: string }>> {
  const rows = await em.find(Promotion, { ruleId }, { fields: ['id', 'name'] });
  return rows.map((p) => ({ id: p.id, name: p.name }));
}

/**
 * `promotion_rule.create` — writes a new named rule. A name another rule has
 * is refused `409 PROMOTION_RULE_NAME_TAKEN`; the `name` UNIQUE constraint is
 * the backstop. The id is chosen here so the entry names the row.
 */
export function makeCreatePromotionRuleCommand(input: PromotionRuleInput): Command<PromotionRuleEntity> {
  const id = randomUUID();
  return {
    action: 'promotion_rule.create',
    objectType: 'promotion_rule',
    objectId: id,
    run: async ({ em }) => {
      assertRuleValues(input.definition);
      const existing = await em.findOne(PromotionRuleEntity, { name: input.name });
      if (existing) throw nameTaken(input.name);
      const row = em.create(PromotionRuleEntity, {
        id,
        name: input.name,
        description: input.description ?? null,
        definition: input.definition,
      });
      em.persist(row);
      await em.flush();
      return { result: row, before: null, after: { name: row.name } };
    },
  };
}

/**
 * `promotion_rule.update` — replaces a rule's name, description and
 * definition. An unknown rule answers 404; a name another rule has is refused
 * `409 PROMOTION_RULE_NAME_TAKEN`. Both are refused inside the Command, so a
 * refusal writes and records nothing.
 */
export function makeUpdatePromotionRuleCommand(id: string, input: PromotionRuleInput): Command<PromotionRuleEntity> {
  return {
    action: 'promotion_rule.update',
    objectType: 'promotion_rule',
    objectId: id,
    run: async ({ em }) => {
      if (!isUuidShape(id)) throw notFound(id);
      const row = await em.findOne(PromotionRuleEntity, { id });
      if (!row) throw notFound(id);
      assertRuleValues(input.definition, row.definition);
      if (input.name !== row.name) {
        const clash = await em.findOne(PromotionRuleEntity, { name: input.name });
        if (clash) throw nameTaken(input.name);
      }
      row.name = input.name;
      row.description = input.description ?? null;
      row.definition = input.definition;
      await em.flush();
      return { result: row, before: null, after: { name: row.name } };
    },
  };
}

/**
 * `promotion_rule.delete` — removes a named rule no promotion uses. A rule a
 * promotion uses is refused `409 PROMOTION_RULE_IN_USE`. Removing a rule that
 * does not exist stays a quiet no-op, as it was: nothing is written and no
 * entry is recorded (`skipAudit`).
 */
export function makeDeletePromotionRuleCommand(id: string): Command<void> {
  return {
    action: 'promotion_rule.delete',
    objectType: 'promotion_rule',
    objectId: id,
    run: async ({ em }) => {
      const row = await em.findOne(PromotionRuleEntity, { id });
      if (!row) return { result: undefined, skipAudit: true };
      const inUse = await promotionsUsingRule(em, id);
      if (inUse.length > 0) {
        throw new HttpError(
          409,
          ERROR_CODES.PROMOTION_RULE_IN_USE,
          `This rule is used by ${inUse.length} promotion(s).`,
          { ruleId: row.id, promotionCount: inUse.length },
        );
      }
      const before = { name: row.name };
      em.remove(row);
      await em.flush();
      return { result: undefined, before, after: null };
    },
  };
}
