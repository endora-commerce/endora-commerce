import { describe, expect, it } from 'vitest';
import { loopSourceDetails, refusalError } from './issues.js';

/**
 * Review of #2726, nit on `details.sources`: a loop refusal names each rule's old address as the
 * operator wrote it (`sourceDisplay`) with its language, so two rules on one path in different
 * languages, or a source stored percent-encoded, read as the operator knows them.
 */
describe('loopSourceDetails', () => {
  it('carries each source as written with its language, and lists them for the sentence', () => {
    const details = loopSourceDetails([
      { source: '/Sale/', languageCode: null },
      { source: '/sommer', languageCode: 'de' },
    ]);
    expect(details).toEqual({
      sources: [
        { source: '/Sale/', languageCode: null },
        { source: '/sommer', languageCode: 'de' },
      ],
      sourceList: '/Sale/, /sommer (de)',
    });
  });

  it('puts the list into the English sentence', () => {
    const error = refusalError({ code: 'URL_REDIRECT_LOOP', details: { ruleIds: ['a', 'b'], ...loopSourceDetails([{ source: '/x', languageCode: 'en' }]) } });
    expect(error.message).toContain('/x (en)');
  });
});
