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
    ['America/New_York', '2027-03-14T01:59', '2027-03-14T06:59:00.000Z'],
    ['America/New_York', '2027-03-14T03:00', '2027-03-14T07:00:00.000Z'],
    ['America/New_York', '2027-11-07T00:59', '2027-11-07T04:59:00.000Z'],
    ['America/New_York', '2027-11-07T02:00', '2027-11-07T07:00:00.000Z'],
  ])('%s %s is %s, and back', (zone, field, instant) => {
    expect(fieldToInstant(field, zone)).toBe(instant);
    expect(instantToField(instant, zone)).toBe(field);
  });

  it.each([
    ['Europe/Warsaw', '2026-03-29T02:30', '2026-03-29T01:30:00.000Z', '2026-03-29T03:30'],
    ['America/New_York', '2027-03-14T02:30', '2027-03-14T07:30:00.000Z', '2027-03-14T03:30'],
  ])('moves an hour the clock skips past the gap: %s %s', (zone, field, instant, shown) => {
    expect(fieldToInstant(field, zone)).toBe(instant);
    expect(instantToField(instant, zone)).toBe(shown);
  });

  it.each([
    ['Europe/Warsaw', '2026-10-25T02:30', '2026-10-25T01:30:00.000Z'],
    ['America/New_York', '2027-11-07T01:30', '2027-11-07T06:30:00.000Z'],
  ])('reads an hour the clock repeats as the later of the two: %s %s', (zone, field, instant) => {
    expect(fieldToInstant(field, zone)).toBe(instant);
    expect(instantToField(instant, zone)).toBe(field);
  });

  it('answers nothing for an empty field, and an empty field for nothing', () => {
    expect(fieldToInstant('', 'Europe/Warsaw')).toBeNull();
    expect(instantToField(null, 'Europe/Warsaw')).toBe('');
  });
});
