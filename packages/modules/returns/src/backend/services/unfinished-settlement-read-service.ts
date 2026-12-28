import type { EntityManager } from '@mikro-orm/postgresql';
import type { UnfinishedSettlement, UnfinishedSettlementReadPort } from '@endora-commerce/contracts';
import { ReturnCase } from '../entities/return-case.entity.js';
import { caseReference } from '../domain/case-reference.js';

/** `unfinishedSettlementReadPort` — the order's settlement that was started and not finished, if any (issue #2903). */
export class UnfinishedSettlementReadService implements UnfinishedSettlementReadPort {
  constructor(
    private readonly emFactory: () => EntityManager,
    /** `returns.time_zone` for a channel. */
    readonly timeZoneFor: (salesChannelId: string) => Promise<string>,
  ) {}

  async findForOrder(orderId: string): Promise<UnfinishedSettlement | null> {
    const rc = await this.emFactory().findOne(
      ReturnCase,
      { orderId, settlementDecidedAt: { $ne: null } },
      { fields: ['id', 'rmaNumber'] },
    );
    return rc ? { returnCaseId: rc.id, reference: caseReference(rc) } : null;
  }
}
