import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { lenientChoice, lenientId, lenientIds, lenientInteger, lenientSwitch, lenientText, openChoice } from './lenient-query.js';

/** Issue #3744: the values a hand-read query field took, and the form its schema publishes. */
const ID = '00000000-0000-4000-8000-0000000000a1';
const read = (field: z.ZodType, value: unknown): unknown => {
  const parsed = z.object({ field }).safeParse(value === undefined ? {} : { field: value });
  return parsed.success ? (parsed.data as { field?: unknown }).field : 'refused';
};
const published = (field: z.ZodType): unknown => z.toJSONSchema(z.object({ field }), { io: 'input' });

describe('lenient query fields', () => {
  it.each([
    [undefined, undefined], ['', undefined], ['2', 2], ['2abc', 2], ['2.9', 2], [['2', '5'], 2],
    ['-4', 1], ['0', 1], ['900', 50], ['9'.repeat(400), 50], ['abc', 'refused'],
  ])('a bounded number reads %j as %j', (value, expected) => {
    expect(read(lenientInteger({ min: 1, max: 50 }), value)).toBe(expected);
  });

  it('a number may have a value for an unreadable text and for 0, and no page is past the safe integers', () => {
    const size = lenientInteger({ min: 1, max: 100, unreadable: 20, zero: 20 });
    expect([read(size, 'abc'), read(size, '0'), read(size, '-1')]).toEqual([20, 20, 1]);
    const page = lenientInteger({ min: 0 });
    expect([read(page, '9007199254740991'), read(page, '99999999999999999999')]).toEqual([9007199254740991, 'refused']);
  });

  it('a switch is on for its own texts only', () => {
    const on = lenientSwitch('1', 'true');
    expect(['1', 'true', 'yes', '', ['1', '1']].map((value) => read(on, value))).toEqual([true, true, false, false, false]);
  });

  it('an id is read as PostgreSQL reads one', () => {
    const digits = ID.replaceAll('-', '');
    for (const value of [ID, digits, `{${ID}}`, ID.toUpperCase(), digits.replace(/(.{4})(?=.)/g, '$1-')]) {
      expect(read(lenientId(), value), value).toBe(ID);
    }
    expect(['', 'nope', `{${ID}`, [ID, ID]].map((value) => read(lenientId(), value))).toEqual([undefined, 'refused', 'refused', 'refused']);
    expect([[ID, digits], [ID, 'nope']].map((value) => read(lenientIds(), value))).toEqual([[ID, ID], 'refused']);
  });

  it('a choice keeps another text, or drops it where the route did', () => {
    const texts = ['a', '', 'x', ['a', 'b']];
    expect(texts.map((value) => read(openChoice(['a', 'b']), value))).toEqual(['a', undefined, 'x', ['a', 'b']]);
    expect(texts.map((value) => read(lenientChoice(['a', 'b']), value))).toEqual(['a', undefined, undefined, undefined]);
    expect(read(lenientText(), ['a', 'b'])).toBe('a, b');
  });

  it('publishes the form a client should send, and requires none of them', () => {
    const fields: [z.ZodType, object][] = [
      [lenientInteger({ min: 1, max: 50 }), { type: 'integer', minimum: 1, maximum: 50 }],
      [lenientSwitch('1'), { type: 'boolean' }],
      [lenientId(), { type: 'string', format: 'uuid' }],
      [lenientChoice(['a']), { type: 'string', enum: ['a'] }],
      [lenientText(), { type: 'string' }],
    ];
    for (const [field, form] of fields) {
      expect(published(field)).toMatchObject({ properties: { field: form } });
      expect(published(field)).not.toHaveProperty('required');
    }
  });
});
