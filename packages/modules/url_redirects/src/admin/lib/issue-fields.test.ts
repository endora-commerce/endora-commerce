import { describe, expect, it } from 'vitest';
import { URL_REDIRECT_ERROR_CODES } from '@endora-commerce/contracts';
import { fieldOfIssue } from './issue-fields.js';

/**
 * `specs/213-url-redirects/` T067 (designer review, M1): a refusal that is about one field is
 * shown at that field; the rest stay with the form.
 */
describe('fieldOfIssue', () => {
  it('ties the address refusals to the old address', () => {
    for (const code of [
      'URL_REDIRECT_SOURCE_INVALID',
      'URL_REDIRECT_SOURCE_PROTECTED',
      'URL_REDIRECT_SOURCE_TAKEN',
      'URL_REDIRECT_SOURCE_CASE_VARIANT',
      'URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED',
      'URL_REDIRECT_PATTERN_INVALID',
    ]) {
      expect(fieldOfIssue({ code })).toBe('source');
    }
  });

  it('ties an address whose query does not fit the setting to Query string (#3349)', () => {
    const code = 'URL_REDIRECT_SOURCE_INVALID';
    expect(fieldOfIssue({ code, details: { reason: 'query_without_match' } })).toBe('queryHandling');
    expect(fieldOfIssue({ code, details: { reason: 'match_without_query' } })).toBe('queryHandling');
    expect(fieldOfIssue({ code, details: { reason: 'dot_segment' } })).toBe('source');
  });

  it('ties the target refusals to the path or address target, and a missing entity to the picker', () => {
    expect(fieldOfIssue({ code: 'URL_REDIRECT_TARGET_INVALID' })).toBe('target');
    expect(fieldOfIssue({ code: 'URL_REDIRECT_TARGET_OFFSITE' })).toBe('target');
    expect(fieldOfIssue({ code: 'URL_REDIRECT_TARGET_ENTITY_NOT_FOUND' })).toBe('entity');
  });

  it('ties a language the channel does not offer to the language', () => {
    expect(fieldOfIssue({ code: 'URL_REDIRECT_LANGUAGE_NOT_SERVED' })).toBe('language');
  });

  it('keeps a loop, a chain, a hidden page, the limit and a version conflict with the form', () => {
    for (const code of [
      'URL_REDIRECT_LOOP',
      'URL_REDIRECT_CHAIN',
      'URL_REDIRECT_SHADOWS_LIVE_PAGE',
      'URL_REDIRECT_LIMIT_REACHED',
      'URL_REDIRECT_VERSION_CONFLICT',
      'URL_REDIRECT_RULE_NOT_FOUND',
      'URL_REDIRECT_CASE_VARIANTS_EXIST',
      'SOMETHING_ELSE',
    ]) {
      expect(fieldOfIssue({ code })).toBeNull();
    }
  });

  it('names only refusal codes the contract declares', () => {
    for (const code of [
      'URL_REDIRECT_SOURCE_INVALID',
      'URL_REDIRECT_TARGET_OFFSITE',
      'URL_REDIRECT_TARGET_ENTITY_NOT_FOUND',
      'URL_REDIRECT_LANGUAGE_NOT_SERVED',
    ]) {
      expect(URL_REDIRECT_ERROR_CODES as readonly string[]).toContain(code);
    }
  });
});
