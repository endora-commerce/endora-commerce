import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  lenientChoice, lenientChoices, lenientId, lenientIds, lenientInteger, lenientLanguage, lenientQuantity, lenientSingleId, lenientSwitch, lenientText, lenientTrimmed, openChoice,
} from './lenient-query.js';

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

  it('an id that narrows no list is refused when empty, and is none when repeated', () => {
    const digits = ID.replaceAll('-', '');
    expect([digits, '', 'nope', [ID, ID]].map((value) => read(lenientSingleId(), value))).toEqual([ID, 'refused', 'refused', undefined]);
  });

  it('a quantity is 1 wherever it is no quantity', () => {
    const texts = [undefined, '10', '9.5', '1e1', ' 10 ', '', 'abc', '0', '-3', ['10', '2'], 'Infinity', '1e400'];
    expect(texts.map((value) => read(lenientQuantity(), value))).toEqual([
      undefined, 10, 9.5, 10, 10, 1, 1, 1, 1, 1, Number.MAX_VALUE, Number.MAX_VALUE,
    ]);
  });

  it('a language is the text as it came', () => {
    expect(['pl', '', 'nope', ['pl', 'en']].map((value) => read(lenientLanguage(), value))).toEqual(['pl', '', 'nope', undefined]);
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
      [lenientSingleId(), { type: 'string', format: 'uuid' }],
      [lenientQuantity(), { type: 'number', minimum: 1 }],
      [lenientLanguage(), { type: 'string', description: expect.stringContaining('`pl-PL`') as string }],
      [lenientChoice(['a']), { type: 'string', enum: ['a'] }],
      [lenientText(), { type: 'string' }],
    ];
    for (const [field, form] of fields) {
      expect(published(field)).toMatchObject({ properties: { field: form } });
      expect(published(field)).not.toHaveProperty('required');
    }
  });

  it('a trimmed text has no blanks around it, and is given once', () => {
    const field = lenientTrimmed(z.string().max(3));
    for (const none of [undefined, '', '  ']) expect(read(field, none)).toBeUndefined();
    expect(read(field, ' abc ')).toBe('abc');
    for (const wrong of ['abcd', ['a', 'b']]) expect(read(field, wrong)).toBe('refused');
    expect(published(field)).toMatchObject({ properties: { field: { type: 'string', maxLength: 3 } } });
  });

  it('of several choices, the known ones count', () => {
    const field = lenientChoices(['a', 'b']);
    expect(read(field, undefined)).toBeUndefined();
    expect(read(field, 'a')).toEqual(['a']);
    expect(read(field, ['a', 'x', 'b'])).toEqual(['a', 'b']);
    for (const none of ['', 'x']) expect(read(field, none)).toEqual([]);
    expect(published(field)).toMatchObject({ properties: { field: { type: 'array', items: { enum: ['a', 'b'] } } } });
  });
});
