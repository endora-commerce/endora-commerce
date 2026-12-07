import { describe, expect, it } from 'vitest';
import { escapeLikePattern } from './like-pattern.js';

describe('escapeLikePattern — text matched as itself by LIKE / ILIKE', () => {
  it('escapes the two wildcards and the escape character', () => {
    expect(escapeLikePattern('50%')).toBe('50\\%');
    expect(escapeLikePattern('a_b')).toBe('a\\_b');
    expect(escapeLikePattern('C\\D')).toBe('C\\\\D');
    expect(escapeLikePattern('%_\\')).toBe('\\%\\_\\\\');
  });

  it('leaves every other character alone', () => {
    expect(escapeLikePattern('Łódź 12-A.b*?[x]')).toBe('Łódź 12-A.b*?[x]');
    expect(escapeLikePattern('')).toBe('');
  });
});
