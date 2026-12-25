import { describe, expect, it, vi } from 'vitest';
import {
  answeringRuleIds,
  buildRedirectMap,
  compareRedirectRules,
  looksLikeRegex,
  matchRedirect,
  normalizeRequestPath,
  normalizeSource,
  notFoundPathAdmissible,
  PROTECTED_STOREFRONT_SEGMENTS,
  trailingSlashRedirect,
  validateTarget,
  type RedirectRuleDescriptor,
} from './url-redirect-matcher.js';
import {
  matcherVectors,
  NOT_FOUND_ADMISSIBLE_OPTIONS,
  NOT_FOUND_ADMISSIBLE_VECTORS,
  SOURCE_NORMALISATION_VECTORS,
  TRAILING_SLASH_VECTORS,
  vectorMap,
  vectorRule,
} from './url-redirect-matcher.vectors.js';

const MATCHER_VECTORS = matcherVectors();

/** `specs/213-url-redirects/` T007 — the shared vectors and the matcher's properties. */
describe('matchRedirect — shared vectors', () => {
  it.each(MATCHER_VECTORS.map((v) => [v.name, v] as const))('%s', (_name, vector) => {
    const decision = matchRedirect(vector.map, vector.request) ?? (vector.lazy ? matchRedirect(vector.lazy, vector.request) : null);
    expect(decision).toEqual(vector.expected);
  });
});

describe('trailingSlashRedirect — next@15.5.29 vectors', () => {
  it.each(TRAILING_SLASH_VECTORS.map((v) => [`${v.pathname}${v.search}`, v] as const))('%s', (_name, vector) => {
    expect(trailingSlashRedirect(vector.pathname, vector.search)).toEqual(vector.expected);
  });
});

describe('normalizeSource — repeated slashes, backslashes, encoding (ruling R1)', () => {
  it.each(SOURCE_NORMALISATION_VECTORS.map((v) => [v.source, v] as const))('%s', (_name, vector) => {
    const result = normalizeSource(vector.source, { matchType: 'exact', queryHandling: 'ignore', caseSensitive: false });
    expect(result.ok && result.source.path).toBe(vector.expected);
  });

  it('refuses a regex-looking source, an empty one, / and dot segments', () => {
    const opts = { matchType: 'exact', queryHandling: 'ignore', caseSensitive: false } as const;
    expect(normalizeSource('^/a', opts)).toMatchObject({ ok: false, problem: { code: 'URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED' } });
    expect(normalizeSource('', opts)).toMatchObject({ ok: false, problem: { code: 'URL_REDIRECT_SOURCE_INVALID' } });
    expect(normalizeSource('/', opts)).toMatchObject({ ok: false, problem: { code: 'URL_REDIRECT_SOURCE_INVALID' } });
    expect(normalizeSource('/a/../b', opts)).toMatchObject({ ok: false, problem: { code: 'URL_REDIRECT_SOURCE_INVALID' } });
    expect(normalizeSource('/api/x', opts)).toMatchObject({ ok: false, problem: { code: 'URL_REDIRECT_SOURCE_PROTECTED' } });
    expect(normalizeSource(`/${'a'.repeat(2048)}`, opts)).toMatchObject({ ok: false, problem: { code: 'URL_REDIRECT_SOURCE_INVALID' } });
  });

  it('accepts a pattern with literal parts and refuses bad wildcard placement', () => {
    const opts = { matchType: 'pattern', queryHandling: 'ignore', caseSensitive: false } as const;
    expect(normalizeSource('/Shop/*.HTML', opts)).toMatchObject({ ok: true, source: { path: '/shop/*.html', captureCount: 1 } });
    expect(normalizeSource('/*', opts)).toMatchObject({ ok: false, problem: { code: 'URL_REDIRECT_PATTERN_INVALID' } });
    expect(normalizeSource('/**', opts)).toMatchObject({ ok: false, problem: { code: 'URL_REDIRECT_PATTERN_INVALID' } });
    expect(normalizeSource('/a/**/b', opts)).toMatchObject({ ok: false, problem: { code: 'URL_REDIRECT_PATTERN_INVALID' } });
    expect(normalizeSource('/a/*x*', opts)).toMatchObject({ ok: false, problem: { code: 'URL_REDIRECT_PATTERN_INVALID' } });
    expect(normalizeSource(`/a${'/*'.repeat(9)}`, opts)).toMatchObject({ ok: false, problem: { code: 'URL_REDIRECT_PATTERN_INVALID' } });
  });

  it('keeps a match query sorted and canonical', () => {
    const result = normalizeSource('/list?b=2&a=%31', { matchType: 'exact', queryHandling: 'match', caseSensitive: false });
    expect(result).toMatchObject({ ok: true, source: { path: '/list', queryKey: 'a=1&b=2' } });
  });
});

describe('one spelling of an accented letter (issue #3147)', () => {
  const header = { channelId: 'c1', revision: 1, caseSensitive: true, notFoundLog: false, allowedHosts: [], languages: ['pl-PL'] };
  const exact = { matchType: 'exact', queryHandling: 'ignore', caseSensitive: true } as const;
  const stored = (sourcePath: string, extra: Partial<RedirectRuleDescriptor> = {}): RedirectRuleDescriptor => ({
    id: 'r1',
    scope: 'channel',
    matchType: 'exact',
    sourcePath,
    sourceQuery: [],
    languageCode: null,
    status: 301,
    queryHandling: 'ignore',
    keepRemainder: false,
    createdAt: '2026-12-24T00:00:00.000Z',
    target: { kind: 'path', path: '/cel-e\u0301' },
    ...extra,
  });
  const ask = (rules: RedirectRuleDescriptor[], rawPath: string, search = '') => matchRedirect(buildRedirectMap(header, rules), { rawPath, search, language: null });
  const spellings = ['/caf\u00e9', '/cafe\u0301', '/caf%C3%A9', '/cafe%CC%81'];

  it('normalises every spelling of a source to one', () => {
    expect(spellings.map((source) => normalizeSource(source, exact)).map((r) => r.ok && r.source.path)).toEqual(Array(4).fill('/caf%C3%A9'));
    const query = normalizeSource('/list?k=o\u0301', { ...exact, queryHandling: 'match' });
    expect(query.ok && query.source.queryKey).toBe('k=%C3%B3');
    const pattern = normalizeSource('/x/o\u0301-*', { ...exact, matchType: 'pattern' });
    expect(pattern.ok && pattern.source.path).toBe('/x/%C3%B3-*');
  });

  it('matches every spelling of a request, also with a source stored before it was normalised', () => {
    for (const source of ['/caf%C3%A9', '/cafe%CC%81']) {
      for (const path of spellings) {
        // The target is sent as the operator wrote it.
        expect(ask([stored(source)], path), `${source} for ${path}`).toMatchObject({ ruleId: 'r1', location: '/cel-e\u0301' });
      }
    }
    expect(ask([stored('/list', { queryHandling: 'match', sourceQuery: [['k', 'o%CC%81']] })], '/list', '?k=%C3%B3')).not.toBeNull();
    expect(ask([stored('/x/o%CC%81-*', { matchType: 'pattern' })], '/x/%C3%B3-1')).not.toBeNull();
    expect(ask([stored('/o%CC%81', { matchType: 'prefix' })], '/%C3%B3/1')).not.toBeNull();
  });

  it('lets the older of two rules that differ in the spelling alone win', () => {
    const later = stored('/cafe%CC%81', { id: 'r2', createdAt: '2026-12-25T00:00:00.000Z' });
    expect(ask([later, stored('/caf%C3%A9')], '/caf%C3%A9')).toMatchObject({ ruleId: 'r1' });
  });

  it('leaves case and percent-encoding as they were', () => {
    expect(ask([stored('/caf%C3%A9')], '/CAF%C3%89')).toBeNull();
    expect(normalizeRequestPath('/CAFE\u0301', { caseSensitive: false })).toEqual({ folded: ['caf%C3%A9'], preserved: ['CAF%C3%89'] });
    expect(normalizeRequestPath('/a%2Fb/%7Ex', { caseSensitive: true })?.preserved).toEqual(['a%2Fb', '~x']);
    // A pair with a composed letter only in lower case.
    expect(normalizeRequestPath('/J\u030c', { caseSensitive: false })?.folded).toEqual(normalizeRequestPath('/\u01f0', { caseSensitive: false })?.folded);
  });
});

describe('the storefront areas no rule may take over', () => {
  const exact = { matchType: 'exact', queryHandling: 'ignore', caseSensitive: true } as const;
  const header = {
    channelId: 'c1',
    revision: 1,
    caseSensitive: false,
    notFoundLog: false,
    allowedHosts: [],
    languages: ['en-US', 'pl-PL'],
  };
  const descriptor = (matchType: 'exact' | 'prefix' | 'pattern', sourcePath: string, languageCode: string | null = null) => ({
    id: `${matchType} ${sourcePath}`,
    scope: 'all' as const,
    matchType,
    sourcePath,
    sourceQuery: [],
    languageCode,
    status: 301 as const,
    queryHandling: 'ignore' as const,
    keepRemainder: false,
    createdAt: '2026-12-24T00:00:00.000Z',
    target: { kind: 'path' as const, path: '/catalog' },
  });

  it.each(PROTECTED_STOREFRONT_SEGMENTS)('refuses a source in /%s, in any case and below it', (segment) => {
    for (const source of [`/${segment}`, `/${segment}/`, `/${segment}/step`, `/${segment.toUpperCase()}`]) {
      expect(normalizeSource(source, exact), source).toMatchObject({ ok: false, problem: { code: 'URL_REDIRECT_SOURCE_PROTECTED' } });
    }
    for (const matchType of ['prefix', 'pattern'] as const) {
      const source = matchType === 'prefix' ? `/${segment}` : `/${segment}/**`;
      expect(normalizeSource(source, { ...exact, matchType }), source).toMatchObject({
        ok: false,
        problem: { code: 'URL_REDIRECT_SOURCE_PROTECTED' },
      });
    }
  });

  it('leaves the addresses a shop moves from another platform free', () => {
    for (const source of ['/catalog/product/view/7', '/search', '/orders', '/kontakt', '/checkout-info', '/my/cart']) {
      expect(normalizeSource(source, exact), source).toMatchObject({ ok: true });
    }
  });

  it.each([
    ['a prefix rule over a language', descriptor('prefix', '/pl')],
    ['a pattern over a language', descriptor('pattern', '/pl/**')],
    ['a pattern over part of a segment', descriptor('pattern', '/pl/ch*')],
    ['an address with its language prefix', descriptor('exact', '/pl/checkout')],
    ['a rule with a language', descriptor('exact', '/checkout', 'pl-PL')],
  ])('%s never answers for the checkout', (_name, rule) => {
    const map = buildRedirectMap(header, [rule]);
    const request = { rawPath: '/pl/checkout', search: '', language: { code: 'pl-PL', logicalPath: '/checkout', prefix: '/pl' } };
    expect(matchRedirect(map, request)).toBeNull();
    expect(answeringRuleIds(map, request)).toEqual([]);
  });

  it('a prefix rule over a language still answers for every other address', () => {
    const map = buildRedirectMap(header, [descriptor('prefix', '/pl')]);
    const request = { rawPath: '/pl/stara', search: '', language: { code: 'pl-PL', logicalPath: '/stara', prefix: '/pl' } };
    expect(matchRedirect(map, request)).toMatchObject({ kind: 'redirect' });
    expect(answeringRuleIds(map, request)).toHaveLength(1);
  });
});

describe('looksLikeRegex (ruling OQ-2)', () => {
  it.each(['^/a', '/a$', '/a/.*', '/a\\d+', '/(a|b)', '/[a-z]', '/a{2}', '(?i)/a', '/a.+'])('refuses %s', (source) => {
    expect(looksLikeRegex(source)).not.toBeNull();
  });
  it.each(['/a%28b%29', '/a+b', '/a$b', '/price%24', '/shop/*.html', '/a/**', '/a(b)'])('accepts %s', (source) => {
    expect(looksLikeRegex(source)).toBeNull();
  });
});

describe('notFoundPathAdmissible (research R-10, review 4)', () => {
  it.each(NOT_FOUND_ADMISSIBLE_VECTORS.map((v) => [v.path, v] as const))('%s', (_name, vector) => {
    expect(notFoundPathAdmissible(vector.path, NOT_FOUND_ADMISSIBLE_OPTIONS)).toBe(vector.expected);
  });
});

describe('validateTarget (research R-6)', () => {
  const hosts = ['shop.example'];
  it.each([
    ['/x', true],
    ['/', true],
    ['//evil.example', false],
    ['/\\evil.example', false],
    ['/a\\b', false],
    ['/a\nb', false],
    ['https://shop.example/x', true],
    ['https://SHOP.example/x', true],
    ['https://shop.example:443/x', true],
    ['https://shop.example:8443/x', false],
    ['https://user@shop.example/x', false],
    ['http://shop.example/x', false],
    ['https://127.0.0.1/x', false],
    ['https://[::1]/x', false],
    ['https://evil.example/x', false],
    ['javascript:alert(1)', false],
    ['x', false],
    // A `.` or `..` segment, plain or percent-encoded in either case, is never sent: resolved
    // against the request's URL, `/..//host/x` becomes `//host/x`, another site.
    ['/..//other.example/x', false],
    ['/.//other.example', false],
    ['/%2e%2e//other.example', false],
    ['/%2E%2E//other.example', false],
    ['/a/..//other.example', false],
    ['/%2e/x', false],
    ['/a/.%2E/b', false],
    ['/a/.', false],
    ['/a/..', false],
    ['/a/..?x=1', false],
    ['/a/..#top', false],
    // Dots that are not a whole segment, and dots after the path, are kept.
    ['/a/.b', true],
    ['/a/..b', true],
    ['/a/...', true],
    ['/a?next=/../x', true],
    ['/a#/../x', true],
    // The same of an absolute address: on the storefront's own host, Next sends it as its bare
    // path, so neither a dot segment nor a path starting with `//` is sent there either.
    ['https://shop.example/..//other.example/x', false],
    ['https://shop.example/%2E%2E//other.example', false],
    ['https://shop.example/a/.', false],
    ['https://shop.example//other.example/x', false],
    ['https://shop.example', true],
    ['https://shop.example?next=/../x', true],
    ['https://shop.example/a/..b', true],
  ] as const)('%s → %s', (target, expected) => {
    expect(validateTarget(target, hosts)).toBe(expected);
  });
});

describe('matcher properties', () => {
  const paths = ['/', '/a', '/A/b/', '//a//b', '/%61/b', '/\u017C\u00F3\u0142w/', '/x/%C4%B0', '/a b/c', '/a\\b'];

  it('normalisation is idempotent', () => {
    for (const caseSensitive of [false, true]) {
      for (const path of paths) {
        const once = normalizeRequestPath(path, { caseSensitive });
        expect(once).not.toBeNull();
        const again = normalizeRequestPath(`/${once!.folded.join('/')}`, { caseSensitive });
        expect(again?.folded).toEqual(once!.folded);
      }
    }
  });

  it('no generated input yields a location starting // or /\\', () => {
    const rules = [
      vectorRule({ matchType: 'pattern', sourcePath: '/go/*', target: { kind: 'path', path: '/$1' } }),
      vectorRule({ matchType: 'pattern', sourcePath: '/to/**', target: { kind: 'path', path: '/$1' } }),
      vectorRule({ matchType: 'prefix', sourcePath: '/pre', keepRemainder: true, target: { kind: 'path', path: '/' } }),
    ];
    const map = vectorMap(rules);
    const pieces = ['', '/', '//', '\\', '%2F', '%5C', '%2f%2f', 'evil.example', '..', '.', '%00', 'x'];
    let seen = 0;
    for (const head of ['/go/', '/to/', '/pre/']) {
      for (const a of pieces) {
        for (const b of pieces) {
          const decision = matchRedirect(map, { rawPath: `${head}${a}${b}`, search: '', language: null });
          if (decision?.kind === 'redirect') {
            seen++;
            expect(decision.location.startsWith('//')).toBe(false);
            expect(decision.location.startsWith('/\\')).toBe(false);
          }
        }
      }
    }
    expect(seen).toBeGreaterThan(0);
  });

  it('is linear on adversarial inputs: a 10 000-segment path against 1 000 patterns', () => {
    const rules: RedirectRuleDescriptor[] = [];
    for (let i = 0; i < 1000; i++) {
      rules.push(vectorRule({ matchType: 'pattern', sourcePath: `/a/${'*/'.repeat(i % 7)}x${i}/**`, target: { kind: 'path', path: '/t/$1' } }));
    }
    for (let i = 0; i < 1000; i++) rules.push(vectorRule({ matchType: 'prefix', sourcePath: `/a/p${i}`, target: { kind: 'path', path: '/t' } }));
    const map = vectorMap(rules);
    const rawPath = `/a${'/aaaa'.repeat(10_000)}`;
    const started = Date.now();
    for (let i = 0; i < 20; i++) expect(matchRedirect(map, { rawPath, search: '', language: null })).toBeNull();
    // A fixed budget, generous for a slow runner: 20 runs, well under a second.
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('constructs no RegExp from map data (ruling OQ-2)', () => {
    const map = vectorMap([
      vectorRule({ matchType: 'pattern', sourcePath: '/a/(x|y)*', target: { kind: 'path', path: '/b/$1' } }),
      vectorRule({ sourcePath: '/.*', target: { kind: 'path', path: '/c' } }),
    ]);
    const spy = vi.spyOn(globalThis, 'RegExp');
    try {
      matchRedirect(map, { rawPath: '/a/(x|y)zz', search: '?q=1', language: null });
      matchRedirect(map, { rawPath: '/.*', search: '', language: null });
      for (const vector of MATCHER_VECTORS) matchRedirect(vector.map, vector.request);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it('files every bucket in §3.1 order whatever order the rules were created in (shuffled input)', () => {
    const rules = [
      vectorRule({ sourcePath: '/s', scope: 'all', createdAt: '2026-01-01T00:00:00.000Z' }),
      vectorRule({ sourcePath: '/s', createdAt: '2026-03-01T00:00:00.000Z' }),
      vectorRule({ sourcePath: '/s', queryHandling: 'match', sourceQuery: [['a', '1']] }),
      vectorRule({ sourcePath: '/s', languageCode: 'en' }),
      vectorRule({ matchType: 'pattern', sourcePath: '/s/*' }),
      vectorRule({ matchType: 'pattern', sourcePath: '/s/**' }),
      vectorRule({ matchType: 'pattern', sourcePath: '/s/x*' }),
      vectorRule({ matchType: 'prefix', sourcePath: '/s' }),
      vectorRule({ matchType: 'prefix', sourcePath: '/s/t' }),
      vectorRule({ matchType: 'prefix', sourcePath: '/s', scope: 'all' }),
    ];
    const expected = [...rules].sort(compareRedirectRules).map((r) => r.id);
    let seed = 7;
    for (let round = 0; round < 25; round++) {
      const shuffled = [...rules];
      for (let i = shuffled.length - 1; i > 0; i--) {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        const j = seed % (i + 1);
        [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
      }
      const map = buildRedirectMap(
        { channelId: 'c', revision: 1, caseSensitive: false, notFoundLog: false, allowedHosts: [], languages: ['en'] },
        shuffled,
      );
      expect(map.rules.id).toEqual(expected);
      for (const bucket of [...Object.values(map.exact), ...Object.values(map.prefixes), ...Object.values(map.patterns)]) {
        expect([...bucket]).toEqual([...bucket].sort((a, b) => a - b));
      }
    }
  });
});

/**
 * `specs/213-url-redirects/` T082 — `answeringRuleIds`: every rule of a map that, alone in a map of
 * its own, would answer the request. The graph check asks it of one map of all the rules a change
 * touches instead of one map per rule (the import of 50 000 rows, SC-003), so it must agree with
 * that per-rule question exactly — including a rule that matches but whose target the map refuses,
 * and a rule a more specific one hides.
 */
describe('answeringRuleIds', () => {
  const rules: RedirectRuleDescriptor[] = [
    vectorRule({ sourcePath: '/a', target: { kind: 'path', path: '/to-a' } }),
    vectorRule({ sourcePath: '/a', queryHandling: 'match', sourceQuery: [['x', '1']], target: { kind: 'path', path: '/to-a-x' } }),
    vectorRule({ sourcePath: '/a', languageCode: 'de', target: { kind: 'path', path: '/to-a-de' } }),
    vectorRule({ matchType: 'prefix', sourcePath: '/a', target: { kind: 'path', path: '/to-prefix-a' } }),
    vectorRule({ matchType: 'prefix', sourcePath: '/a/b', keepRemainder: true, target: { kind: 'path', path: '/to-ab' } }),
    vectorRule({ matchType: 'pattern', sourcePath: '/a/*/c', target: { kind: 'path', path: '/to-c/$1' } }),
    vectorRule({ matchType: 'pattern', sourcePath: '/a/**', target: { kind: 'path', path: '/rest/$1' } }),
    vectorRule({ sourcePath: '/gone', status: 410, target: { kind: 'none' } }),
    // Matches, but its off-site target is refused by the map: it answers nothing, alone or not.
    vectorRule({ sourcePath: '/a/b', target: { kind: 'url', url: 'https://elsewhere.example/x' } }),
    vectorRule({ sourcePath: '/A-Case', target: { kind: 'path', path: '/to-case' } }),
  ];
  const requests = [
    { rawPath: '/a', search: '', language: null },
    { rawPath: '/a', search: '?x=1', language: null },
    { rawPath: '/de/a', search: '', language: { code: 'de', logicalPath: '/a', prefix: '/de' } },
    { rawPath: '/a/b', search: '', language: null },
    { rawPath: '/a/b/c', search: '', language: null },
    { rawPath: '/a/z/c', search: '', language: null },
    { rawPath: '/a/z/q/r', search: '', language: null },
    { rawPath: '/gone', search: '', language: null },
    { rawPath: '/a-case', search: '', language: null },
    { rawPath: '/nothing', search: '', language: null },
    { rawPath: '/_next/a', search: '', language: null },
  ] as const;

  it('is the set of rules each of which, alone, answers the request', () => {
    for (const caseSensitive of [false, true]) {
      const map = vectorMap(rules, { caseSensitive, languages: ['de'] });
      for (const request of requests) {
        const alone = rules
          .filter((rule) => matchRedirect(vectorMap([rule], { caseSensitive, languages: ['de'] }), request) !== null)
          .map((rule) => rule.id)
          .sort();
        expect([...answeringRuleIds(map, request)].sort(), `${request.rawPath}${request.search} (case-sensitive: ${caseSensitive})`).toEqual(alone);
      }
    }
  });

  it('names the winner whenever matchRedirect answers, and nothing when no rule matches', () => {
    const map = vectorMap(rules, { languages: ['de'] });
    for (const request of requests) {
      const decision = matchRedirect(map, request);
      if (decision !== null) expect(answeringRuleIds(map, request)).toContain(decision.ruleId);
    }
    expect(answeringRuleIds(map, { rawPath: '/nothing', search: '', language: null })).toEqual([]);
  });
});

describe('automatic rules in the map', () => {
  const at = (path: string) => ({ rawPath: path, search: '', language: null });

  it('are marked, and their decision says so; no other decision carries the mark', () => {
    const map = vectorMap([vectorRule({ sourcePath: '/written' }), vectorRule({ sourcePath: '/moved', automatic: true })]);
    expect(map.automatic?.map((index) => Object.entries(map.exact).find(([, rules]) => rules.includes(index))?.[0])).toEqual(['/moved']);
    expect(matchRedirect(map, at('/moved'))).toMatchObject({ kind: 'redirect', automatic: true });
    expect(matchRedirect(map, at('/written'))).not.toHaveProperty('automatic');
  });

  it('leave a map without one as it was', () => {
    expect(vectorMap([vectorRule({ sourcePath: '/written' })])).not.toHaveProperty('automatic');
  });
});
