import { describe, expect, it, vi } from 'vitest';
import {
  buildRedirectMap,
  compareRedirectRules,
  looksLikeRegex,
  matchRedirect,
  normalizeRequestPath,
  normalizeSource,
  notFoundPathAdmissible,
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
