import { describe, expect, it } from 'vitest';
import {
  isTestableAddress,
  URL_REDIRECT_LIVE_OUTCOMES,
  URL_REDIRECT_SIMULATE_OUTCOMES,
  URL_REDIRECT_TEST_ADDRESSES_MAX,
  URL_REDIRECT_TEST_MAX_HOPS,
  URL_REDIRECT_TEST_REQUESTS_MAX,
  URL_REDIRECT_TEST_RESULTS_CSV_COLUMNS,
  URL_REDIRECT_TEST_RUN_RETENTION_DAYS,
  urlRedirectLiveBodySchema,
  urlRedirectSimulateBodySchema,
  urlRedirectSimulateResponseSchema,
  urlRedirectTestResultSchema,
  urlRedirectTestRowsFromText,
  urlRedirectTestRunDetailResponseSchema,
  urlRedirectTestRunListResponseSchema,
  urlRedirectTestRunSchema,
} from './url-redirect-tester.js';
import { URL_REDIRECT_ERROR_CODES } from './url-redirects.js';

/** `specs/213-url-redirects/` T101 – T104 — the tester's shapes (`contracts/admin-api.md` §4, data-model.md §5). */

const CHANNEL = '00000000-0000-4000-8000-0000000000c1';
const RUN = '00000000-0000-4000-8000-0000000000e1';
const ADMIN = '00000000-0000-4000-8000-0000000000b1';

describe('the tester limits (ruling OQ-5)', () => {
  it('holds the numbers of research R-9', () => {
    expect(URL_REDIRECT_TEST_ADDRESSES_MAX).toBe(10_000);
    expect(URL_REDIRECT_TEST_REQUESTS_MAX).toBe(50_000);
    expect(URL_REDIRECT_TEST_MAX_HOPS).toBe(10);
    expect(URL_REDIRECT_TEST_RUN_RETENTION_DAYS).toBe(14);
  });
});

describe('the tester bodies', () => {
  it('takes rows or a CSV text, never both and never neither', () => {
    expect(urlRedirectSimulateBodySchema.safeParse({ channelId: CHANNEL, rows: [{ url: '/a' }, { url: '/b', expected: '/c' }] }).success).toBe(true);
    expect(urlRedirectSimulateBodySchema.safeParse({ channelId: CHANNEL, csv: 'url,expected\n/a,/b\n' }).success).toBe(true);
    expect(urlRedirectSimulateBodySchema.safeParse({ channelId: CHANNEL, rows: [{ url: '/a' }], csv: '/a' }).success).toBe(false);
    expect(urlRedirectSimulateBodySchema.safeParse({ channelId: CHANNEL }).success).toBe(false);
    expect(urlRedirectSimulateBodySchema.safeParse({ channelId: CHANNEL, rows: [] }).success).toBe(false);
    expect(urlRedirectSimulateBodySchema.safeParse({ channelId: 'x', rows: [{ url: '/a' }] }).success).toBe(false);
  });

  it('does not cap the list in the schema: more than 10 000 addresses is the limit refusal, not a shape error', () => {
    const rows = Array.from({ length: URL_REDIRECT_TEST_ADDRESSES_MAX + 1 }, (_, i) => ({ url: `/a${i}` }));
    expect(urlRedirectSimulateBodySchema.safeParse({ channelId: CHANNEL, rows }).success).toBe(true);
  });

  it('takes a base address for a live run, and no credentials field', () => {
    expect(urlRedirectLiveBodySchema.safeParse({ channelId: CHANNEL, baseUrl: 'https://staging.example.com', rows: [{ url: '/a' }] }).success).toBe(true);
    expect(urlRedirectLiveBodySchema.safeParse({ channelId: CHANNEL, rows: [{ url: '/a' }] }).success).toBe(false);
    expect(
      urlRedirectLiveBodySchema.safeParse({ channelId: CHANNEL, baseUrl: 'https://s.example', rows: [{ url: '/a' }], basicAuth: 'u:p' }).success,
    ).toBe(false);
  });
});

describe('urlRedirectTestRowsFromText', () => {
  it('reads one address per line, an optional expected target, and an optional header', () => {
    expect(urlRedirectTestRowsFromText('/a\n\n/b,/c\r\n')).toEqual([{ url: '/a' }, { url: '/b', expected: '/c' }]);
    expect(urlRedirectTestRowsFromText('url,expected\n"/a,1",/x\n')).toEqual([{ url: '/a,1', expected: '/x' }]);
    expect(urlRedirectTestRowsFromText('URL\n/a\n')).toEqual([{ url: '/a' }]);
  });

  it('trims cells, drops an empty expected cell and undoes the spreadsheet apostrophe', () => {
    expect(urlRedirectTestRowsFromText('  /a  ,  \n\'=x,/y')).toEqual([{ url: '/a' }, { url: '=x', expected: '/y' }]);
  });

  it('reads a file saved with semicolons', () => {
    expect(urlRedirectTestRowsFromText('url;expected\n/a;/b\n')).toEqual([{ url: '/a', expected: '/b' }]);
  });
});

describe('the tester answers', () => {
  const simulated = {
    rowNumber: 1,
    inputUrl: '/old',
    expectedUrl: '/new',
    tier: 'public',
    firstStatus: 301,
    hops: 1,
    finalUrl: '/new',
    finalStatus: null,
    outcome: 'pass',
    chain: [{ url: '/old', status: 301, ruleId: RUN }],
    formerKey: null,
  };

  it('names the outcomes of each mode', () => {
    expect(URL_REDIRECT_SIMULATE_OUTCOMES).toEqual(['pass', 'fail', 'redirected', 'gone', 'no_rule', 'not_an_address', 'loop', 'too_many_hops', 'restricted']);
    expect(URL_REDIRECT_LIVE_OUTCOMES).toEqual(['pass', 'fail', 'redirected', 'gone', 'not_redirected', 'not_an_address', 'loop', 'too_many_hops', 'left_allowed_hosts', 'restricted_not_checked', 'error']);
  });

  it('tells an address from a line that is none (issue #3131)', () => {
    for (const url of ['/old', '/', '/stary adres', '/caf\u00e9?x=1#y', 'https://shop.example.com', 'HTTP://shop.example.com:8080/a?b', 'https://shop.example.com?x']) {
      expect(isTestableAddress(url), url).toBe(true);
    }
    for (const url of ['zle adres', 'old-page.html', 'shop.example.com/a', '?x=1', 'mailto:a@example.com', 'https://', 'https:///a', '/a/../b', '/%E0%A4%A', '/a\u0000b']) {
      expect(isTestableAddress(url), url).toBe(false);
    }
  });

  it('answers a simulate inline, with counts', () => {
    const answer = { data: { channelId: CHANNEL, rows: [simulated, { ...simulated, rowNumber: 2, tier: 'lazy', outcome: 'restricted', formerKey: null }], counts: { total: 2, passed: 1, failed: 0, redirected: 0, gone: 0, noRule: 0, notAddresses: 0, restricted: 1, loops: 0 } } };
    expect(urlRedirectSimulateResponseSchema.parse(answer)).toEqual(answer);
    expect(urlRedirectSimulateResponseSchema.safeParse({ data: { ...answer.data, rows: [{ ...simulated, outcome: 'left_allowed_hosts' }] } }).success).toBe(false);
  });

  it('answers a former key the owner keeps by its type', () => {
    const row = { ...simulated, tier: 'none', firstStatus: null, hops: 0, finalUrl: '/p/old', outcome: 'no_rule', chain: [], formerKey: { entityType: 'product', redirects: false } };
    expect(urlRedirectSimulateResponseSchema.safeParse({ data: { channelId: CHANNEL, rows: [row], counts: { total: 1, passed: 0, failed: 0, redirected: 0, gone: 0, noRule: 1, notAddresses: 0, restricted: 0, loops: 0 } } }).success).toBe(true);
  });

  const run = {
    id: RUN,
    salesChannelId: CHANNEL,
    baseUrl: 'https://staging.example.com',
    baseKind: 'own_origin',
    status: 'running',
    total: 3,
    passed: 1,
    failed: 0,
    errored: 0,
    createdByAdminUserId: ADMIN,
    createdByName: 'Ada Lovelace',
    createdAt: '2026-12-19T10:00:00.000Z',
    finishedAt: null,
    expiresAt: '2027-01-02T10:00:00.000Z',
  };
  const result = {
    rowNumber: 1,
    inputUrl: '/old',
    expectedUrl: null,
    firstStatus: 308,
    hops: 1,
    finalUrl: 'https://staging.example.com/new',
    finalStatus: 200,
    outcome: 'pass',
    errorCode: null,
    chain: [{ url: 'https://staging.example.com/old', status: 308 }],
  };

  it('describes a live run and its rows, with no credentials anywhere', () => {
    expect(urlRedirectTestRunSchema.parse(run)).toEqual(run);
    expect(urlRedirectTestRunSchema.safeParse({ ...run, baseKind: 'anywhere' }).success).toBe(false);
    expect(urlRedirectTestRunSchema.safeParse({ ...run, basicAuth: 'u:p' }).success).toBe(false);
    expect(urlRedirectTestResultSchema.parse(result)).toEqual(result);
    expect(urlRedirectTestResultSchema.safeParse({ ...result, outcome: 'restricted' }).success).toBe(false);
    expect(urlRedirectTestRunListResponseSchema.parse({ data: [run] })).toEqual({ data: [run] });
    const detail = { data: { run, results: [result], nextOffset: null } };
    expect(urlRedirectTestRunDetailResponseSchema.parse(detail)).toEqual(detail);
  });

  it('a run answers createdByName as a string or null', () => {
    // 213 T160: the author's name beside the id, null when it cannot be read; the key is always there.
    expect(urlRedirectTestRunSchema.parse(run).createdByName).toBe('Ada Lovelace');
    expect(urlRedirectTestRunSchema.parse({ ...run, createdByName: null }).createdByName).toBeNull();
    const { createdByName: _omitted, ...withoutName } = run;
    expect(urlRedirectTestRunSchema.safeParse(withoutName).success).toBe(false);
    expect(urlRedirectTestRunSchema.safeParse({ ...run, createdByName: 7 }).success).toBe(false);
  });

  it('lists the results file columns', () => {
    expect(URL_REDIRECT_TEST_RESULTS_CSV_COLUMNS).toEqual([
      'row',
      'url',
      'expected',
      'first_status',
      'hops',
      'final_url',
      'final_status',
      'outcome',
      'error',
      'chain',
    ]);
  });
});

describe('the tester error codes (admin-api.md §5)', () => {
  it('are declared beside the rule codes', () => {
    expect(URL_REDIRECT_ERROR_CODES).toContain('URL_REDIRECT_TEST_HOST_NOT_ALLOWED');
    expect(URL_REDIRECT_ERROR_CODES).toContain('URL_REDIRECT_TEST_LIMIT_REACHED');
  });
});
