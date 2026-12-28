import { describe, expect, it } from 'vitest';
import { RECORD_VALUE_LIST_MAX, RECORD_VALUE_TEXT_MAX, changedRecordValues } from './record-values.js';

/** `specs/conventions/audit-state.md` §3 (issues #1031, #3627). */
describe('changedRecordValues', () => {
  it('keeps both sides of what differs, sorted, and a missing value as null', () => {
    const changed = changedRecordValues({ b: 'x', a: 1, same: [1] }, { a: 2, c: true, same: [1] });
    expect(changed).toEqual({ before: { a: 1, b: 'x', c: null }, after: { a: 2, b: null, c: true } });
    expect(Object.keys(changed.after)).toEqual(['a', 'b', 'c']);
  });

  it('tells null from nothing apart only where there is a difference', () => {
    expect(changedRecordValues({ a: null }, {})).toEqual({ before: {}, after: {} });
  });

  it('shortens a long text and a long list, and says so', () => {
    const text = 'x'.repeat(RECORD_VALUE_TEXT_MAX + 1);
    const list = Array.from({ length: RECORD_VALUE_LIST_MAX + 1 }, (_, index) => index);
    expect(changedRecordValues({ list: [], text: '' }, { list, text }).after).toEqual({
      list: { shortened: true, value: list.slice(0, RECORD_VALUE_LIST_MAX) },
      text: { shortened: true, value: text.slice(0, RECORD_VALUE_TEXT_MAX) },
    });
  });

  it('keeps no document, and no difference that lies past the cut', () => {
    const long = 'x'.repeat(RECORD_VALUE_TEXT_MAX);
    expect(changedRecordValues({ page: null, text: `${long}a` }, { page: { content: [] }, text: `${long}b` })).toEqual({
      before: {},
      after: {},
    });
  });

  it('never cuts between the halves of a surrogate pair', () => {
    const text = `${'x'.repeat(RECORD_VALUE_TEXT_MAX - 1)}😀 and more`;
    expect(changedRecordValues({ text: null }, { text }).after).toEqual({
      text: { shortened: true, value: 'x'.repeat(RECORD_VALUE_TEXT_MAX - 1) },
    });
  });
});
