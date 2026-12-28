import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { visibleText } from '../account/i18n/text';

/**
 * Issue #3411 — on first opening, the invitation page asks whether its link can still be redeemed.
 * A link that cannot shows the "no longer valid" view of issue #3384 straight away, with no form.
 * Anything but a clear answer (a refusal, a timeout, an error: `null`) shows the form as before, and
 * accept decides; a link that turns invalid between opening and sending still lands on the same view
 * through `?error=TOKEN_INVALID_OR_EXPIRED`.
 */

let locale = 'en-US';
let usable: boolean | null = true;
let forwarded: string | null = '198.51.100.7';
const inspected: { token: string; forwardedFor: string | null | undefined }[] = [];

vi.mock('next/headers', () => ({
  headers: async () => new Headers(forwarded ? { 'x-forwarded-for': forwarded } : {}),
}));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale,
    anonymousAccess: true,
    ctx: { salesChannelCode: 'trade', locale },
    modules: { isPresent: () => false },
    urlState: { languages: [], aliases: [], current: locale },
  }),
}));
vi.mock('../../lib/i18n/navigation', () => ({
  localeRedirect: async (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  localizedPath: async (to: string) => to,
}));
vi.mock('../../lib/i18n/localized-link', () => ({
  LocalizedLink: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));
vi.mock('../../lib/session', () => ({
  setSessionCookie: async () => undefined,
  clearAnonCartCookie: async () => undefined,
  setCartMergeFlash: async () => undefined,
}));
vi.mock('../../lib/api/organization', () => ({
  acceptInvitation: async () => ({ customerAccount: { email: 'jan@example.com' } }),
  inspectInvitation: async (token: string, opts?: { forwardedFor?: string | null }) => {
    inspected.push({ token, forwardedFor: opts?.forwardedFor });
    return usable;
  },
}));
vi.mock('../../lib/api/auth', () => ({ loginCustomer: async () => ({ status: 'authenticated', sessionCookieValue: 'c' }) }));

type Page = (props: {
  params: Promise<{ token: string }>;
  searchParams: Promise<Record<string, string>>;
}) => unknown;
const Accept = (await import('../../app/(auth)/invitations/[token]/accept/page')).default as Page;

async function html(sp: Record<string, string> = {}, token = 'tok'): Promise<string> {
  return renderToString(<>{(await Accept({ params: Promise.resolve({ token }), searchParams: Promise.resolve(sp) })) as React.ReactNode}</>);
}

const NO_LONGER_VALID_EN = 'This invitation is no longer valid. If you already have an account,';
const NO_LONGER_VALID_PL = 'To zaproszenie jest już nieważne. Jeśli masz już konto,';

beforeEach(() => {
  locale = 'en-US';
  usable = true;
  forwarded = '198.51.100.7';
  inspected.length = 0;
});

describe('the invitation page on first opening', () => {
  it('a link that can no longer be redeemed says so at once, with no form, in English and Polish', async () => {
    usable = false;
    const out = await html();
    expect(visibleText(out)).toContain(NO_LONGER_VALID_EN);
    expect(out).not.toContain('<form');
    locale = 'pl-PL';
    expect(visibleText(await html())).toContain(NO_LONGER_VALID_PL);
  });

  it('a usable link shows the form', async () => {
    const out = await html();
    expect(out).toContain('<form');
    expect(visibleText(out)).not.toContain(NO_LONGER_VALID_EN);
  });

  it('an unknown answer (a refusal, a timeout, an error) shows the form, and accept decides', async () => {
    usable = null;
    const out = await html();
    expect(out).toContain('<form');
    expect(visibleText(out)).not.toContain(NO_LONGER_VALID_EN);
  });

  it('asks about the page’s own token and forwards the visitor’s address', async () => {
    await html({}, 'Zq8vLr2NnT5wXy7pK0aBcDeF');
    expect(inspected).toEqual([{ token: 'Zq8vLr2NnT5wXy7pK0aBcDeF', forwardedFor: '198.51.100.7' }]);
  });

  it('a link that turned invalid between opening and sending still lands on the same view, without asking again', async () => {
    usable = true;
    const out = await html({ error: 'TOKEN_INVALID_OR_EXPIRED' });
    expect(visibleText(out)).toContain(NO_LONGER_VALID_EN);
    expect(out).not.toContain('<form');
    expect(inspected).toHaveLength(0);
  });

  it('another refusal after sending shows the form with its message, without asking again', async () => {
    const out = await html({ error: 'EMAIL_ALREADY_REGISTERED' });
    expect(out).toContain('<form');
    expect(visibleText(out)).toContain('An account with this email address already exists.');
    expect(inspected).toHaveLength(0);
  });
});
