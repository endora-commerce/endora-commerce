import { describe, expect, it } from 'vitest';
import type { IssuedCorrection } from '@endora-commerce/contracts';
import { correctedCharge, correctedLines, disagreesWithEarlierAttempt } from './earlier-attempt.js';

const issued = (lines: Array<[kind: string, orderItemId: string | null, gross: string]>, total = '90.00') =>
  ({
    invoiceId: 'inv-1',
    number: 'KOR/1',
    total,
    lines: lines.map(([kind, orderItemId, gross]) => ({ kind, orderItemId, gross })),
  }) as unknown as IssuedCorrection;

describe('the correction an earlier attempt issued, read back per line (#2903)', () => {
  it('takes the discount off each line as it carries it now', () => {
    const correction = issued([['goods', 'A', '60.00'], ['goods', 'B', '40.00'], ['discount', null, '-10.00']]);
    expect(correctedLines(correction, [{ orderItemId: 'A', discount: '6.00' }, { orderItemId: 'B', discount: '4.00' }])).toEqual([
      { credit: '54.00', discount: '6.00' },
      { credit: '36.00', discount: '4.00' },
    ]);
  });

  it('shares the issued discount to the cent when the order carries another one now', () => {
    const correction = issued([['goods', 'A', '60.00'], ['goods', 'B', '40.00'], ['discount', null, '-10.00']]);
    const lines = correctedLines(correction, [{ orderItemId: 'A', discount: '1.00' }, { orderItemId: 'B', discount: '2.00' }]);
    expect(lines).toEqual([
      { credit: '56.67', discount: '3.33' },
      { credit: '33.33', discount: '6.67' },
    ]);
  });

  it('credits nothing of a line the correction does not name', () => {
    expect(correctedLines(issued([['goods', 'A', '60.00']]), [{ orderItemId: 'A', discount: '0.00' }, { orderItemId: 'B', discount: '0.00' }])).toEqual([
      { credit: '60.00', discount: '0.00' },
      { credit: '0.00', discount: '0.00' },
    ]);
  });

  it('reads the charges it credits', () => {
    const correction = issued([['delivery', null, '15.00']]);
    expect([correctedCharge(correction, 'delivery'), correctedCharge(correction, 'payment_surcharge')]).toEqual(['15.00', '0.00']);
  });

  it('names the correction, or the money that moved, in the refusal', () => {
    const context = { currency: 'PLN', lines: [{ returnCaseItemId: 'a', productName: 'Bolt', credit: '90.00' }] };
    expect(disagreesWithEarlierAttempt({ moved: null, correction: issued([]) }, context)).toMatchObject({
      code: 'RETURN_SETTLEMENT_DECIDED',
      details: { code: 'correction', number: 'KOR/1', total: '90.00', lineAmounts: 'Bolt: 90.00 PLN' },
    });
    expect(
      disagreesWithEarlierAttempt({ moved: { resolutionType: 'credit', amount: '90.00' }, correction: null }, context),
    ).toMatchObject({ details: { code: 'credit', total: '90.00' } });
  });
});
