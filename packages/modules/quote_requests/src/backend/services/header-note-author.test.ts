import { describe, expect, it } from 'vitest';
import { headerNoteIsOperators, type HeaderNoteRevision } from './header-note-author.js';

const by = (author: 'customer' | 'operator', revisionNumber: number, headerNoteSnapshot: string | null): HeaderNoteRevision => ({
  revisionNumber,
  headerNoteSnapshot,
  createdByCustomerAccountId: author === 'customer' ? 'customer-1' : null,
});

describe('headerNoteIsOperators', () => {
  it.each<[string, string | null, HeaderNoteRevision[], boolean]>([
    ['the customer wrote it', 'Call me', [by('customer', 1, 'Call me')], false],
    ['the operator wrote it on their own quote', 'Two weeks', [by('operator', 1, 'Two weeks')], true],
    ['the operator changed only the lines', 'Call me', [by('customer', 1, 'Call me'), by('operator', 2, 'Call me')], false],
    ['the operator saved it trimmed', 'Call me', [by('customer', 1, 'Call me\n'), by('operator', 2, 'Call me')], false],
    ['the operator rewrote it', 'Two weeks', [by('customer', 1, 'Call me'), by('operator', 2, 'Two weeks')], true],
    [
      'the operator rewrote it, then changed the lines',
      'Two weeks',
      [by('customer', 1, 'Call me'), by('operator', 2, 'Two weeks'), by('operator', 3, 'Two weeks')],
      true,
    ],
    ['the operator added one to a quote without', 'Two weeks', [by('customer', 1, null), by('operator', 2, 'Two weeks')], true],
    ['there is none', null, [by('operator', 1, null)], false],
    ['no revision was recorded', 'Two weeks', [], false],
    ['the revision before the oldest known one is missing', 'Call me', [by('operator', 2, 'Call me')], false],
    ['the latest revision holds another text', 'Call me', [by('operator', 1, 'Two weeks')], false],
  ])('%s', (_case, headerNote, revisions, expected) => {
    const currentRevisionNumber = Math.max(1, ...revisions.map((revision) => revision.revisionNumber));
    expect(headerNoteIsOperators({ headerNote, currentRevisionNumber }, revisions)).toBe(expected);
  });
});
