import { describe, expect, it } from 'vitest';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { isValidUrlKey, urlKeyGrammarRefusal } from './product-url-keys-api.js';

/** The URL key's grammar as the editor checks it before Save, and the server's refusal of it. */
describe('isValidUrlKey', () => {
  it.each(['sruba-plaska-0161', 'drill', 'a1-b2', 'Sruba-Plaska'])('accepts %s (normalised as the server does)', (key) => {
    expect(isValidUrlKey(key)).toBe(true);
  });

  it.each(['śruba-płaska-0161', 'two words', 'double--hyphen', '-leading', 'trailing-', '', 'x'.repeat(161)])('refuses %j', (key) => {
    expect(isValidUrlKey(key)).toBe(false);
  });
});

describe('urlKeyGrammarRefusal', () => {
  const refusal = (code: string, details: unknown) => new ApiError(400, { error: { code, message: 'Request failed validation.', details } } as never);

  it('recognises a 400 at changes.urlKey, and counts the issues at other paths', () => {
    expect(urlKeyGrammarRefusal(refusal('VALIDATION_FAILED', [{ path: 'changes.urlKey', issue: 'must be kebab-case' }]))).toEqual({ unmapped: 0 });
    expect(urlKeyGrammarRefusal(refusal('VALIDATION_FAILED', [{ path: 'changes.urlKey.value', issue: 'must be kebab-case' }]))).toEqual({ unmapped: 0 });
    expect(
      urlKeyGrammarRefusal(
        refusal('VALIDATION_FAILED', [
          { path: 'changes.urlKey', issue: 'must be kebab-case' },
          { path: 'changes.name', issue: 'too long' },
        ]),
      ),
    ).toEqual({ unmapped: 1 });
  });

  it('is null for any other answer', () => {
    expect(urlKeyGrammarRefusal(refusal('VALIDATION_FAILED', [{ path: 'changes.name', issue: 'too long' }]))).toBeNull();
    expect(urlKeyGrammarRefusal(refusal('FIELD_RULE_VIOLATION', [{ path: 'changes.urlKey', message: 'x' }]))).toBeNull();
    expect(urlKeyGrammarRefusal(new Error('network'))).toBeNull();
  });
});
