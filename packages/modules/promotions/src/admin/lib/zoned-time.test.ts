import { describe, expect, it } from 'vitest';
import { fieldToInstant, instantToField } from './zoned-time.js';

describe('a date field read in a named zone', () => {
  it.each([
    ['Europe/Warsaw', '2026-07-01T00:00', '2026-06-30T22:00:00.000Z'],
    ['Europe/Warsaw', '2026-12-31T23:59', '2026-12-31T22:59:00.000Z'],
    ['America/New_York', '2026-07-01T00:00', '2026-07-01T04:00:00.000Z'],
    ['Asia/Kolkata', '2026-07-01T00:00', '2026-06-30T18:30:00.000Z'],
    ['UTC', '2026-07-01T12:30', '2026-07-01T12:30:00.000Z'],
    // On both sides of the two changes of the clock.
    ['Europe/Warsaw', '2026-03-29T01:59', '2026-03-29T00:59:00.000Z'],
    ['Europe/Warsaw', '2026-03-29T03:00', '2026-03-29T01:00:00.000Z'],
    ['Europe/Warsaw', '2026-10-25T01:59', '2026-10-24T23:59:00.000Z'],
    ['Europe/Warsaw', '2026-10-25T03:00', '2026-10-25T02:00:00.000Z'],
  ])('%s %s is %s, and back', (zone, field, instant) => {
    expect(fieldToInstant(field, zone)).toBe(instant);
    expect(instantToField(instant, zone)).toBe(field);
  });

  it('moves an hour the clock skips past the gap', () => {
    const instant = fieldToInstant('2026-03-29T02:30', 'Europe/Warsaw');
    expect(instantToField(instant, 'Europe/Warsaw')).toBe('2026-03-29T03:30');
  });

  it('reads an hour the clock repeats as one of the two', () => {
    const instant = fieldToInstant('2026-10-25T02:30', 'Europe/Warsaw');
    expect(instantToField(instant, 'Europe/Warsaw')).toBe('2026-10-25T02:30');
  });

  it('answers nothing for an empty field, and an empty field for nothing', () => {
    expect(fieldToInstant('', 'Europe/Warsaw')).toBeNull();
    expect(instantToField(null, 'Europe/Warsaw')).toBe('');
  });
});
