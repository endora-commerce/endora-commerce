import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * `POST /api/revalidate` compares the presented key with `REVALIDATE_SECRET`
 * in constant time: the comparison takes as long for a key that differs in its
 * first character as for one that differs in its last.
 */
const revalidated: string[] = [];
vi.mock('next/cache', () => ({
  revalidateTag: (tag: string) => {
    revalidated.push(tag);
  },
}));

const crypto = await vi.importActual<typeof import('node:crypto')>('node:crypto');
const timingSafeEqual = vi.fn(crypto.timingSafeEqual);
vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  return { ...actual, default: { ...actual, timingSafeEqual }, timingSafeEqual };
});

const { POST } = await import('../../app/api/revalidate/route');

const SECRET = 'b4f1c0d2e3a49587b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0a9b8c7d6e5f4a3';

function call(secret: string | null): Promise<Response> {
  return POST(
    new Request('http://shop.test/api/revalidate', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(secret === null ? {} : { 'x-revalidate-secret': secret }),
      },
      body: JSON.stringify({ tags: ['ga:config'] }),
    }),
  );
}

describe('POST /api/revalidate', () => {
  beforeEach(() => {
    process.env['REVALIDATE_SECRET'] = SECRET;
    revalidated.length = 0;
    timingSafeEqual.mockClear();
  });
  afterEach(() => {
    delete process.env['REVALIDATE_SECRET'];
  });

  it('revalidates the tags for the right key, comparing it in constant time', async () => {
    const res = await call(SECRET);
    expect(res.status).toBe(200);
    expect(revalidated).toEqual(['ga:config']);
    expect(timingSafeEqual).toHaveBeenCalled();
  });

  it('refuses a wrong key of the same length, comparing it in constant time', async () => {
    const res = await call(`${SECRET.slice(0, -1)}0`);
    expect(res.status).toBe(401);
    expect(revalidated).toEqual([]);
    expect(timingSafeEqual).toHaveBeenCalled();
  });

  it('refuses a key of another length, a missing key, and any key while the secret is unset', async () => {
    expect((await call('short')).status).toBe(401);
    expect((await call(null)).status).toBe(401);
    delete process.env['REVALIDATE_SECRET'];
    expect((await call('')).status).toBe(401);
    expect(revalidated).toEqual([]);
  });
});
