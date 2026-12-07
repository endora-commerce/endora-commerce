import { describe, expect, it } from 'vitest';
import { LOG_VALUE_MAX_DEPTH, LOG_VALUE_MAX_STRING, boundedLogValue } from './bounded-log-value.js';

/**
 * Spec 202 (review checkpoint 5) — a value logged as it arrived (an announcement that did not
 * parse) is kept, but bounded: secrets redacted, a long string cut with a marker, a deep structure
 * ended with a marker, and the whole value cut with a marker past 8 KB. Nothing is dropped
 * without saying so.
 */
describe('boundedLogValue', () => {
  it('passes a small plain value through unchanged in shape', () => {
    const value = { eventId: 'e', channelIds: ['a', 'b'], productCount: 3, nested: { ok: true, none: null } };
    expect(boundedLogValue(value)).toEqual(value);
  });

  it('cuts a long string at 8 KB with a marker naming what was cut', () => {
    const long = 'x'.repeat(LOG_VALUE_MAX_STRING + 1_000);
    const out = boundedLogValue({ note: long }) as string;
    expect(typeof out).toBe('string');
    expect(out.length).toBeLessThan(LOG_VALUE_MAX_STRING + 64);
    expect(out).toMatch(/…\[truncated \d+ chars\]$/);
  });

  it('bounds a wide value as a whole: 50 000 short ids end in one truncation marker', () => {
    const ids = Array.from({ length: 50_000 }, (_, i) => `id-${i}`);
    const out = boundedLogValue({ channelIds: ids }) as string;
    expect(typeof out).toBe('string');
    expect(out.startsWith('{"channelIds":["id-0","id-1"')).toBe(true);
    expect(out.length).toBeLessThan(LOG_VALUE_MAX_STRING + 64);
    expect(out).toMatch(/…\[truncated \d+ chars\]$/);
  });

  it('ends a structure deeper than the cap with a marker, never String(value)', () => {
    let deep: Record<string, unknown> = { secret: 's3cr3t' };
    for (let i = 0; i < LOG_VALUE_MAX_DEPTH + 4; i += 1) deep = { child: deep };
    const out = JSON.stringify(boundedLogValue(deep));
    expect(out).toContain('[nested too deep]');
    expect(out).not.toContain('s3cr3t');
  });

  it('redacts secrets by key and inside strings', () => {
    const out = JSON.stringify(
      boundedLogValue({
        token: 'tok-1',
        headers: { Authorization: 'Bearer abc.def', cookie: 'sid=1' },
        url: 'https://user:pass@storefront.test/api?apiKey=k-1&x=1',
        note: 'sent Bearer zzz.yyy',
      }),
    );
    for (const secret of ['tok-1', 'abc.def', 'sid=1', 'user:pass', 'k-1', 'zzz.yyy']) expect(out).not.toContain(secret);
    expect(out).toContain('[redacted]');
    expect(out).toContain('storefront.test/api');
  });

  it('redacts a header tuple list like a header record', () => {
    const out = JSON.stringify(boundedLogValue([['cookie', 'sid=1'], ['X-Api-Key', 'k-1'], ['accept', 'json']]));
    expect(out).not.toContain('sid=1');
    expect(out).not.toContain('k-1');
    expect(out).toContain('json');
  });

  it('keeps a URL as its redacted href, never an empty object', () => {
    expect(boundedLogValue({ u: new URL('https://u:p@storefront.test/x?token=t-1') })).toEqual({
      u: 'https://[redacted]@storefront.test/x?token=[redacted]',
    });
  });

  it('names the type of a value that is not plain data, beside what it holds', () => {
    class Announcement {
      readonly channelIds = ['a'];
    }
    expect(boundedLogValue(new Announcement())).toEqual({ $type: 'Announcement', channelIds: ['a'] });
    expect(boundedLogValue(new Map([['k', 1]]))).toEqual({ k: 1 });
  });

  it('describes a circular reference and an error without throwing', () => {
    const a: Record<string, unknown> = { name: 'a' };
    a['self'] = a;
    const err = Object.assign(new Error('boom'), { code: 'E1' });
    const out = boundedLogValue({ a, err }) as { a: { self: unknown }; err: Record<string, unknown> };
    expect(out.a.self).toBe('[circular]');
    expect(out.err).toEqual(expect.objectContaining({ name: 'Error', message: 'boom', code: 'E1' }));
  });

  it('keeps the primitives a payload can carry', () => {
    expect(boundedLogValue(null)).toBeNull();
    expect(boundedLogValue(undefined)).toBeUndefined();
    expect(boundedLogValue(5)).toBe(5);
    expect(boundedLogValue(10n)).toBe('10n');
  });
});
