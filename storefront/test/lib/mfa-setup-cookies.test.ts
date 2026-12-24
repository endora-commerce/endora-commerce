import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The second-factor enrolment material the storefront carries between two
 * requests — the TOTP secret and its `otpauth://` URI, the enforced-setup
 * ticket, and freshly issued recovery codes — is sealed (AES-256-GCM) before
 * it is written to the browser. The cookie holds ciphertext only: a copy of
 * the cookie jar, a proxy that logs `Cookie` headers or a browser extension
 * reading cookies sees no secret and no code, and a value that was altered or
 * written by anything but this storefront is refused.
 *
 * The `Secure` attribute follows the request's scheme, or a configured
 * `https://` site address, rather than `NODE_ENV`: a production build served
 * over plain http on a private network still sets its cookies, and a
 * development server behind a TLS proxy marks them `Secure`.
 */

interface SetCall {
  name: string;
  value: string;
  options: { secure?: boolean; httpOnly?: boolean; maxAge?: number };
}

const jar = new Map<string, string>();
const sets: SetCall[] = [];
let requestHeaders = new Headers();

vi.mock('next/headers', () => ({
  headers: async () => requestHeaders,
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    set: (name: string, value: string, options: SetCall['options'] = {}) => {
      jar.set(name, value);
      sets.push({ name, value, options });
    },
    delete: (name: string) => {
      jar.delete(name);
    },
  }),
}));

const session = await import('../../lib/session');

const TOTP_SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const OTPAUTH = `otpauth://totp/Shop:ada%40example.com?secret=${TOTP_SECRET}&issuer=Shop`;
const TICKET = 'setup-ticket-9f8e7d6c5b4a';
const CODES = ['k7m2-p9q4', 'x3v8-w1z6', 'a5b6-c7d8'];
const KEY = 'b4f1c0d2e3a49587b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0a9b8c7d6e5f4a3';

beforeEach(() => {
  jar.clear();
  sets.length = 0;
  requestHeaders = new Headers();
  vi.stubEnv('STOREFRONT_COOKIE_SECRET', KEY);
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'http://localhost:3000');
});
afterEach(() => {
  vi.unstubAllEnvs();
});

function written(name: string): SetCall {
  const call = sets.filter((s) => s.name === name).at(-1);
  if (!call) throw new Error(`no cookie ${name} written`);
  return call;
}

describe('enrolment material in cookies', () => {
  it('writes no TOTP secret into the self-service setup cookie, and reads it back', async () => {
    await session.setMfaSetupCookie({ secret: TOTP_SECRET, otpauthUri: OTPAUTH });
    const { value, options } = written('b2b_mfa_setup');
    expect(value).not.toContain(TOTP_SECRET);
    expect(value).not.toContain('otpauth');
    expect(options.httpOnly).toBe(true);
    expect(await session.getMfaSetupCookie()).toEqual({ secret: TOTP_SECRET, otpauthUri: OTPAUTH });
  });

  it('writes no TOTP secret and no ticket into the enforced-setup cookie, and reads them back', async () => {
    await session.setMfaSetupTicketCookie({ setupTicket: TICKET, secret: TOTP_SECRET, otpauthUri: OTPAUTH });
    const { value } = written('b2b_mfa_setup_ticket');
    expect(value).not.toContain(TOTP_SECRET);
    expect(value).not.toContain(TICKET);
    expect(await session.getMfaSetupTicketCookie()).toEqual({
      setupTicket: TICKET,
      secret: TOTP_SECRET,
      otpauthUri: OTPAUTH,
    });
  });

  it('writes no recovery code into the one-shot flash, and forgets them only when asked', async () => {
    await session.setMfaRecoveryFlash(CODES);
    const { value } = written('b2b_mfa_recovery_flash');
    for (const code of CODES) expect(value).not.toContain(code);
    // The render only reads: a page that changes a cookie while it renders fails.
    expect(await session.readMfaRecoveryFlash()).toEqual(CODES);
    expect(await session.readMfaRecoveryFlash()).toEqual(CODES);
    await session.clearFlash('recovery-codes');
    expect(await session.readMfaRecoveryFlash()).toBeNull();
  });

  it('refuses a sealed value that was altered', async () => {
    await session.setMfaSetupCookie({ secret: TOTP_SECRET, otpauthUri: OTPAUTH });
    const sealed = jar.get('b2b_mfa_setup')!;
    const flipped = `${sealed.slice(0, -2)}${sealed.endsWith('AA') ? 'BB' : 'AA'}`;
    jar.set('b2b_mfa_setup', flipped);
    expect(await session.getMfaSetupCookie()).toBeNull();
  });

  it('refuses the plain JSON a cookie carried before, so nothing written by the browser is trusted', async () => {
    jar.set('b2b_mfa_setup', JSON.stringify({ secret: TOTP_SECRET, otpauthUri: OTPAUTH }));
    jar.set('b2b_mfa_recovery_flash', JSON.stringify(CODES));
    expect(await session.getMfaSetupCookie()).toBeNull();
    expect(await session.readMfaRecoveryFlash()).toBeNull();
  });

  it('refuses a value sealed under another key', async () => {
    await session.setMfaSetupCookie({ secret: TOTP_SECRET, otpauthUri: OTPAUTH });
    vi.stubEnv('STOREFRONT_COOKIE_SECRET', `${KEY.slice(0, -1)}0`);
    expect(await session.getMfaSetupCookie()).toBeNull();
  });

  it('keys the seal on its own variable, not on the revalidation secret', async () => {
    vi.stubEnv('REVALIDATE_SECRET', 'a'.repeat(64));
    await session.setMfaSetupCookie({ secret: TOTP_SECRET, otpauthUri: OTPAUTH });
    vi.stubEnv('REVALIDATE_SECRET', 'b'.repeat(64));
    expect(await session.getMfaSetupCookie()).toEqual({ secret: TOTP_SECRET, otpauthUri: OTPAUTH });
  });

  it('refuses to write enrolment material in production without STOREFRONT_COOKIE_SECRET', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('STOREFRONT_COOKIE_SECRET', '');
    vi.stubEnv('REVALIDATE_SECRET', 'c'.repeat(64));
    await expect(session.setMfaSetupCookie({ secret: TOTP_SECRET, otpauthUri: OTPAUTH })).rejects.toThrow(
      'Refusing to start with NODE_ENV=production: STOREFRONT_COOKIE_SECRET is not set.',
    );
    expect(jar.size).toBe(0);
  });

  it('refuses a placeholder or a short STOREFRONT_COOKIE_SECRET in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('STOREFRONT_COOKIE_SECRET', 'change-me-generate-one-for-this-storefront-please');
    await expect(session.setMfaRecoveryFlash(CODES)).rejects.toThrow(
      'STOREFRONT_COOKIE_SECRET is still a placeholder (it starts with "change-me").',
    );
    vi.stubEnv('STOREFRONT_COOKIE_SECRET', 'short-but-not-a-placeholder');
    await expect(
      session.setMfaSetupTicketCookie({ setupTicket: TICKET, secret: TOTP_SECRET, otpauthUri: OTPAUTH }),
    ).rejects.toThrow('STOREFRONT_COOKIE_SECRET is shorter than 32 bytes.');
    expect(jar.size).toBe(0);
  });

  it('seals and opens with a strong STOREFRONT_COOKIE_SECRET in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('STOREFRONT_COOKIE_SECRET', KEY);
    vi.stubEnv('REVALIDATE_SECRET', '');
    await session.setMfaSetupCookie({ secret: TOTP_SECRET, otpauthUri: OTPAUTH });
    expect(jar.get('b2b_mfa_setup')).not.toContain(TOTP_SECRET);
    expect(await session.getMfaSetupCookie()).toEqual({ secret: TOTP_SECRET, otpauthUri: OTPAUTH });
  });
});

describe('the Secure attribute', () => {
  it('is set when the request arrived over https, whatever NODE_ENV says', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    requestHeaders = new Headers({ 'x-forwarded-proto': 'https' });
    await session.setMfaSetupCookie({ secret: TOTP_SECRET, otpauthUri: OTPAUTH });
    await session.setSessionCookie('sess_1');
    expect(written('b2b_mfa_setup').options.secure).toBe(true);
    expect(written('b2b_session').options.secure).toBe(true);
  });

  it('is set when the configured site address is https, even if the proxy did not say so', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://shop.example.com');
    await session.setMfaRecoveryFlash(CODES);
    expect(written('b2b_mfa_recovery_flash').options.secure).toBe(true);
  });

  it('is not set for a plain-http request to a plain-http site, even in a production build', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    requestHeaders = new Headers({ 'x-forwarded-proto': 'http' });
    await session.setMfaSetupTicketCookie({ setupTicket: TICKET, secret: TOTP_SECRET, otpauthUri: OTPAUTH });
    await session.setSessionCookie('sess_1');
    expect(written('b2b_mfa_setup_ticket').options.secure).toBe(false);
    expect(written('b2b_session').options.secure).toBe(false);
  });

  it('cannot be switched off by a forwarded scheme when the site is configured as https', async () => {
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://shop.example.com');
    requestHeaders = new Headers({ 'x-forwarded-proto': 'http' });
    await session.setSessionCookie('sess_1');
    expect(written('b2b_session').options.secure).toBe(true);
  });
});
