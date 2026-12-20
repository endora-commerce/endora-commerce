import { describe, expect, it } from 'vitest';
import {
  checkOutboundDestination,
  OUTBOUND_LIMITS,
  OutboundTransferError,
  outboundFetch,
  parseOutboundAllowList,
  type OutboundFetchOptions,
  type OutboundRequestInit,
  type OutboundResolvedAddress,
} from '@endora-commerce/platform/http';
import {
  destinationOf,
  ownOriginOf,
  parseAllowedHosts,
  readBodyCapped,
  resolveTesterBase,
  TESTER_MAX_BODY_BYTES,
  TESTER_REQUEST_TIMEOUT_MS,
  TESTER_USER_AGENT,
  TesterHttp,
  type FollowInput,
  type TesterOrigins,
} from './tester-http.js';

/**
 * `specs/213-url-redirects/` T102 (ruling OQ-5 as amended 2026-12-17; research R-9; reviews 15,
 * 17) — where a live run may send a request, and what it sends. Every case runs through a stub
 * resolver and stub HTTP answers; no socket is opened. A case that the guard refuses before
 * connecting uses the platform's real `outboundFetch` with a stub resolver, which refuses inside
 * the connection's own lookup, so it never reaches a socket either.
 *
 * Who can move the own origin (review 15) is a property of the settings route, so it is proved
 * where the route runs: `backend/test/contract/url_redirects/tester-api.test.ts`.
 */

const OWN = 'https://staging.example.com';
const ALLOWED = 'old.example.com';

interface Recorded {
  readonly via: 'own' | 'outbound';
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly init: Record<string, unknown>;
  readonly options?: OutboundFetchOptions;
}

type Answer = { status: number; location?: string; body?: ConstructorParameters<typeof Response>[0]; headers?: Record<string, string> };

/** Stub servers by URL: the answer each address gives, and every request made. */
function stubs(answers: Record<string, Answer>) {
  const requests: Recorded[] = [];
  const answer = (url: string): Response => {
    const a = answers[url] ?? { status: 200 };
    const headers = new Headers(a.headers ?? {});
    if (a.location !== undefined) headers.set('location', a.location);
    return new Response(a.body ?? null, { status: a.status, headers });
  };
  const fetchOwn = (async (input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    requests.push({ via: 'own', url, headers: { ...(init.headers as Record<string, string>) }, init: init as Record<string, unknown> });
    return answer(url);
  }) as typeof fetch;
  const outbound = (async (input: string | URL, init: OutboundRequestInit = {}, options: OutboundFetchOptions = {}) => {
    const url = String(input);
    requests.push({ via: 'outbound', url, headers: { ...(init.headers ?? {}) }, init: init as Record<string, unknown>, options });
    return answer(url);
  }) as typeof outboundFetch;
  return { requests, fetchOwn, outbound };
}

const origins: TesterOrigins = { ownOrigin: OWN, allowedHosts: [ALLOWED] };

function input(url: string, extra: Partial<FollowInput> = {}): FollowInput {
  return {
    url: new URL(url),
    origins,
    startOrigin: new URL(url).origin,
    basicAuth: null,
    maxHops: 10,
    takeRequest: async () => true,
    ...extra,
  };
}

/** A resolver answering from a list, one answer per call, the last one repeated. */
function resolver(...answers: string[][]) {
  let calls = 0;
  const resolve = async (_host: string): Promise<readonly OutboundResolvedAddress[]> => {
    const list = answers[Math.min(calls, answers.length - 1)] ?? [];
    calls += 1;
    return list.map((address) => ({ address, family: address.includes(':') ? (6 as const) : (4 as const) }));
  };
  return { resolve, calls: () => calls };
}

const notAllowed = { statusCode: 422, code: 'URL_REDIRECT_TEST_HOST_NOT_ALLOWED' };

describe('the own origin is allowed with no setup (ruling OQ-5 as amended)', () => {
  it('is the origin of the setting or STOREFRONT_BASE_URL rung, path and query dropped', () => {
    expect(ownOriginOf({ url: 'https://staging.example.com/en/shop?x=1', source: 'setting' })).toBe(OWN);
    expect(ownOriginOf({ url: 'http://localhost:3000', source: 'env' })).toBe('http://localhost:3000');
  });

  it('is never the fallback rung, and never an address with credentials', () => {
    expect(ownOriginOf({ url: 'http://localhost:3000', source: 'fallback' })).toBeNull();
    expect(ownOriginOf({ url: 'https://user:secret@staging.example.com', source: 'setting' })).toBeNull();
  });

  it('starts a run against it with an empty allow-list, and no address check', async () => {
    let checked = 0;
    const base = await resolveTesterBase('https://staging.example.com/any/path?q=1', { ownOrigin: OWN, allowedHosts: [] }, async () => {
      checked += 1;
      return { ok: false };
    });
    expect(base).toEqual({ origin: OWN, kind: 'own_origin' });
    expect(checked).toBe(0);
  });

  it('is requested at a loopback or container address, as the crawler-file preview does', async () => {
    const own = 'http://127.0.0.1:3000';
    const { requests, fetchOwn, outbound } = stubs({});
    const http = new TesterHttp({ fetchOwn, outbound });
    const result = await http.follow(input(`${own}/old`, { origins: { ownOrigin: own, allowedHosts: [] } }));
    expect(result).toMatchObject({ end: 'completed', finalStatus: 200, hops: 0 });
    expect(requests.map((r) => [r.via, r.url])).toEqual([['own', `${own}/old`]]);
  });
});

describe('allow-listed hosts', () => {
  it('refuses any other host until it is on the list', async () => {
    await expect(resolveTesterBase('https://old.example.com', { ownOrigin: OWN, allowedHosts: [] }, async () => ({ ok: true }))).rejects.toMatchObject(notAllowed);
    await expect(resolveTesterBase('https://old.example.com/x', { ownOrigin: OWN, allowedHosts: [ALLOWED] }, async () => ({ ok: true }))).resolves.toEqual({
      origin: 'https://old.example.com',
      kind: 'allow_listed',
    });
  });

  it('refuses an address that is not an http(s) origin', async () => {
    for (const base of ['ftp://old.example.com', 'https://u:p@old.example.com', 'old.example.com', 'javascript:alert(1)']) {
      await expect(resolveTesterBase(base, { ownOrigin: OWN, allowedHosts: [ALLOWED] }, async () => ({ ok: true }))).rejects.toMatchObject(notAllowed);
    }
  });

  it('reads the setting as exact host names, one per line', () => {
    expect(parseAllowedHosts(' Old.Example.com \n\n cdn.example.net\r\n')).toEqual(['old.example.com', 'cdn.example.net']);
    expect(parseAllowedHosts('')).toEqual([]);
  });

  it('refuses a listed host resolving to a private, loopback, link-local or CGNAT address, unless the deployment lists it', async () => {
    for (const address of ['10.0.0.5', '127.0.0.1', '169.254.169.254', '100.64.0.1', '::1']) {
      const { resolve } = resolver([address]);
      const check = (url: string) => checkOutboundDestination(url, { resolve, allowList: parseOutboundAllowList('') });
      await expect(resolveTesterBase('https://old.example.com', { ownOrigin: OWN, allowedHosts: [ALLOWED] }, check)).rejects.toMatchObject(notAllowed);
    }
    const { resolve } = resolver(['10.0.0.5']);
    const listed = (url: string) => checkOutboundDestination(url, { resolve, allowList: parseOutboundAllowList('10.0.0.0/8') });
    await expect(resolveTesterBase('https://old.example.com', { ownOrigin: OWN, allowedHosts: [ALLOWED] }, listed)).resolves.toMatchObject({ kind: 'allow_listed' });
  });

  it('refuses at request time a name whose answer flips to 127.0.0.1 after the run started (lookup-time check)', async () => {
    const flip = resolver(['93.184.216.34'], ['127.0.0.1']);
    const guard = { resolve: flip.resolve, allowList: parseOutboundAllowList('') };
    await expect(
      resolveTesterBase('https://old.example.com', { ownOrigin: OWN, allowedHosts: [ALLOWED] }, (url) => checkOutboundDestination(url, guard)),
    ).resolves.toMatchObject({ kind: 'allow_listed' });
    const own = stubs({});
    // The platform's own `outboundFetch`: its lookup refuses the private answer before any socket.
    const http = new TesterHttp({ fetchOwn: own.fetchOwn, outbound: outboundFetch, outboundOptions: guard });
    const result = await http.follow(input('https://old.example.com/old'));
    expect(result).toMatchObject({ end: 'error', errorCode: 'destination_refused', finalStatus: null });
    expect(flip.calls()).toBe(2);
    expect(own.requests).toEqual([]);
  });
});

describe('every hop is re-checked', () => {
  it('follows the own origin to an allow-listed host through the outbound guard', async () => {
    const { requests, fetchOwn, outbound } = stubs({
      [`${OWN}/old`]: { status: 301, location: 'https://old.example.com/landing' },
    });
    const result = await new TesterHttp({ fetchOwn, outbound }).follow(input(`${OWN}/old`));
    expect(result).toMatchObject({ end: 'completed', firstStatus: 301, hops: 1, finalUrl: 'https://old.example.com/landing', finalStatus: 200 });
    expect(requests.map((r) => [r.via, r.url])).toEqual([
      ['own', `${OWN}/old`],
      ['outbound', 'https://old.example.com/landing'],
    ]);
  });

  it('ends a hop to an unlisted host with left_allowed_hosts and requests nothing there', async () => {
    const { requests, fetchOwn, outbound } = stubs({ [`${OWN}/old`]: { status: 301, location: 'https://elsewhere.example/x' } });
    const result = await new TesterHttp({ fetchOwn, outbound }).follow(input(`${OWN}/old`));
    expect(result).toMatchObject({ end: 'left_allowed_hosts', hops: 1, finalUrl: 'https://elsewhere.example/x', finalStatus: null });
    expect(requests.filter((r) => r.url.includes('elsewhere.example'))).toHaveLength(0);
  });

  it('follows an allow-listed host back to the own origin', async () => {
    const { requests, fetchOwn, outbound } = stubs({ 'https://old.example.com/a': { status: 302, location: `${OWN}/b` } });
    const result = await new TesterHttp({ fetchOwn, outbound }).follow(input('https://old.example.com/a'));
    expect(result).toMatchObject({ end: 'completed', hops: 1, finalUrl: `${OWN}/b` });
    expect(requests.map((r) => r.via)).toEqual(['outbound', 'own']);
  });

  it('never requests the link-local metadata address, listed or not', async () => {
    const unlisted = stubs({ [`${OWN}/old`]: { status: 301, location: 'http://169.254.169.254/latest' } });
    const left = await new TesterHttp({ fetchOwn: unlisted.fetchOwn, outbound: unlisted.outbound }).follow(input(`${OWN}/old`));
    expect(left.end).toBe('left_allowed_hosts');
    expect(unlisted.requests.map((r) => r.url)).toEqual([`${OWN}/old`]);

    const listed = stubs({ [`${OWN}/old`]: { status: 301, location: 'http://169.254.169.254/latest' } });
    const http = new TesterHttp({ fetchOwn: listed.fetchOwn, outbound: outboundFetch, outboundOptions: { resolve: resolver(['93.184.216.34']).resolve, allowList: parseOutboundAllowList('') } });
    const refused = await http.follow(input(`${OWN}/old`, { origins: { ownOrigin: OWN, allowedHosts: ['169.254.169.254'] } }));
    expect(refused).toMatchObject({ end: 'error', errorCode: 'destination_refused', hops: 1 });
    expect(listed.requests.map((r) => r.url)).toEqual([`${OWN}/old`]);
  });

  it('resolves a protocol-relative Location against the current address, then checks it', async () => {
    const { requests, fetchOwn, outbound } = stubs({ [`${OWN}/old`]: { status: 301, location: '//elsewhere.example/x' } });
    const result = await new TesterHttp({ fetchOwn, outbound }).follow(input(`${OWN}/old`));
    expect(result).toMatchObject({ end: 'left_allowed_hosts', finalUrl: 'https://elsewhere.example/x' });
    expect(requests).toHaveLength(1);

    const back = stubs({ [`${OWN}/old`]: { status: 301, location: '//old.example.com/y' } });
    const followed = await new TesterHttp({ fetchOwn: back.fetchOwn, outbound: back.outbound }).follow(input(`${OWN}/old`));
    expect(followed).toMatchObject({ end: 'completed', finalUrl: 'https://old.example.com/y' });
  });

  it('reports a loop when a hop returns to an address already requested, and stops after 10 hops', async () => {
    const loop = stubs({ [`${OWN}/a`]: { status: 301, location: '/b' }, [`${OWN}/b`]: { status: 301, location: '/a' } });
    expect(await new TesterHttp({ fetchOwn: loop.fetchOwn, outbound: loop.outbound }).follow(input(`${OWN}/a`))).toMatchObject({ end: 'loop', hops: 2 });
    expect(loop.requests).toHaveLength(2);

    const answers: Record<string, Answer> = {};
    for (let i = 0; i < 12; i++) answers[`${OWN}/h${i}`] = { status: 301, location: `/h${i + 1}` };
    const long = stubs(answers);
    expect(await new TesterHttp({ fetchOwn: long.fetchOwn, outbound: long.outbound }).follow(input(`${OWN}/h0`))).toMatchObject({ end: 'too_many_hops', hops: 10 });
    expect(long.requests).toHaveLength(11);
  });
});

describe('what a request carries', () => {
  it('sends no cookie, no caller header and no Authorization, with redirects not followed', async () => {
    const { requests, fetchOwn, outbound } = stubs({ [`${OWN}/old`]: { status: 301, location: 'https://old.example.com/x' } });
    await new TesterHttp({ fetchOwn, outbound }).follow(input(`${OWN}/old`));
    const [own, other] = requests;
    expect(own!.headers).toEqual({ 'user-agent': TESTER_USER_AGENT });
    expect(own!.init).toMatchObject({ method: 'GET', redirect: 'manual', credentials: 'omit' });
    expect(other!.headers).toEqual({ 'user-agent': TESTER_USER_AGENT });
    expect(other!.init).toMatchObject({ method: 'GET', redirect: 'manual' });
  });

  it('sends the basic credentials to the starting origin only, never to a hop on another origin', async () => {
    const auth = `Basic ${Buffer.from('tester:s3cret').toString('base64')}`;
    const fromOwn = stubs({ [`${OWN}/old`]: { status: 301, location: 'https://old.example.com/x' } });
    await new TesterHttp({ fetchOwn: fromOwn.fetchOwn, outbound: fromOwn.outbound }).follow(input(`${OWN}/old`, { basicAuth: 'tester:s3cret' }));
    expect(fromOwn.requests[0]!.headers['authorization']).toBe(auth);
    expect(fromOwn.requests[1]!.headers['authorization']).toBeUndefined();

    const fromListed = stubs({ 'https://old.example.com/a': { status: 302, location: `${OWN}/b` } });
    await new TesterHttp({ fetchOwn: fromListed.fetchOwn, outbound: fromListed.outbound }).follow(input('https://old.example.com/a', { basicAuth: 'tester:s3cret' }));
    expect(fromListed.requests[0]!.headers['authorization']).toBe(auth);
    expect(fromListed.requests[1]!.headers['authorization']).toBeUndefined();
  });

  it('keeps the credentials out of what a row records', async () => {
    const { fetchOwn, outbound } = stubs({ [`${OWN}/old`]: { status: 301, location: '/new' } });
    const result = await new TesterHttp({ fetchOwn, outbound }).follow(input(`${OWN}/old`, { basicAuth: 'tester:s3cret' }));
    expect(JSON.stringify(result)).not.toContain('s3cret');
    expect(JSON.stringify(result)).not.toContain(Buffer.from('tester:s3cret').toString('base64'));
  });
});

describe('the request bounds (review 17)', () => {
  it('are 10 s per request and 64 KiB of body', () => {
    expect(TESTER_REQUEST_TIMEOUT_MS).toBe(10_000);
    expect(TESTER_MAX_BODY_BYTES).toBe(64 * 1024);
  });

  it('cuts a 10 MB body at the cap while reading, whatever Content-Length says', async () => {
    let pulled = 0;
    let cancelled = false;
    const chunk = new Uint8Array(1024);
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        if (pulled > 10 * 1024) controller.close();
        else controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    });
    const response = new Response(stream, { status: 200, headers: { 'content-length': '10' } });
    const read = await readBodyCapped(response, TESTER_MAX_BODY_BYTES);
    expect(read.truncated).toBe(true);
    expect(read.bytes).toBeGreaterThan(TESTER_MAX_BODY_BYTES);
    expect(read.bytes).toBeLessThanOrEqual(TESTER_MAX_BODY_BYTES + chunk.byteLength);
    expect(pulled).toBeLessThan(80);
    expect(cancelled).toBe(true);
  });

  it('reads a short body to its end', async () => {
    expect(await readBodyCapped(new Response('hello'), TESTER_MAX_BODY_BYTES)).toEqual({ bytes: 5, truncated: false });
    expect(await readBodyCapped(new Response(null, { status: 204 }), TESTER_MAX_BODY_BYTES)).toEqual({ bytes: 0, truncated: false });
  });

  it('keeps the status of an own-origin answer whose body is over the cap', async () => {
    const { fetchOwn, outbound } = stubs({ [`${OWN}/big`]: { status: 200, body: new Uint8Array(TESTER_MAX_BODY_BYTES * 3) } });
    expect(await new TesterHttp({ fetchOwn, outbound }).follow(input(`${OWN}/big`))).toMatchObject({ end: 'completed', finalStatus: 200 });
  });

  it('times out a request that does not answer, body included', async () => {
    const fetchOwn = ((_url: string | URL, init: RequestInit = {}) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason ?? new Error('aborted')));
      })) as typeof fetch;
    const result = await new TesterHttp({ fetchOwn, outbound: stubs({}).outbound, timeoutMs: 30 }).follow(input(`${OWN}/slow`));
    expect(result).toMatchObject({ end: 'error', errorCode: 'timeout' });
  });

  it('hands the outbound guard the same time bound and the platform answer size, 1 MiB (review of #2770)', async () => {
    const { requests, fetchOwn, outbound } = stubs({});
    await new TesterHttp({ fetchOwn, outbound }).follow(input('https://old.example.com/a'));
    expect(OUTBOUND_LIMITS.maxResponseBytes).toBe(1024 * 1024);
    expect(requests[0]!.options).toMatchObject({ timeoutMs: TESTER_REQUEST_TIMEOUT_MS, maxResponseBytes: OUTBOUND_LIMITS.maxResponseBytes });
  });

  it('completes an allowed-host 200 answer with a 200 KiB body, and ends one over 1 MiB response_too_large', async () => {
    const { fetchOwn, outbound } = stubs({
      'https://old.example.com/page': { status: 200, body: new Uint8Array(200 * 1024) },
      'https://old.example.com/huge': { status: 200, body: new Uint8Array(OUTBOUND_LIMITS.maxResponseBytes + 1) },
    });
    // As `outboundFetch` does: the whole answer is read, and one over `maxResponseBytes` is refused.
    const capped = (async (url: string | URL, init?: OutboundRequestInit, options: OutboundFetchOptions = {}) => {
      const response = await outbound(url, init, options);
      const body = new Uint8Array(await response.arrayBuffer());
      if (body.byteLength > (options.maxResponseBytes ?? OUTBOUND_LIMITS.maxResponseBytes)) throw new OutboundTransferError('response_too_large', 'too large');
      return new Response(body, { status: response.status, headers: response.headers });
    }) as typeof outboundFetch;
    const http = new TesterHttp({ fetchOwn, outbound: capped });
    expect(await http.follow(input('https://old.example.com/page'))).toMatchObject({ end: 'completed', finalStatus: 200 });
    expect(await http.follow(input('https://old.example.com/huge'))).toMatchObject({ end: 'error', errorCode: 'response_too_large' });
  });

  it('stops when the run has no request left, and asks per request', async () => {
    const asked: string[] = [];
    const { requests, fetchOwn, outbound } = stubs({ [`${OWN}/old`]: { status: 301, location: 'https://old.example.com/x' } });
    const result = await new TesterHttp({ fetchOwn, outbound }).follow(
      input(`${OWN}/old`, {
        takeRequest: async (host) => {
          asked.push(host);
          return asked.length < 2;
        },
      }),
    );
    expect(asked).toEqual(['staging.example.com', 'old.example.com']);
    expect(result).toMatchObject({ end: 'error', errorCode: 'request_limit', hops: 1 });
    expect(requests).toHaveLength(1);
  });
});

describe('destinationOf', () => {
  it('names the guard a URL goes through, or none', () => {
    expect(destinationOf(new URL(`${OWN}/x`), origins)).toBe('own_origin');
    expect(destinationOf(new URL('http://staging.example.com/x'), origins)).toBeNull();
    expect(destinationOf(new URL('https://OLD.example.com:8443/x'), origins)).toBe('allow_listed');
    expect(destinationOf(new URL('https://u:p@old.example.com/x'), origins)).toBeNull();
    expect(destinationOf(new URL('ftp://old.example.com/x'), origins)).toBeNull();
    expect(destinationOf(new URL('https://sub.old.example.com/x'), origins)).toBeNull();
  });
});
