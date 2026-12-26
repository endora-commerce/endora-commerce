import type { EntityManager } from '@mikro-orm/postgresql';
import { roundHalfUp, type IssuedCorrection, type IssuedCorrectionLine, type IssuedCorrectionReadPort } from '@endora-commerce/contracts';
import { Invoice } from '../entities/invoice.entity.js';
import { InvoiceLine } from '../entities/invoice-line.entity.js';

/** `issuedCorrectionReadPort` — a correction by the key it was issued under (issue #2903). */
export class IssuedCorrectionReadService implements IssuedCorrectionReadPort {
  constructor(private readonly emFactory: () => EntityManager) {}

  async findByIdempotencyKey(idempotencyKey: string): Promise<IssuedCorrection | null> {
    const em = this.emFactory();
    const correction = await em.findOne(Invoice, { correctionIdempotencyKey: idempotencyKey, kind: 'correction' });
    if (!correction) return null;
    const lines = await em.find(InvoiceLine, { invoiceId: correction.id }, { orderBy: { ordinal: 'asc' } });
    return {
      invoiceId: correction.id,
      number: correction.number,
      currency: correction.currency,
      total: roundHalfUp(correction.total),
      issuedAt: correction.issuedAt,
      lines: lines.map((l) => ({
        kind: kindOf(l),
        orderItemId: l.orderItemId ?? null,
        quantity: Number(l.quantity),
        gross: roundHalfUp(l.grossValue),
      })),
    };
  }
}

/** A correction stores the kind of its charge lines only; goods name an order item, and what is left is the discount. */
function kindOf(l: InvoiceLine): IssuedCorrectionLine['kind'] {
  if (l.orderItemId) return 'goods';
  return l.lineKind === 'delivery' || l.lineKind === 'payment_surcharge' ? l.lineKind : 'discount';
}
