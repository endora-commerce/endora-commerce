import { describe, expect, it } from 'vitest';
import { loopRefusal, loopSourceDetails, refusalError } from './issues.js';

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

/**
 * Review of #2726 delta, D3: a loop that was already in force still refuses the write (research
 * R-12 amendment N1 is unchanged), but says that it was there before and which rules form it.
 */
describe('loopRefusal', () => {
  const sources = [
    { source: '/l1', languageCode: null },
    { source: '/l2', languageCode: 'de' },
  ];

  it('names the cycle and its sources', () => {
    expect(loopRefusal(['a', 'b'], sources, false)).toEqual({
      code: 'URL_REDIRECT_LOOP',
      details: { ruleIds: ['a', 'b'], sources, sourceList: '/l1, /l2 (de)' },
    });
  });

  it('marks a loop that was already in force, with the token that picks its sentence', () => {
    const issue = loopRefusal(['a', 'b'], sources, true);
    expect(issue.details).toMatchObject({ ruleIds: ['a', 'b'], sources, sourceList: '/l1, /l2 (de)', preexisting: true, code: 'preexisting' });
    const message = refusalError(issue).message;
    expect(message).toContain('already');
    expect(message).toContain('/l1, /l2 (de)');
  });
});
