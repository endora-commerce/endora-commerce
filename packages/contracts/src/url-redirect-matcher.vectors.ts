/**
 * Shared vectors for the URL redirect matcher — `specs/213-url-redirects/` T006.
 *
 * Run by `url-redirect-matcher.test.ts` here, and re-run by the storefront's and the backend's
 * tests so the three consumers of the one matcher cannot drift. Each map is built with
 * {@link buildRedirectMap} from rule descriptors listed in **reverse** of the order they win in,
 * so a vector also proves that the map builder, not the input order, decides precedence.
 *
 * Precedence is the total order of `contracts/storefront-map.md` §3.1; there is one vector per
 * tie-break step, named after the step.
 */
import {
  buildRedirectMap,
  type CompiledRedirectMap,
  type RedirectDecision,
  type RedirectMapHeader,
  type RedirectRequest,
  type RedirectRuleDescriptor,
  type TrailingSlashRedirect,
} from './url-redirect-matcher.js';

export const VECTOR_CHANNEL_ID = '00000000-0000-4000-8000-0000000000c1';

const HEADER: RedirectMapHeader = {
  channelId: VECTOR_CHANNEL_ID,
  revision: 1,
  caseSensitive: false,
  notFoundLog: true,
  allowedHosts: ['shop.example', 'b.example'],
  languages: ['pl', 'en'],
};

let sequence = 0;
/** A rule descriptor with defaults: exact, this channel, no language, 301, ignore. */
export function vectorRule(overrides: Partial<RedirectRuleDescriptor> & Pick<RedirectRuleDescriptor, 'sourcePath'>): RedirectRuleDescriptor {
  sequence += 1;
  return {
    id: `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`,
    scope: 'channel',
    matchType: 'exact',
    sourceQuery: [],
    languageCode: null,
    status: 301,
    queryHandling: 'ignore',
    keepRemainder: false,
    createdAt: '2026-12-01T00:00:00.000Z',
    target: { kind: 'path', path: '/new' },
    ...overrides,
  };
}

/** A map of `rules`, handed to the builder in reverse. */
export function vectorMap(rules: readonly RedirectRuleDescriptor[], header: Partial<RedirectMapHeader> = {}): CompiledRedirectMap {
  return buildRedirectMap({ ...HEADER, ...header }, [...rules].reverse());
}

function req(rawPath: string, search = '', language: RedirectRequest['language'] = null): RedirectRequest {
  return { rawPath, search, language };
}

function redirect(ruleId: string, location: string, status: 301 | 302 | 307 | 308 = 301): RedirectDecision {
  return { kind: 'redirect', ruleId, status, location };
}

export interface MatcherVector {
  readonly name: string;
  /** The public map. */
  readonly map: CompiledRedirectMap;
  /** The backend-only lazy set, consulted only when the public map missed (§3.1 step 0). */
  readonly lazy?: CompiledRedirectMap;
  readonly request: RedirectRequest;
  readonly expected: RedirectDecision | null;
}

/**
 * The matcher vectors, built per call: a module-scope build would run at import time, and the
 * package declares no side effects (`backend/test/unit/packages/package-side-effects.test.ts`).
 */
export function matcherVectors(): readonly MatcherVector[] {
  const vectors: MatcherVector[] = [];
  function add(name: string, rules: RedirectRuleDescriptor[], request: RedirectRequest, expected: RedirectDecision | null, header: Partial<RedirectMapHeader> = {}): void {
    vectors.push({ name, map: vectorMap(rules, header), request, expected });
  }

  // --- R-4: the three match types ---------------------------------------------------------------
  {
    const r = vectorRule({ sourcePath: '/old', target: { kind: 'path', path: '/new' } });
    add('R-4 exact', [r], req('/old'), redirect(r.id, '/new'));
    add('R-4 exact does not match a longer path', [r], req('/old/more'), null);
  }
  {
    const r = vectorRule({ matchType: 'prefix', sourcePath: '/old-blog', target: { kind: 'path', path: '/blog' } });
    add('R-4 prefix without keep-remainder', [r], req('/old-blog/post-1'), redirect(r.id, '/blog'));
    add('R-4 prefix matches its own path', [r], req('/old-blog'), redirect(r.id, '/blog'));
    add('R-4 prefix matches at a segment boundary only', [r], req('/old-blogger'), null);
  }
  {
    const r = vectorRule({ matchType: 'prefix', sourcePath: '/old-blog', keepRemainder: true, target: { kind: 'path', path: '/blog' } });
    add('R-4 prefix with keep-remainder', [r], req('/old-blog/2020/Post-1'), redirect(r.id, '/blog/2020/Post-1'));
  }
  {
    const r = vectorRule({ matchType: 'pattern', sourcePath: '/catalog/product/view/id/*', target: { kind: 'path', path: '/p/$1' } });
    add('R-4 * captures exactly one segment', [r], req('/catalog/product/view/id/123'), redirect(r.id, '/p/123'));
    add('R-4 * does not match two segments', [r], req('/catalog/product/view/id/1/2'), null);
  }
  {
    const r = vectorRule({ matchType: 'pattern', sourcePath: '/shop/*.html', target: { kind: 'path', path: '/c/$1' } });
    add('R-4 *.html captures inside a segment', [r], req('/shop/drills.html'), redirect(r.id, '/c/drills'));
    add('R-4 *.html needs the suffix', [r], req('/shop/drills.php'), null);
  }
  {
    const r = vectorRule({ matchType: 'pattern', sourcePath: '/legacy/**', target: { kind: 'path', path: '/new/$1' } });
    add('R-4 trailing ** captures the rest', [r], req('/legacy/a/B/c'), redirect(r.id, '/new/a/B/c'));
    add('R-4 trailing ** needs at least one segment', [r], req('/legacy'), null);
  }

  // --- R-5: normalisation --------------------------------------------------------------------------
  {
    const r = vectorRule({ sourcePath: '/old-page', target: { kind: 'path', path: '/kontakt' } });
    add('R-5 case is ignored by default', [r], req('/OLD-Page'), redirect(r.id, '/kontakt'));
    add('R-5 a trailing slash is ignored', [r], req('/old-page/'), redirect(r.id, '/kontakt'));
    add('R-5 repeated slashes collapse', [r], req('//old-page//'), redirect(r.id, '/kontakt'));
    add('R-5 a backslash is a separator', [r], req('\\old-page'), redirect(r.id, '/kontakt'));
    add('R-5 percent-encoding of an unreserved character is undone', [r], req('/old%2Dpage'), redirect(r.id, '/kontakt'));
    add('R-5 query ignored, tracking parameters kept', [r], req('/old-page', '?utm_source=x&SID=1&gclid=g'), redirect(r.id, '/kontakt?utm_source=x&gclid=g'));
    add('R-5 a dot segment never matches', [r], req('/x/../old-page'), null);
    add('R-5 a broken escape never matches', [r], req('/old-page%zz'), null);
  }
  {
    const r = vectorRule({ sourcePath: '/%C5%BC%C3%B3%C5%82w', target: { kind: 'path', path: '/turtle' } });
    add('R-5 /żółw is its encoded form', [r], req('/żółw'), redirect(r.id, '/turtle'));
    add('R-5 encoded request matches', [r], req('/%C5%BC%C3%B3%C5%82w'), redirect(r.id, '/turtle'));
    add('R-5 lower-case hex escapes match', [r], req('/%c5%bc%c3%b3%c5%82w'), redirect(r.id, '/turtle'));
    add('R-5 Unicode case folding', [r], req('/ŻÓŁW'), redirect(r.id, '/turtle'));
  }
  {
    const r = vectorRule({ sourcePath: '/Old', target: { kind: 'path', path: '/new' } });
    add('R-5 a case-sensitive channel matches the spelling only', [r], req('/old'), null, { caseSensitive: true });
    add('R-5 a case-sensitive channel matches its spelling', [r], req('/Old'), redirect(r.id, '/new'), { caseSensitive: true });
  }
  {
    const r = vectorRule({ sourcePath: '/promo', queryHandling: 'pass', target: { kind: 'path', path: '/sale?a=1' } });
    add('R-5 pass carries every parameter, the target\'s own win', [r], req('/promo', '?a=2&b=3'), redirect(r.id, '/sale?a=1&b=3'));
  }
  {
    const r = vectorRule({ sourcePath: '/list', queryHandling: 'match', sourceQuery: [['id', '5']], target: { kind: 'path', path: '/p/five' } });
    add('R-5 match: a subset of the request\'s parameters', [r], req('/list', '?x=1&id=5&utm_medium=m'), redirect(r.id, '/p/five?utm_medium=m'));
    add('R-5 match: a different value does not match', [r], req('/list', '?id=6'), null);
    add('R-5 match: no query does not match', [r], req('/list'), null);
  }

  // --- Captures keep the visitor's spelling (review nit) ----------------------------------------
  {
    const r = vectorRule({ matchType: 'pattern', sourcePath: '/shop/*/*.html', target: { kind: 'path', path: '/p/$2?from=$1' } });
    add('captures in the visitor\'s spelling', [r], req('/Shop/Tools/Bosch-X.html'), redirect(r.id, '/p/Bosch-X?from=Tools'));
  }
  {
    const r = vectorRule({ matchType: 'pattern', sourcePath: '/x/p-*', target: { kind: 'path', path: '/y/$1' } });
    // U+0130 folds to two code points; the capture is still cut at code-point boundaries and keeps the visitor's spelling.
    add('a capture whose case folding changes its length keeps the visitor\'s spelling', [r], req('/x/p-%C4%B0a'), redirect(r.id, '/y/%C4%B0a'));
    // A `*` captures at least one character (review nit): `p-` alone is not `p-*`.
    add('an empty `*` capture does not match', [r], req('/x/p-'), null);
  }
  {
    const r = vectorRule({ matchType: 'pattern', sourcePath: '/a/k*', target: { kind: 'path', path: '/b/$1' } });
    // KELVIN SIGN folds 9 encoded characters to 1 and each U+0130 folds 6 to 7: the segment keeps its
    // encoded length, but a slice by encoded offset would cut a percent-escape (review nit).
    const segment = `%E2%84%AA${'%C4%B0'.repeat(8)}z`;
    add('a capture is never cut inside a percent-escape', [r], req(`/a/${segment}`), redirect(r.id, `/b/${'%C4%B0'.repeat(8)}z`));
  }

  // --- R-6: targets --------------------------------------------------------------------------------
  {
    const evil = vectorRule({ sourcePath: '/a', target: { kind: 'path', path: '//evil.example/x' } });
    add('R-6 a protocol-relative location is never sent', [evil], req('/a'), null);
    const back = vectorRule({ sourcePath: '/b', target: { kind: 'path', path: '/\\evil.example' } });
    add('R-6 a /\\ location is never sent', [back], req('/b'), null);
    const relative = vectorRule({ matchType: 'pattern', sourcePath: '/go/*', target: { kind: 'path', path: '$1' } });
    add('R-6 a substitution that does not start with / is never sent', [relative], req('/go/evil.example'), null);
    // A `.` or `..` segment, plain or percent-encoded: resolved against the request's URL, each of
    // these becomes `//other.example…`, another site.
    for (const [source, path] of [
      ['/dot-1', '/..//other.example/x'],
      ['/dot-2', '/.//other.example'],
      ['/dot-3', '/%2e%2e//other.example'],
      ['/dot-4', '/a/..//other.example'],
    ] as const) {
      const dotted = vectorRule({ sourcePath: source, target: { kind: 'path', path } });
      add(`R-6 a dot segment is never sent: ${path}`, [dotted], req(source), null);
    }
    const capturedDots = vectorRule({ matchType: 'pattern', sourcePath: '/go/p*', target: { kind: 'path', path: '/x/$1//other.example' } });
    add('R-6 a capture that makes a dot segment is never sent', [capturedDots], req('/go/p..'), null);
    const offList = vectorRule({ sourcePath: '/c', target: { kind: 'url', url: 'https://evil.example/x' } });
    add('R-6 an off-list host is never sent', [offList], req('/c'), null);
    const onList = vectorRule({ sourcePath: '/d', target: { kind: 'url', url: 'https://b.example/x' } });
    add('R-6 an allowed host is sent', [onList], req('/d'), redirect(onList.id, 'https://b.example/x'));
    const http = vectorRule({ sourcePath: '/e', target: { kind: 'url', url: 'http://b.example/x' } });
    add('R-6 http is never sent', [http], req('/e'), null);
  }

  // --- §3.1: one vector per tie-break step ----------------------------------------------------------
  {
    const pub = vectorRule({ sourcePath: '/both', target: { kind: 'path', path: '/public' } });
    const lazyBoth = vectorRule({ sourcePath: '/both', target: { kind: 'entity', entityType: 'product', entityId: '00000000-0000-4000-8000-0000000000e1' } });
    const lazyOnly = vectorRule({ sourcePath: '/hidden', target: { kind: 'entity', entityType: 'product', entityId: '00000000-0000-4000-8000-0000000000e2' } });
    const map = vectorMap([pub]);
    const lazy = vectorMap([lazyBoth, lazyOnly]);
    vectors.push({ name: '§3.1 step 0 tier: the public map before the lazy set', map, lazy, request: req('/both'), expected: redirect(pub.id, '/public') });
    vectors.push({
      name: '§3.1 step 0 tier: the lazy set answers an entity when the public map missed',
      map,
      lazy,
      request: req('/hidden'),
      expected: { kind: 'entity', ruleId: lazyOnly.id, status: 301, entityType: 'product', entityId: '00000000-0000-4000-8000-0000000000e2', languageCode: null, remainder: '', search: '' },
    });
  }
  {
    const channel = vectorRule({ sourcePath: '/s', createdAt: '2026-12-02T00:00:00.000Z', target: { kind: 'path', path: '/channel' } });
    const all = vectorRule({ scope: 'all', sourcePath: '/s', createdAt: '2026-01-01T00:00:00.000Z', target: { kind: 'path', path: '/all' } });
    add('§3.1 step 1 scope: the channel\'s rule before an all-channels rule', [channel, all], req('/s'), redirect(channel.id, '/channel'));
  }
  {
    const withQuery = vectorRule({ sourcePath: '/m', queryHandling: 'match', sourceQuery: [['a', '1']], target: { kind: 'path', path: '/q' } });
    const plain = vectorRule({ sourcePath: '/m', target: { kind: 'path', path: '/plain' } });
    const pattern = vectorRule({ matchType: 'pattern', sourcePath: '/m/*', target: { kind: 'path', path: '/pattern' } });
    const prefix = vectorRule({ matchType: 'prefix', sourcePath: '/m', target: { kind: 'path', path: '/prefix' } });
    add('§3.1 step 2 match type: exact with a query condition first', [withQuery, plain, pattern, prefix], req('/m', '?a=1'), redirect(withQuery.id, '/q'));
    add('§3.1 step 2 match type: then exact', [withQuery, plain, pattern, prefix], req('/m'), redirect(plain.id, '/plain'));
    add('§3.1 step 2 match type: pattern before prefix', [withQuery, plain, pattern, prefix], req('/m/x'), redirect(pattern.id, '/pattern'));
    add('§3.1 step 2 match type: prefix last', [withQuery, plain, pattern, prefix], req('/m/x/y'), redirect(prefix.id, '/prefix'));
  }
  {
    const two = vectorRule({ sourcePath: '/qs', queryHandling: 'match', sourceQuery: [['a', '1'], ['b', '2']], createdAt: '2026-12-09T00:00:00.000Z', target: { kind: 'path', path: '/two' } });
    const one = vectorRule({ sourcePath: '/qs', queryHandling: 'match', sourceQuery: [['a', '1']], target: { kind: 'path', path: '/one' } });
    add('§3.1 step 3 specificity: more required parameters first', [two, one], req('/qs', '?b=2&a=1'), redirect(two.id, '/two'));
  }
  {
    const literal = vectorRule({ matchType: 'pattern', sourcePath: '/a/b/*', createdAt: '2026-12-09T00:00:00.000Z', target: { kind: 'path', path: '/literal' } });
    const wild = vectorRule({ matchType: 'pattern', sourcePath: '/a/*/*', target: { kind: 'path', path: '/wild' } });
    add('§3.1 step 3 specificity: more literal segments first', [literal, wild], req('/a/b/c'), redirect(literal.id, '/literal'));
  }
  {
    const fewer = vectorRule({ matchType: 'pattern', sourcePath: '/a/b/**', createdAt: '2026-12-09T00:00:00.000Z', target: { kind: 'path', path: '/fewer' } });
    const more = vectorRule({ matchType: 'pattern', sourcePath: '/a/b/*/**', target: { kind: 'path', path: '/more' } });
    add('§3.1 step 3 specificity: fewer wildcards first', [fewer, more], req('/a/b/c/d'), redirect(fewer.id, '/fewer'));
  }
  {
    const star = vectorRule({ matchType: 'pattern', sourcePath: '/a/b/*', createdAt: '2026-12-09T00:00:00.000Z', target: { kind: 'path', path: '/star' } });
    const double = vectorRule({ matchType: 'pattern', sourcePath: '/a/b/**', target: { kind: 'path', path: '/double' } });
    add('§3.1 step 3 specificity: * before a trailing **', [star, double], req('/a/b/c'), redirect(star.id, '/star'));
  }
  {
    const longer = vectorRule({ matchType: 'pattern', sourcePath: '/a/p-*', createdAt: '2026-12-09T00:00:00.000Z', target: { kind: 'path', path: '/longer' } });
    const shorter = vectorRule({ matchType: 'pattern', sourcePath: '/a/*', target: { kind: 'path', path: '/shorter' } });
    add('§3.1 step 3 specificity: the longer normalised pattern first', [longer, shorter], req('/a/p-x'), redirect(longer.id, '/longer'));
  }
  {
    const deep = vectorRule({ matchType: 'prefix', sourcePath: '/a/b', createdAt: '2026-12-09T00:00:00.000Z', target: { kind: 'path', path: '/deep' } });
    const shallow = vectorRule({ matchType: 'prefix', sourcePath: '/a', target: { kind: 'path', path: '/shallow' } });
    add('§3.1 step 3 specificity: the longest prefix first', [deep, shallow], req('/a/b/c'), redirect(deep.id, '/deep'));
  }
  {
    const raw = vectorRule({ sourcePath: '/c/x', createdAt: '2026-12-09T00:00:00.000Z', target: { kind: 'path', path: '/raw' } });
    const language = vectorRule({ sourcePath: '/c/x', languageCode: 'en', target: { kind: 'path', path: '/language' } });
    add('§3.1 step 4 addressing: a raw-path rule before a language rule', [raw, language], req('/c/x', '', { code: 'en', logicalPath: '/c/x', prefix: '' }), redirect(raw.id, '/raw'));
  }
  {
    const older = vectorRule({ matchType: 'pattern', sourcePath: '/a/*x', createdAt: '2026-01-01T00:00:00.000Z', target: { kind: 'path', path: '/older' } });
    const newer = vectorRule({ matchType: 'pattern', sourcePath: '/a/x*', createdAt: '2026-06-01T00:00:00.000Z', target: { kind: 'path', path: '/newer' } });
    add('§3.1 step 5 age: the older rule first', [older, newer], req('/a/xx'), redirect(older.id, '/older'));
  }
  {
    const low = vectorRule({ id: '00000000-0000-4000-8000-00000000aaa1', matchType: 'pattern', sourcePath: '/a/y*', target: { kind: 'path', path: '/low' } });
    const high = vectorRule({ id: '00000000-0000-4000-8000-00000000aaa2', matchType: 'pattern', sourcePath: '/a/*y', target: { kind: 'path', path: '/high' } });
    add('§3.1 step 6 identity: the lower id first', [low, high], req('/a/yy'), redirect(low.id, '/low'));
  }

  {
    // Research R-22 §4: a rule restored by the undo of a bulk delete keeps its `created_at`, so it
    // wins over a rule of equal specificity created while it was deleted — though its id sorts after.
    const restored = vectorRule({ id: '00000000-0000-4000-8000-00000000aab9', matchType: 'pattern', sourcePath: '/r/*z', createdAt: '2026-02-01T00:00:00.000Z', target: { kind: 'path', path: '/restored' } });
    const createdMeanwhile = vectorRule({ id: '00000000-0000-4000-8000-00000000aab1', matchType: 'pattern', sourcePath: '/r/z*', createdAt: '2026-12-18T00:00:00.000Z', target: { kind: 'path', path: '/meanwhile' } });
    add('R-22 §4 a restored rule keeps its age: the older of two equal patterns first', [restored, createdMeanwhile], req('/r/zz'), redirect(restored.id, '/restored'));
  }

  // --- Language rules, 410, protected paths, the lazy set ----------------------------------------
  {
    const r = vectorRule({ sourcePath: '/c/power-tools', languageCode: 'en', target: { kind: 'path', path: '/c/tools' } });
    add('a language rule matches the logical path and keeps the prefix', [r], req('/en/c/power-tools', '', { code: 'en', logicalPath: '/c/power-tools', prefix: '/en' }), redirect(r.id, '/en/c/tools'));
    add('a language rule does not match another language', [r], req('/c/power-tools', '', { code: 'pl', logicalPath: '/c/power-tools', prefix: '' }), null);
    add('a language rule does not match the raw path alone', [r], req('/c/power-tools'), null);
  }
  {
    const r = vectorRule({ sourcePath: '/discontinued', status: 410, target: { kind: 'none' } });
    add('410 answers gone', [r], req('/discontinued'), { kind: 'gone', ruleId: r.id });
  }
  {
    const api = vectorRule({ sourcePath: '/api/v1/x', target: { kind: 'path', path: '/new' } });
    const gone = vectorRule({ sourcePath: '/gone', target: { kind: 'path', path: '/new' } });
    add('a protected path is never matched (/api)', [api], req('/api/v1/x'), null);
    add('a protected path is never matched (/gone)', [gone], req('/gone'), null);
  }
  {
    const r = vectorRule({
      matchType: 'prefix',
      sourcePath: '/old',
      keepRemainder: true,
      languageCode: 'en',
      status: 308,
      target: { kind: 'entity', entityType: 'cms_page', entityId: '00000000-0000-4000-8000-0000000000e3' },
    });
    vectors.push({
      name: 'a lazy-set rule with an entity target answers the entity, the remainder and the composed query',
      map: vectorMap([]),
      lazy: vectorMap([r]),
      request: req('/en/old/Rest', '?utm_source=x&a=1', { code: 'en', logicalPath: '/old/Rest', prefix: '/en' }),
      expected: { kind: 'entity', ruleId: r.id, status: 308, entityType: 'cms_page', entityId: '00000000-0000-4000-8000-0000000000e3', languageCode: 'en', remainder: 'Rest', search: '?utm_source=x' },
    });
  }
  return vectors;
}

/** Next's trailing-slash redirect as `next@15.5.29` answered it on the pre-change storefront (review B4). */
export const TRAILING_SLASH_VECTORS: readonly { readonly pathname: string; readonly search: string; readonly expected: TrailingSlashRedirect | null }[] = [
  { pathname: '/x/', search: '', expected: { status: 308, location: '/x', refresh: '0;url=/x' } },
  { pathname: '/x/', search: '?a=1&b=2', expected: { status: 308, location: '/x?a=1&b=2', refresh: '0;url=/x?a=1&b=2' } },
  { pathname: '/', search: '', expected: null },
  { pathname: '/', search: '?a=1', expected: null },
  { pathname: '/x', search: '', expected: null },
  { pathname: '/.well-known/x/', search: '', expected: { status: 308, location: '/.well-known/x', refresh: '0;url=/.well-known/x' } },
  { pathname: '/en/x/', search: '', expected: { status: 308, location: '/en/x', refresh: '0;url=/en/x' } },
  { pathname: '/cms/x/y/', search: '', expected: { status: 308, location: '/cms/x/y', refresh: '0;url=/cms/x/y' } },
  // Never a protocol-relative location (review): the helper does not rely on Next collapsing slashes first.
  { pathname: '//evil.example/', search: '', expected: null },
  { pathname: '/\\evil.example/', search: '', expected: null },
];

/**
 * Sources with repeated slashes and backslashes normalise to the one-slash form (ruling R1: the
 * matcher collapses them; that Next answers such a request with a hop of its own first is a
 * storefront fact, asserted by the storefront's own test).
 */
export const SOURCE_NORMALISATION_VECTORS: readonly { readonly source: string; readonly expected: string }[] = [
  { source: '//a//b/', expected: '/a/b' },
  { source: '/a\\b', expected: '/a/b' },
  { source: '/A/B', expected: '/a/b' },
  { source: '/żółw', expected: '/%C5%BC%C3%B3%C5%82w' },
  { source: '/a%28b%29', expected: '/a%28b%29' },
  { source: '/a(b)', expected: '/a%28b%29' },
  { source: '/a+b', expected: '/a%2Bb' },
];

/** The not-found log's exclusions (research R-10, review 4). */
export const NOT_FOUND_ADMISSIBLE_OPTIONS = {
  reservedSegments: ['returns', 'compare', 'invitations', 'cart', 'account', 'checkout', 'p', 'c', 'blog'],
  languagePrefixes: ['en'],
  entityAddressedSegments: ['p', 'c', 'blog'],
} as const;

export const NOT_FOUND_ADMISSIBLE_VECTORS: readonly { readonly path: string; readonly expected: boolean }[] = [
  { path: '/returns/track/a1b2c3', expected: false },
  { path: '/en/returns/track/a1b2c3', expected: false },
  { path: '/en/compare/share/xyz', expected: false },
  { path: '/en/invitations/xyz', expected: false },
  { path: '/invitations/xyz', expected: false },
  { path: '/mail/someone@example.com', expected: false },
  { path: '/mail/someone%40example.com', expected: false },
  { path: '/x/550e8400-e29b-41d4-a716-446655440000', expected: false },
  { path: '/x/0123456789abcdef0123456789abcdef01234567', expected: false },
  { path: '/x/AbC123dEf456GhI789jKl0', expected: false },
  { path: '/x/abc123def456ghi789jkl0mno', expected: false },
  { path: '/api/v1/anything', expected: false },
  { path: '/cordless-drill-18v-bosch-professional-gsr', expected: true },
  { path: '/en/cordless-drill-18v-bosch-professional-gsr', expected: true },
  { path: '/p/old-product-key', expected: true },
  { path: '/c/power-tools', expected: true },
  { path: '/blog/an-old-post', expected: true },
  { path: '/some-old-page', expected: true },
];
