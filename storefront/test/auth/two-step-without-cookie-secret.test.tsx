import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cloneElement, isValidElement, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { visibleText } from '../account/i18n/text';
import { actionsOf, form, redirectOf } from '../url-errors/actions';

/**
 * Issue #3248 — a production storefront without a usable `STOREFRONT_COOKIE_SECRET` cannot seal
 * the cookies two-step verification passes between steps. Refusing them stays; what changes is
 * that the refusal is said:
 *
 * - the storefront's log names the variable and how to generate one;
 * - the customer reads that the function is not available and to contact the store — not a
 *   "try again" that can never help;
 * - nothing is asked of the backend first. Switching on, confirming and new recovery codes all
 *   end in a sealed cookie, and a confirmation or new codes the browser could not be given are
 *   codes the customer never sees.
 */

let locale = 'en-US';
const calls: string[] = [];
const record =
  (name: string, answer: unknown = undefined) =>
  async (): Promise<unknown> => {
    calls.push(name);
    return answer;
  };

vi.mock('../../lib/session', () => ({
  readSignInEmailFlash: async () => '',
  setSignInEmailFlash: async () => undefined,
  getSessionCookie: async () => 'session-cookie',
  getMfaSetupCookie: async () => ({ secret: 'SECRET', otpauthUri: 'otpauth://totp/x' }),
  setMfaSetupCookie: async () => undefined,
  clearMfaSetupCookie: async () => undefined,
  setMfaRecoveryFlash: async () => undefined,
  readMfaRecoveryFlash: async () => null,
  setMfaChallengeCookie: async () => undefined,
  setMfaSetupTicketCookie: async () => undefined,
  setSessionCookie: async () => undefined,
  clearAnonCartCookie: async () => undefined,
  setCartMergeFlash: async () => undefined,
}));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale,
    anonymousAccess: true,
    ctx: { salesChannelCode: 'trade', locale },
    modules: { isPresent: () => true, presentIds: [], absentIds: [] },
    urlState: { languages: [], aliases: [], current: locale },
  }),
}));
vi.mock('../../lib/i18n/navigation', () => ({
  localeRedirect: async (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  localizedPath: async (path: string) => path,
}));
vi.mock('../../lib/i18n/localized-link', () => ({ LocalizedLink: () => null }));
vi.mock('../../components/Hook', () => ({ Hook: () => null }));
vi.mock('../../lib/api/federated-sign-in', () => ({ getFederatedSignInProviders: async () => [] }));
let totpActive = false;
vi.mock('../../lib/api/mfa', () => ({
  getMfaStatus: async () => ({
    totpActive,
    recoveryCodesRemaining: totpActive ? 8 : 0,
    totpEnabledForScope: true,
    totpEnforcedForScope: false,
    canDisable: true,
    disableBlockedReason: null,
    socialLinks: [],
  }),
  startMfaSetup: record('startMfaSetup', { secret: 'S', otpauthUri: 'otpauth://totp/x' }),
  activateMfa: record('activateMfa', { recoveryCodes: ['r-1'] }),
  disableMfa: record('disableMfa'),
  regenerateMfaRecoveryCodes: record('regenerateMfaRecoveryCodes', { recoveryCodes: ['r-2'] }),
  unlinkMfaSocialIdentity: record('unlinkMfaSocialIdentity'),
  beginMfaSetupTicket: record('beginMfaSetupTicket', { secret: 'S', otpauthUri: 'otpauth://totp/x' }),
}));
vi.mock('../../lib/api/auth', () => ({
  loginCustomer: async () => ({ status: 'mfaSetupRequired', setupTicket: 'ticket-1' }),
}));

const { default: SecurityPage } = await import('../../app/account/security/page');
const { default: LoginPage } = await import('../../app/(auth)/login/page');

type Page = (props: { searchParams: Promise<Record<string, string>> }) => unknown;
/**
 * The page's tree with its synchronous panels rendered: `StartPanel` and `ActivePanel` hold the
 * forms whose actions `actionsOf` looks for, and an unrendered component shows it no props of theirs.
 */
function expand(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(expand);
  if (!isValidElement(node)) return node;
  if (typeof node.type === 'function') return expand((node.type as (props: unknown) => unknown)(node.props));
  const props = node.props as { children?: ReactNode };
  return props.children === undefined ? node : cloneElement(node, {}, expand(props.children) as ReactNode);
}
async function tree(page: Page, sp: Record<string, string> = {}): Promise<unknown> {
  return expand(await page({ searchParams: Promise.resolve(sp) }));
}
async function text(page: Page, sp: Record<string, string>): Promise<string> {
  return visibleText(renderToString(<>{(await tree(page, sp)) as React.ReactNode}</>));
}
const security = SecurityPage as unknown as Page;
const login = LoginPage as unknown as Page;

const UNAVAILABLE_EN = 'Two-step verification is not available at the moment. Please contact the store.';
const UNAVAILABLE_PL = 'Weryfikacja dwuetapowa jest w tej chwili niedostępna. Skontaktuj się ze sklepem.';

let logged: string[];

beforeEach(() => {
  locale = 'en-US';
  totpActive = false;
  calls.length = 0;
  logged = [];
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    logged.push(args.map(String).join(' '));
  });
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('STOREFRONT_COOKIE_SECRET', '');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function expectTheLogNamesTheVariable(): void {
  expect(logged.join('\n')).toContain('STOREFRONT_COOKIE_SECRET is not set');
  expect(logged.join('\n')).toContain('openssl rand -hex 32');
}

describe('/account/security without STOREFRONT_COOKIE_SECRET (#3248)', () => {
  it('switching on asks the backend nothing, logs the variable, and says the function is not available', async () => {
    const action = actionsOf(await tree(security)).get('startAction')!;
    expect(await redirectOf(() => action())).toBe('/account/security?error=MFA_UNAVAILABLE');
    expect(calls).toEqual([]);
    expectTheLogNamesTheVariable();

    const page = await text(security, { error: 'MFA_UNAVAILABLE' });
    expect(page).toContain(UNAVAILABLE_EN);
    expect(page).not.toContain('try again');
    locale = 'pl-PL';
    expect(await text(security, { error: 'MFA_UNAVAILABLE' })).toContain(UNAVAILABLE_PL);
  });

  it('confirming a code does not switch it on, since its recovery codes could not be shown', async () => {
    vi.stubEnv('NODE_ENV', 'test');
    const action = actionsOf(await tree(security, { step: 'confirm' })).get('confirmAction')!;
    vi.stubEnv('NODE_ENV', 'production');
    expect(await redirectOf(() => action(form({ code: '123456' }) as never))).toBe(
      '/account/security?step=confirm&error=MFA_UNAVAILABLE',
    );
    expect(calls).toEqual([]);
    expectTheLogNamesTheVariable();
  });

  it('new recovery codes are not issued, since they could not be shown', async () => {
    totpActive = true;
    const action = actionsOf(await tree(security)).get('regenerateAction')!;
    expect(await redirectOf(() => action(form({ code: '123456' }) as never))).toBe(
      '/account/security?error=MFA_UNAVAILABLE',
    );
    expect(calls).toEqual([]);
    expectTheLogNamesTheVariable();
  });

  it('turning it off needs no sealed cookie and still works', async () => {
    totpActive = true;
    const action = actionsOf(await tree(security)).get('disableAction')!;
    expect(await redirectOf(() => action(form({ code: '123456' }) as never))).toBe('/account/security');
    expect(calls).toEqual(['disableMfa']);
  });
});

describe('a sign-in that must set up two-step verification, without STOREFRONT_COOKIE_SECRET (#3248)', () => {
  it('starts no setup, logs the variable, and says the function is not available instead of failing the page', async () => {
    const action = actionsOf(await tree(login)).get('loginAction')!;
    expect(
      await redirectOf(() => action(form({ email: 'a@example.com', password: 'pw', next: '/account' }) as never)),
    ).toBe('/login?error=MFA_UNAVAILABLE&next=%2Faccount');
    expect(calls).toEqual([]);
    expectTheLogNamesTheVariable();

    const page = await text(login, { error: 'MFA_UNAVAILABLE' });
    expect(page).toContain(UNAVAILABLE_EN);
    locale = 'pl-PL';
    expect(await text(login, { error: 'MFA_UNAVAILABLE' })).toContain(UNAVAILABLE_PL);
  });
});

describe('with a usable STOREFRONT_COOKIE_SECRET', () => {
  it('switching on goes ahead as before', async () => {
    vi.stubEnv('STOREFRONT_COOKIE_SECRET', 'f'.repeat(64));
    const action = actionsOf(await tree(security)).get('startAction')!;
    expect(await redirectOf(() => action())).toBe('/account/security?step=confirm');
    expect(calls).toEqual(['startMfaSetup']);
    expect(logged).toEqual([]);
  });
});
