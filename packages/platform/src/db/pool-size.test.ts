import { describe, expect, it } from 'vitest';
import { parseDatabasePoolMax } from './pool-size.js';

describe('DATABASE_POOL_MAX', () => {
  it.each([[undefined], [''], ['  ']])('is 10 when not set (%j)', (value) => {
    expect(parseDatabasePoolMax(value)).toEqual({ max: 10 });
  });

  it.each([['3', 3], [' 25 ', 25]])('takes %j', (value, max) => {
    expect(parseDatabasePoolMax(value)).toEqual({ max });
  });

  it.each(['0', '-4', '2.5', 'ten', '99999999999999999999'])('warns about %j and keeps the default', (value) => {
    const { max, warning } = parseDatabasePoolMax(value);
    expect(max).toBe(10);
    expect(warning).toContain('DATABASE_POOL_MAX');
  });

  it.each(['1', '2'])('uses %s and warns that it is too small', (value) => {
    const { max, warning } = parseDatabasePoolMax(value);
    expect(max).toBe(Number(value));
    expect(warning).toContain('at least 3');
  });
});
