import { describe, expect, it } from 'vitest';
import { loopRefusal, loopSourceDetails, refusalError, refusalSentence, warningSentence, type RuleMessageTranslate } from './issues.js';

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

/**
 * `specs/213-url-redirects/` T081a — a refusal's and a warning's sentence in a language, from this
 * module's own bundle: `errors.<CODE>.<token>` when the details name a token the bundle has, else
 * `errors.<CODE>`; `import.refusal.<CODE>` for the file's own refusals; `warnings.<CODE>`. The
 * details fill the sentence's `{name}`s. With no sentence in the bundle, the English of this file.
 */
describe('refusalSentence / warningSentence (T081a)', () => {
  const bundle: Record<string, string> = {
    'errors.URL_REDIRECT_LOOP': 'pętla {sourceList}',
    'errors.URL_REDIRECT_LOOP.preexisting': 'istniejąca pętla {sourceList}',
    'errors.URL_REDIRECT_CHAIN': 'łańcuch',
    'import.refusal.DUPLICATE_IN_FILE': 'duplikat',
    'import.refusal.URL_REDIRECT_SOURCE_INVALID.query_without_match': 'kolumna query',
    'errors.URL_REDIRECT_SOURCE_INVALID': 'zła ścieżka',
    'warnings.CHAIN_FLATTENED': 'spłaszczono',
  };
  const asked: Array<{ key: string; language: string }> = [];
  const translate: RuleMessageTranslate = async (key, language, params) => {
    asked.push({ key, language });
    const text = bundle[key];
    return text === undefined ? null : text.replace(/\{(\w+)\}/g, (whole, name: string) => String(params?.[name] ?? whole));
  };

  it('reads errors.<CODE>.<token> when the details name a token the bundle has', async () => {
    const issue = loopRefusal(['a', 'b'], [{ source: '/a', languageCode: null }, { source: '/b', languageCode: null }], true);
    expect(await refusalSentence(issue, 'pl', translate)).toBe('istniejąca pętla /a, /b');
  });

  it('reads errors.<CODE> when the token has no sentence', async () => {
    expect(await refusalSentence({ code: 'URL_REDIRECT_CHAIN', details: { code: 'keep_remainder' } }, 'pl', translate)).toBe('łańcuch');
    const issue = loopRefusal(['a', 'b'], [{ source: '/a', languageCode: null }, { source: '/b', languageCode: null }], false);
    expect(await refusalSentence(issue, 'pl', translate)).toBe('pętla /a, /b');
  });

  it("reads the file's own refusals from import.refusal.<CODE>", async () => {
    expect(await refusalSentence({ code: 'DUPLICATE_IN_FILE', details: { line: 3 } }, 'pl', translate)).toBe('duplikat');
  });

  it('names the file’s column when the query of an address does not fit (#3362)', async () => {
    const refused = (reason: string) => refusalSentence({ code: 'URL_REDIRECT_SOURCE_INVALID', details: { reason } }, 'pl', translate);
    expect(await refused('query_without_match')).toBe('kolumna query');
    expect(await refused('match_without_query')).toBe('zła ścieżka');
    expect(await refused('dot_segment')).toBe('zła ścieżka');
  });

  it('answers the English of this file when the bundle has no sentence, or no translator is given', async () => {
    expect(await refusalSentence({ code: 'URL_REDIRECT_SOURCE_TAKEN' }, 'pl', translate)).toBe('Another redirect already uses this old address.');
    expect(await refusalSentence({ code: 'URL_REDIRECT_SOURCE_TAKEN' }, 'pl')).toBe('Another redirect already uses this old address.');
    expect(await refusalSentence({ code: 'URL_REDIRECT_CHAIN', details: { code: 'keep_remainder', unflattenable: 'keep_remainder' } })).toContain('flattening cannot fix it');
  });

  it('reads a warning from warnings.<CODE>, in the language asked for', async () => {
    asked.length = 0;
    expect(await warningSentence('CHAIN_FLATTENED', 'pl', translate)).toBe('spłaszczono');
    expect(asked).toEqual([{ key: 'warnings.CHAIN_FLATTENED', language: 'pl' }]);
    expect(await warningSentence('TARGET_MOVED', 'pl', translate)).toEqual(expect.any(String));
  });

  it('fills a warning\'s sentence from its details (T153)', async () => {
    bundle['warnings.LAZY_RULE_BEHIND_LANGUAGE_REDIRECT'] = 'użyj {prefixedSource} albo {languageCode}';
    expect(
      await warningSentence('LAZY_RULE_BEHIND_LANGUAGE_REDIRECT', 'pl', translate, { prefixedSource: '/en/old', languageCode: 'en-US', ignored: true }),
    ).toBe('użyj /en/old albo en-US');
  });
});
