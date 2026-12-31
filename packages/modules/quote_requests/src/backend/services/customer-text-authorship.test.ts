import { describe, expect, it } from 'vitest';
import { customerTextsOf, type AuthoredQuote, type AuthoredRevision } from './customer-text-authorship.js';

const ME = 'me';
const rev = (revisionNumber: number, by: string | null, header: string | null, ...lines: (string | null)[]): AuthoredRevision => ({
  revisionNumber,
  createdByCustomerAccountId: by,
  headerNoteSnapshot: header,
  itemsSnapshot: lines.map((lineNote) => ({ lineNote })),
});
const quote = (over: Partial<AuthoredQuote> & { id: string }): AuthoredQuote => ({
  sourceId: null,
  customerAccountId: ME,
  createdByAdminUserId: null,
  texts: [],
  revisions: [],
  ...over,
});
const mine = (quotes: AuthoredQuote[], id = 'a') => [...(customerTextsOf(quotes, ME).get(id) ?? [])].sort();

describe('customerTextsOf (issue #3914)', () => {
  it('takes the texts of the revisions the customer recorded, and no one else’s', () => {
    const revisions = [rev(1, ME, 'my header', 'my line'), rev(2, null, 'operator header', 'my line', 'operator line'), rev(3, 'colleague', 'theirs', 'my line')];
    expect(mine([quote({ id: 'a', texts: ['theirs', 'my line'], revisions })])).toEqual(['my header', 'my line']);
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
    expect(mine([quote({ id: 'a', texts: ['old'] })])).toEqual(['old']);
    expect(mine([quote({ id: 'a', texts: ['old'], createdByAdminUserId: 'op' })])).toEqual([]);
    expect(mine([quote({ id: 'a', texts: ['old'], customerAccountId: 'colleague' })])).toEqual([]);
    // Revision 1 is missing: who recorded revision 2 did not necessarily bring the text in.
    expect(mine([quote({ id: 'a', revisions: [rev(2, null, 'old')] })])).toEqual(['old']);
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
