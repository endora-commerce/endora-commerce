import type { Data } from '@puckeditor/core';
import { describe, expect, it } from 'vitest';
import { clearFormerEnglishTexts, countFormerEnglishTexts } from './former-english-texts.js';

const FORMER = {
  'm.Totals': { labelPaid: 'Paid', labelGross: 'Total' },
  'm.Summary': { totalLabel: 'Total' },
};

const tree = (): Data =>
  ({
    root: { props: { note: 'Paid' } },
    content: [
      { type: 'm.Totals', props: { id: 'a', labelPaid: 'Paid', labelGross: 'Paid', size: 9 } },
      { type: 'm.Summary', props: { id: 'b', totalLabel: 'total' } },
      { type: 'm.Notes', props: { id: 'c', labelPaid: 'Paid' } },
    ],
    zones: { 'a:inner': [{ type: 'm.Summary', props: { id: 'd', totalLabel: 'Total' } }] },
  }) as Data;

describe('the English texts an earlier editor stored (issue #3443)', () => {
  it('counts a text only when it is the former default of its own field', () => {
    expect(countFormerEnglishTexts(tree(), FORMER)).toBe(2);
    expect(countFormerEnglishTexts(tree(), {})).toBe(0);
  });

  it('clears those and nothing else, and leaves the given layout as it was', () => {
    const before = tree();
    const cleared = clearFormerEnglishTexts(before, FORMER);
    const expected = tree();
    (expected.content[0]!.props as Record<string, unknown>)['labelPaid'] = '';
    (expected.zones!['a:inner']![0]!.props as Record<string, unknown>)['totalLabel'] = '';
    expect(cleared).toEqual(expected);
    expect(before).toEqual(tree());
    expect(countFormerEnglishTexts(cleared, FORMER)).toBe(0);
  });

  it('adds no zones to a layout that has none', () => {
    expect(
      clearFormerEnglishTexts({ root: { props: {} }, content: [] } as Data, FORMER),
    ).not.toHaveProperty('zones');
  });
});
