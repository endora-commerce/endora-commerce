import { describe, expect, it } from 'vitest';
import { describeSearchError, searchErrorFields } from './search-error-detail.js';
import { SearchIndexBatchFailed, SearchIndexTaskFailed } from './search-indexer.js';

/**
 * The whole of an error, for a log line (spec 202, research R-22 item 7): every own property kept,
 * only real secrets redacted, absurd sizes capped with a marker that says so.
 */

const KEY = 'masterKey-0123456789abcdef';

/** The shape `meilisearch@0.57`'s `MeilisearchRequestTimeOutError` has: `cause` = the request. */
function requestTimeOut(body: string): Error {
  const error = new Error('request timed out after 5000ms');
  error.name = 'MeilisearchRequestTimeOutError';
  (error as Error & { cause: unknown }).cause = {
    timeout: 5_000,
    requestInit: {
      method: 'POST',
      body,
      headers: new Headers({ Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', 'X-Meilisearch-Client': 'Meilisearch JavaScript (v0.57.0)' }),
      signal: new AbortController().signal,
    },
  };
  return error;
}

const flat = (value: unknown): string => JSON.stringify(value);

describe('describeSearchError', () => {
  it('keeps every own property of an error, not an allowlist of them', async () => {
    const error = Object.assign(new Error('engine said no'), {
      name: 'SomeFutureClientError',
      retryAfterMs: 1_500,
      requestId: 'req-42',
      detail: { reason: 'shard 3 offline' },
    });
    expect(describeSearchError(error)).toMatchObject({
      name: 'SomeFutureClientError',
      message: 'engine said no',
      retryAfterMs: 1_500,
      requestId: 'req-42',
      detail: { reason: 'shard 3 offline' },
    });
  });

  it('a request time-out with a large body: the body as its length, the key redacted, the rest kept', () => {
    const body = JSON.stringify(Array.from({ length: 2_000 }, (_, i) => ({ id: `p${i}`, name: 'x'.repeat(40) })));
    const described = describeSearchError(requestTimeOut(body)) as Record<string, unknown>;
    const text = flat(described);

    expect(text).not.toContain(KEY);
    expect(text).not.toContain('"name":"xxxxxxxx');
    expect(described).toMatchObject({
      name: 'MeilisearchRequestTimeOutError',
      message: 'request timed out after 5000ms',
      cause: {
        timeout: 5_000,
        requestInit: {
          method: 'POST',
          body: `[body of ${body.length} chars]`,
          headers: {
            authorization: '[redacted]',
            'content-type': 'application/json',
            'x-meilisearch-client': 'Meilisearch JavaScript (v0.57.0)',
          },
        },
      },
    });
    expect(text.length).toBeLessThan(20_000);
  });

  it.each([
    'authorization',
    'Proxy-Authorization',
    'x-api-key',
    'API-KEY',
    'apiKey',
    'api_key',
    'cookie',
    'Set-Cookie',
    'token',
    'password',
    'Secret',
    'access_token',
  ])('redacts the value of a %s key wherever it sits', (key) => {
    const error = Object.assign(new Error('refused'), { request: { headers: { [key]: 'secret-value-1' } }, [key]: 'secret-value-2' });
    const text = flat(describeSearchError(error));
    expect(text).not.toContain('secret-value');
    expect(text).toContain('[redacted]');
  });

  it('keeps keys that only look like secrets: taskUid, tokenizer settings, a cookie-less header', () => {
    const error = Object.assign(new Error('x'), { taskUid: 9, tokenizer: 'charabia', headers: { 'content-type': 'application/json' } });
    expect(describeSearchError(error)).toMatchObject({ taskUid: 9, tokenizer: 'charabia', headers: { 'content-type': 'application/json' } });
  });

  it('scrubs the userinfo and the key query parameters of every URL string — response.url, message, stack, cause', () => {
    const url = `https://admin:${KEY}@meili.internal:7700/indexes/products_default/documents?apiKey=${KEY}&api_key=${KEY}&token=${KEY}&primaryKey=id`;
    const network = new TypeError(`fetch failed for ${url}`);
    const error = Object.assign(new Error(`Request to ${url} has failed`, { cause: network }), {
      name: 'MeilisearchRequestError',
      response: { status: 502, statusText: 'Bad Gateway', url },
    });
    const described = describeSearchError(error) as Record<string, unknown>;
    const text = flat(described);
    expect(text).not.toContain(KEY);
    expect(text).toContain('https://[redacted]@meili.internal:7700/indexes/products_default/documents?apiKey=[redacted]&api_key=[redacted]&token=[redacted]&primaryKey=id');
    expect(described['response']).toMatchObject({ status: 502, statusText: 'Bad Gateway' });
  });

  it.each(['password', 'secret', 'access_token'])('redacts a %s query parameter in any URL string', (param) => {
    const error = new Error(`Request to https://meili.internal/x?${param}=${KEY}&keep=1 has failed`);
    const text = flat(describeSearchError(error));
    expect(text).not.toContain(KEY);
    expect(text).toContain(`${param}=[redacted]&keep=1`);
  });

  it('redacts a Bearer token inside any string — message, stack, a nested value', () => {
    const error = Object.assign(new Error(`upstream said: Authorization: Bearer ${KEY} was refused`), {
      detail: { note: `retried with bearer ${KEY}.` },
    });
    const text = flat(describeSearchError(error));
    expect(text).not.toContain(KEY);
    expect(text).toContain('Bearer [redacted] was refused');
    expect(text).toContain('bearer [redacted].');
  });

  it('a Response: status, statusText, url and its headers, redacted', () => {
    const response = new Response('{"message":"x"}', {
      status: 403,
      statusText: 'Forbidden',
      headers: { 'set-cookie': `session=${KEY}`, 'content-type': 'application/json' },
    });
    const error = Object.assign(new Error('The provided API key is invalid.'), {
      name: 'MeilisearchApiError',
      response,
      cause: { message: 'The provided API key is invalid.', code: 'invalid_api_key', type: 'auth', link: 'https://docs.meilisearch.com/errors#invalid_api_key' },
    });
    const described = describeSearchError(error) as Record<string, unknown>;
    expect(flat(described)).not.toContain(KEY);
    expect(described['response']).toMatchObject({ status: 403, statusText: 'Forbidden', headers: { 'set-cookie': '[redacted]', 'content-type': 'application/json' } });
    expect(described['cause']).toEqual(error.cause);
  });

  it('caps a string at 8 KB and says how much it cut', () => {
    const huge = 'y'.repeat(20_000);
    const described = describeSearchError(Object.assign(new Error(huge), { detail: huge })) as Record<string, string>;
    expect(described['message']).toHaveLength(8_192 + `…[truncated ${20_000 - 8_192} chars]`.length);
    expect(described['message']!.endsWith(`…[truncated ${20_000 - 8_192} chars]`)).toBe(true);
    expect(described['detail']).toBe(described['message']);
  });

  it('runs its patterns over the 8 KB window only, however long the string (issue #2705)', () => {
    // Counts the input each pattern sees rather than timing it, so a loaded runner cannot flake it.
    const seen: number[] = [];
    const replace = RegExp.prototype[Symbol.replace];
    const recording = function (this: RegExp, input: string, replacement: unknown) {
      seen.push(String(input).length);
      return (replace as (...args: unknown[]) => string).call(this, input, replacement);
    };
    Object.defineProperty(RegExp.prototype, Symbol.replace, { value: recording, configurable: true, writable: true });
    let described: Record<string, string>;
    try {
      described = describeSearchError(new Error('y'.repeat(200_000))) as Record<string, string>;
    } finally {
      Object.defineProperty(RegExp.prototype, Symbol.replace, { value: replace, configurable: true, writable: true });
    }
    expect(seen.length).toBeGreaterThan(0);
    expect(Math.max(...seen)).toBeLessThanOrEqual(8_192 + 1_024);
    expect(described['message']).toBe(`${'y'.repeat(8_192)}…[truncated ${200_000 - 8_192} chars]`);
  });

  it('still redacts the userinfo of a URL behind a long run of letters (the scheme is bounded, not anchored)', () => {
    const text = `${'a'.repeat(8_000)}://user:${KEY}@host`;
    const message = (describeSearchError(new Error(text)) as Record<string, string>)['message']!;
    expect(message).not.toContain(KEY);
    expect(message.endsWith('://[redacted]@host')).toBe(true);
  });

  it('still redacts a URL whose userinfo straddles the 8 KB cut', () => {
    // The `@` lies past 8 192 chars: a pattern run over the cut alone would not match it.
    const userinfo = `user:${KEY}${'p'.repeat(60)}`;
    const text = `${'x'.repeat(8_150)} https://${userinfo}@host/${'z'.repeat(5_000)}`;
    const described = describeSearchError(new Error(text)) as Record<string, string>;
    expect(text.indexOf('@')).toBeGreaterThan(8_192);
    expect(described['message']).not.toContain(KEY.slice(0, 4));
    expect(described['message']).toContain('https://[redacted]@host/');
    const redactedLength = text.length - userinfo.length + '[redacted]'.length;
    expect(described['message']!.endsWith(`…[truncated ${redactedLength - 8_192} chars]`)).toBe(true);
  });

  it('stops at depth 8 with a marker, never String(obj) of what lies below', () => {
    let nested: Record<string, unknown> = { authorization: `Bearer ${KEY}`, toString: () => `leak ${KEY}` };
    for (let i = 0; i < 12; i += 1) nested = { level: i, inner: nested };
    const text = flat(describeSearchError(Object.assign(new Error('deep'), { nested })));
    expect(text).not.toContain(KEY);
    expect(text).toContain('[nested too deep]');
  });

  it('every member of an AggregateError, each in full', () => {
    const first = new SearchIndexTaskFailed({
      taskUid: 1,
      what: 'upsert',
      status: 'failed',
      meilisearchError: { message: 'bad', code: 'invalid_document_id', type: 'invalid_request', link: 'l' },
      indexUid: 'products_a',
    });
    const second = new SearchIndexTaskFailed({
      taskUid: 2,
      what: 'upsert',
      status: 'failed',
      meilisearchError: { message: 'disk', code: 'no_space_left_on_device', type: 'system', link: 'l' },
      indexUid: 'products_b',
    });
    const described = describeSearchError(new SearchIndexBatchFailed([first, second], 'a sync')) as { errors: unknown[] };
    expect(described.errors).toHaveLength(2);
    expect(described.errors[1]).toMatchObject({ taskUid: 2, indexUid: 'products_b', meilisearchError: { type: 'system' } });
  });

  it('survives a cycle', () => {
    const error = new Error('loop') as Error & { self?: unknown };
    error.self = error;
    expect(() => flat(describeSearchError(error))).not.toThrow();
  });
});

describe('searchErrorFields', () => {
  it('carries the cause once — under error, not again beside it', () => {
    const network = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:1'), { code: 'ECONNREFUSED' });
    const error = Object.assign(new Error('Request to http://127.0.0.1:1 has failed', { cause: network }), { name: 'MeilisearchRequestError' });
    const fields = searchErrorFields(error);
    expect(fields).not.toHaveProperty('cause');
    expect(fields.error).toMatchObject({ cause: { message: 'connect ECONNREFUSED 127.0.0.1:1', code: 'ECONNREFUSED' } });
  });

  it('an HTTP refusal: its response body (what Meilisearch said) is the top-level meilisearchError', () => {
    const body = { message: 'The provided API key is invalid.', code: 'invalid_api_key', type: 'auth', link: 'https://docs.meilisearch.com/errors#invalid_api_key' };
    const error = Object.assign(new Error(body.message), { name: 'MeilisearchApiError', cause: body, response: { status: 403, statusText: 'Forbidden', url: 'http://meili:7700/x' } });
    expect(searchErrorFields(error)).toMatchObject({ meilisearchError: body, error: { cause: body, response: { status: 403 } } });
  });
});
