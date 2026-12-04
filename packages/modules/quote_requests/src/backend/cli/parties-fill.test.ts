import { describe, expect, it } from 'vitest';
import { describePartiesFill } from './parties-fill.js';

/**
 * `specs/199-quote-request-parties/` T041, checkpoint A review — the summary prints each quote
 * left empty with its real reason and each failure with its id and error code.
 */
describe('describePartiesFill (199 checkpoint A)', () => {
  const row = (n: number, payer: string | null, skipped: 'several_payer_links' | 'branch_not_found' | 'payer_set' | null) => ({
    quoteRequestId: `id-${n}`,
    businessId: `RFQ-${n}`,
    organizationId: `org-${n}`,
    payerOrganizationId: payer,
    skipped,
  });

  it('prints the real reason of each skip, then each failure, and counts them', () => {
    const lines = describePartiesFill({
      applied: true,
      filled: 1,
      rows: [row(1, 'root', null), row(2, null, 'several_payer_links'), row(3, null, 'branch_not_found'), row(4, null, 'payer_set')],
      failed: [{ quoteRequestId: 'id-5', businessId: 'RFQ-5', code: 'CONFLICT', message: 'changed meanwhile' }],
    });
    expect(lines.find((l) => l.includes('RFQ-1'))).toContain('payer=root');
    expect(lines.find((l) => l.includes('RFQ-2'))).toContain('payer stays empty (several payer links: the operator picks)');
    expect(lines.find((l) => l.includes('RFQ-3'))).toContain('payer stays empty (the branch no longer exists)');
    expect(lines.find((l) => l.includes('RFQ-4'))).toContain('payer stays empty (a payer was set meanwhile)');
    expect(lines.find((l) => l.includes('RFQ-5'))).toBe('[quote_requests parties-fill] quote RFQ-5 (id-5) failed: CONFLICT changed meanwhile');
    expect(lines.find((l) => l.includes('examined='))).toBe('[quote_requests parties-fill] examined=5 filled=1 stays_empty=3 failed=1');
  });

  it('a dry run with nothing failed says so and keeps the count line shape', () => {
    const lines = describePartiesFill({ applied: false, filled: 0, rows: [row(1, 'root', null), row(2, null, 'several_payer_links')], failed: [] });
    expect(lines.find((l) => l.includes('examined='))).toBe('[quote_requests parties-fill] examined=2 would_fill=1 stays_empty=1 failed=0');
    expect(lines.at(-1)).toContain('dry run: nothing was written');
  });
});
