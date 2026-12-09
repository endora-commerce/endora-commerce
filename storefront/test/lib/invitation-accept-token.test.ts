import { afterEach, describe, expect, it, vi } from 'vitest';
import { acceptInvitation } from '../../lib/api/organization';

/**
 * Redeeming a member invitation sends its token in the request body, not in
 * the path: a path reaches every request log between the storefront and the
 * backend, a body does not.
 */
vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined, getAll: () => [] }),
}));

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('acceptInvitation', () => {
  it('posts the token in the body of the accept call', async () => {
    const calls: { url: string; body: unknown }[] = [];
    globalThis.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
      calls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return new Response(JSON.stringify({ data: { customerAccount: { id: 'ca_1' } } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    const token = 'Zq8vLr2NnT5wXy7pK0aBcDeF';
    await acceptInvitation(token, { password: 'invited-strong-password-12!', firstName: 'Inv', lastName: 'Itee' });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('http://api.test/api/v1/organizations/invitations/accept');
    expect(calls[0]!.url).not.toContain(token);
    expect(calls[0]!.body).toEqual({
      token,
      password: 'invited-strong-password-12!',
      firstName: 'Inv',
      lastName: 'Itee',
    });
  });
});
