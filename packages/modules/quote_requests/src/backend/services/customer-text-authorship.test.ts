import { describe, expect, it } from 'vitest';
import { carries, customerTextsOf, type AuthoredQuote, type AuthoredRevision } from './customer-text-authorship.js';

const ME = 'me';
/** The first line is product 0, the second product 1, and so on. */
const line = (lineNote: string | null, index: number) => ({ productId: `p${index}`, variantId: null, lineNote });
const rev = (revisionNumber: number, by: string | null, header: string | null, ...lines: (string | null)[]): AuthoredRevision => ({
  revisionNumber,
  createdByCustomerAccountId: by,
  headerNoteSnapshot: header,
  itemsSnapshot: lines.map(line),
});
const quote = (over: Partial<AuthoredQuote> & { id: string }): AuthoredQuote => ({
  sourceId: null,
  customerAccountId: ME,
  createdByAdminUserId: null,
  lines: [],
  revisions: [],
  ...over,
});
const mine = (quotes: AuthoredQuote[], id = 'a') => [...(customerTextsOf(quotes, ME).get(id) ?? [])].sort();

describe('customerTextsOf (issue #3914)', () => {
  it('takes the texts of the revisions the customer recorded, and no one else’s', () => {
    const revisions = [rev(1, ME, 'my header', 'my line'), rev(2, null, 'operator header', 'my line', 'operator line'), rev(3, 'colleague', 'theirs', 'my line')];
    expect(mine([quote({ id: 'a', headerNote: 'theirs', lines: ['my line'].map(line), revisions })])).toEqual(['my header', 'my line']);
  });

  it('takes a text the customer added to a colleague’s request', () => {
    const revisions = [rev(1, 'colleague', 'theirs'), rev(2, ME, 'theirs', 'mine')];
    expect(mine([quote({ id: 'a', customerAccountId: 'colleague', revisions })])).toEqual(['mine']);
  });

  it('does not take what the customer’s own revision only carried along', () => {
    const revisions = [rev(1, null, ' operator note '), rev(2, ME, 'operator note', 'mine')];
    expect(mine([quote({ id: 'a', createdByAdminUserId: 'op', revisions })])).toEqual(['mine']);
  });

  it('follows a text into the requests made from it, whoever made them', () => {
    const family = [
      quote({ id: 'c', sourceId: 'b', createdByAdminUserId: 'op', revisions: [rev(1, null, 'operator', 'mine')] }),
      quote({ id: 'b', sourceId: 'a', customerAccountId: 'colleague', revisions: [rev(1, 'colleague', 'theirs', 'mine')] }),
      quote({ id: 'a', revisions: [rev(1, ME, null, 'mine')] }),
    ];
    expect(mine(family, 'b')).toContain('mine');
    expect(mine(family, 'c')).toContain('mine');
    expect(mine(family, 'b')).not.toContain('theirs');
  });

  it('leaves a colleague’s text on a request the customer submitted again', () => {
    const family = [
      quote({ id: 'a', customerAccountId: 'colleague', revisions: [rev(1, 'colleague', null, 'theirs')] }),
      quote({ id: 'b', sourceId: 'a', revisions: [rev(1, ME, 'mine', 'theirs')] }),
    ];
    expect(mine(family, 'b')).toEqual(['mine']);
  });

  it('counts a text no revision explains as the contact’s, unless an operator created the request', () => {
    expect(mine([quote({ id: 'a', headerNote: 'old' })])).toEqual(['old']);
    expect(mine([quote({ id: 'a', headerNote: 'old', createdByAdminUserId: 'op' })])).toEqual([]);
    expect(mine([quote({ id: 'a', headerNote: 'old', customerAccountId: 'colleague' })])).toEqual([]);
    // Revision 1 is missing: who recorded revision 2 did not necessarily bring the text in.
    expect(mine([quote({ id: 'a', revisions: [rev(2, null, 'old')] })])).toEqual(['old']);
  });

  it('takes a later text in the same place that contains the whole of the customer’s, and no other', () => {
    const revisions = [
      rev(1, ME, 'call 600 100 200', 'my line', null),
      rev(2, null, 'call 600 100 200 (called back)', 'reworded', 'not mine at all'),
      rev(3, 'colleague', 'Done: call 600 100 200 (called back).', 'reworded', 'not mine at all'),
    ];
    const source = quote({ id: 'a', revisions });
    expect(mine([source])).toEqual(['Done: call 600 100 200 (called back).', 'call 600 100 200', 'call 600 100 200 (called back)', 'my line']);
    // On a request made from it as well: the same line, whoever wrote there.
    const copy = quote({ id: 'b', sourceId: 'a', createdByAdminUserId: 'op', lines: ['still my line', 'another'].map(line) });
    expect(mine([source, copy], 'b')).toContain('still my line');
    expect(mine([source, copy], 'b')).not.toContain('another');
  });

  it('ends on a source outside the family and on a cycle', () => {
    expect(mine([quote({ id: 'a', sourceId: 'gone', revisions: [rev(1, ME, 'mine')] })])).toEqual(['mine']);
    const cycle = [
      quote({ id: 'a', sourceId: 'b', revisions: [rev(1, ME, 'mine')] }),
      quote({ id: 'b', sourceId: 'a', revisions: [] }),
    ];
    expect(mine(cycle)).toEqual(['mine']);
  });
});

describe('carries (issue #3914)', () => {
  it.each([
    ['call 600 100 200, called back on Monday', '600 100 200'],
    ['(600 100 200)', '600 100 200'],
    ['„Proszę dzwonić”: tak', 'Proszę dzwonić'],
  ])('"%s" carries "%s"', (text, their) => {
    expect(carries(text, their)).toBe(true);
  });

  it('looks past an occurrence inside a word', () => {
    expect(carries('gatesides, gates', 'gates')).toBe(true);
  });

  it.each([
    ['kontakt', 'tak'],
    ['tak, proszę', 'tak'],
    ['10 sztuk', '1'],
    ['600 100 2001', '600 100 200'],
    ['nadmorska', 'morska'],
    ['Łódźka', 'Łódź'],
    ['gatesę', 'gates'],
    ['gatese\u0328', 'gatese'],
  ])('"%s" does not carry "%s"', (text, their) => {
    expect(carries(text, their)).toBe(false);
  });

  it('takes a short text only where it is the whole text', () => {
    expect(carries('tak', 'tak')).toBe(true);
  });
});
