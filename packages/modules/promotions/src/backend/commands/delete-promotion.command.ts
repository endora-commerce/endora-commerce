import type { Command } from '@endora-commerce/platform/commands';
import { Promotion } from '../entities/promotion.entity.js';

/**
 * `promotion.delete` — an operator removes a promotion (issue #2474,
 * Constitution XIII; the write `PromotionService.remove` made by hand with a
 * co-transactional audit row until then).
 *
 * The audit state is what that row always recorded: the promotion's name and
 * code before the removal — a promotion is a platform-global record
 * (`specs/conventions/audit-state.md` §5). Removing a promotion that does not
 * exist stays a quiet no-op, as it was: nothing is written and no entry is
 * recorded (`skipAudit`).
 *
 * Not hookable (`PROMOTION_HOOKABLE_ACTIONS` does not name it), and not
 * reversible.
 */
export function makeDeletePromotionCommand(promotionId: string): Command<void> {
  return {
    action: 'promotion.delete',
    objectType: 'promotion',
    objectId: promotionId,
    run: async ({ em }) => {
      const row = await em.findOne(Promotion, { id: promotionId });
      if (!row) return { result: undefined, skipAudit: true };
      const before = { name: row.name, code: row.code };
      em.remove(row);
      await em.flush();
      return { result: undefined, before, after: null };
    },
  };
}
