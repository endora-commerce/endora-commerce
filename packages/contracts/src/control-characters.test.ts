import { describe, expect, it } from 'vitest';
import { hasControlCharacter } from './control-characters.js';

describe('hasControlCharacter', () => {
  it.each(['\u0000', 'a\u0000b', '\u0001', 'a\nb', 'a\tb', 'a\u001f', 'a\u007f'])('%j has one', (text) => {
    expect(hasControlCharacter(text)).toBe(true);
  });

  it.each(['', 'a', 'about-us', 'o nas', 'żółw', 'a/b', '%00', '\\u0000', '😀'])('%j has none', (text) => {
    expect(hasControlCharacter(text)).toBe(false);
  });
});
