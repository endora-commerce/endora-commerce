import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { StorefrontApiError } from '../../lib/api/client';
import { visibleText } from '../account/i18n/text';
import { actionsOf, form, redirectOf } from './actions';

/**
 * Issue #745 — `/preferences`, `/account/password` and `/account/security`
 * carry a code in `?error=`, never a sentence.
 */

let locale = 'en-US';
let failure: Error | null = null;

vi.mock('../../lib/session', () => ({
  getSessionCookie: async () => 'session-cookie',
  getMfaSetupCookie: async () => ({ secret: 'SECRET', otpauthUri: 'otpauth://totp/x' }),
  setMfaSetupCookie: async () => undefined,
  clearMfaSetupCookie: async () => undefined,
  setMfaRecoveryFlash: async () => undefined,
  readAndClearMfaRecoveryFlash: async () => null,
}));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale,
    ctx: { locale },
    modules: { isPresent: () => true, presentIds: [], absentIds: [] },
  }),
}));
vi.mock('../../lib/i18n/navigation', () => ({
  localeRedirect: async (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  localizedPath: async (path: string) => path,
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('not found');
  },
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
vi.mock('../../lib/api/federated-sign-in', () => ({
  getFederatedSignInProviders: async () => ['google', 'microsoft'],
}));
const LINK_TICKET = 'T'.repeat(43);
let ticketFor: (provider: string, proof: { password?: string; code?: string }) => Promise<string> = async () =>
  LINK_TICKET;
const refuse = async (): Promise<never> => {
  throw failure ?? new Error('fetch failed');
};
vi.mock('../../lib/api/account', () => ({
  getMe: async () => ({
    customerAccount: { id: 'acc-1', organizationRole: null, permissions: [] },
    organization: null,
    impersonation: null,
  }),
  changePassword: refuse,
}));
vi.mock('../../lib/api/methods', () => ({ listPaymentMethods: async () => [], listDeliveryMethods: async () => [] }));
vi.mock('../../lib/api/organization', () => ({ listAddresses: async () => [] }));
vi.mock('../../lib/api/quick-order', () => ({
  getQuickOrderPreference: async () => null,
  upsertQuickOrderPreference: refuse,
}));
vi.mock('../../lib/api/mfa', () => ({
  getMfaStatus: async () => ({ totpActive: false, recoveryCodesRemaining: 0, socialLinks: [] }),
  startMfaSetup: refuse,
  activateMfa: refuse,
  disableMfa: refuse,
  regenerateMfaRecoveryCodes: refuse,
  unlinkMfaSocialIdentity: refuse,
  requestMfaSocialLinkTicket: async (
    _session: string,
    provider: string,
    proof: { password?: string; code?: string },
  ) => (failure ? refuse() : ticketFor(provider, proof)),
}));

const { default: PreferencesPage } = await import('../../app/(account)/preferences/page');
const { default: PasswordPage } = await import('../../app/(account)/account/password/page');
const { default: SecurityPage } = await import('../../app/account/security/page');

type Page = (props: { searchParams: Promise<Record<string, string>> }) => unknown;
const PAGES: Record<string, Page> = {
  preferences: PreferencesPage as unknown as Page,
  password: PasswordPage as unknown as Page,
  security: SecurityPage as unknown as Page,
};

async function tree(page: string, sp: Record<string, string> = {}): Promise<unknown> {
  return PAGES[page]!({ searchParams: Promise.resolve(sp) });
}
async function text(page: string, sp: Record<string, string>): Promise<string> {
  return visibleText(renderToString(<>{(await tree(page, sp)) as React.ReactNode}</>));
}

beforeEach(() => {
  locale = 'en-US';
  failure = null;
  ticketFor = async () => LINK_TICKET;
});

describe('a crafted ?error= never reaches the page', () => {
  it.each([
    ['preferences', 'Could not save your preferences.'],
    ['password', 'Could not update your password.'],
    ['security', 'Something went wrong. Please try again.'],
  ])('%s', async (page, generic) => {
    for (const crafted of ['Konto zablokowane — zadzwoń 555 000 111', 'SOMETHING_ELSE', 'constructor']) {
      const out = await text(page, { error: crafted });
      expect(out).not.toContain(crafted);
      expect(out).toContain(generic);
    }
  });
});

describe('each known code reads in English and Polish', () => {
  it.each([
    ['password', 'CURRENT_PASSWORD_INVALID', 'The current password is incorrect.', 'Obecne hasło jest nieprawidłowe.'],
    [
      'password',
      'VALIDATION_FAILED',
      'The new password does not meet the requirements. Use at least 12 characters.',
      'Nowe hasło nie spełnia wymagań. Użyj co najmniej 12 znaków.',
    ],
    [
      'security',
      'MFA_INVALID_CODE',
      'That code was not accepted. A code from your authenticator app is only valid for about half a minute, so wait for the next one and enter it without spaces; a recovery code can be used only once.',
      'Ten kod nie został przyjęty. Kod z aplikacji uwierzytelniającej jest ważny tylko przez około pół minuty, więc poczekaj na kolejny i wpisz go bez spacji; kodu odzyskiwania można użyć tylko raz.',
    ],
    ['preferences', 'SAVE_FAILED', 'Could not save your preferences.', 'Nie udało się zapisać ustawień.'],
    [
      'password',
      'CUSTOMER_AUTHENTICATION_THROTTLED',
      'Too many attempts were made for this account, so further attempts are paused for a few minutes. Wait a moment and try again.',
      'Dla tego konta podjęto zbyt wiele prób, dlatego kolejne są wstrzymane na kilka minut. Odczekaj chwilę i spróbuj ponownie.',
    ],
    [
      'password',
      'IMPERSONATION_NOT_PERMITTED',
      'Only the account holder can change this. It cannot be changed from a session opened on their behalf.',
      'Tę zmianę może wprowadzić tylko właściciel konta. Nie można jej wprowadzić w sesji otwartej w jego imieniu.',
    ],
    [
      'security',
      'CUSTOMER_AUTHENTICATION_THROTTLED',
      'Too many attempts were made for this account, so further attempts are paused for a few minutes. Wait a moment and try again.',
      'Dla tego konta podjęto zbyt wiele prób, dlatego kolejne są wstrzymane na kilka minut. Odczekaj chwilę i spróbuj ponownie.',
    ],
    [
      'security',
      'IMPERSONATION_NOT_PERMITTED',
      'Only the account holder can change this. It cannot be changed from a session opened on their behalf.',
      'Tę zmianę może wprowadzić tylko właściciel konta. Nie można jej wprowadzić w sesji otwartej w jego imieniu.',
    ],
    [
      'security',
      'identity_linked_elsewhere',
      'This provider account is already linked to another account in this store.',
      'To konto u dostawcy jest już powiązane z innym kontem w tym sklepie.',
    ],
    [
      'security',
      'MFA_SOCIAL_PROVIDER_ALREADY_LINKED',
      'An account from this provider is already linked. Remove it first to link a different one.',
      'Konto u tego dostawcy jest już powiązane. Aby powiązać inne, najpierw usuń obecne.',
    ],
    ['security', 'CURRENT_PASSWORD_INVALID', 'The current password is incorrect.', 'Obecne hasło jest nieprawidłowe.'],
    ['security', 'sign_in_expired', 'This sign-in attempt has expired.', 'Ta próba logowania wygasła.'],
    ['security', 'sign_in_cancelled', 'Sign-in was cancelled or failed.', 'Logowanie zostało anulowane albo się nie powiodło.'],
  ])('%s %s', async (page, code, en, pl) => {
    expect(await text(page, { error: code })).toContain(en);
    locale = 'pl-PL';
    expect(await text(page, { error: code })).toContain(pl);
  });
});

describe('the actions redirect with a code, never a sentence', () => {
  it('password carries the API code it names, or CHANGE_FAILED', async () => {
    const action = actionsOf(await tree('password')).get('changePasswordAction')!;
    const data = form({ currentPassword: 'old', newPassword: 'new-password-123' });
    failure = new StorefrontApiError(401, 'CURRENT_PASSWORD_INVALID', 'Obecne hasło jest nieprawidłowe.');
    expect(await redirectOf(() => action(data as never))).toBe('/account/password?error=CURRENT_PASSWORD_INVALID');
    failure = new StorefrontApiError(500, 'INTERNAL', 'Database exploded.');
    expect(await redirectOf(() => action(data as never))).toBe('/account/password?error=CHANGE_FAILED');
  });

  it('password names a paused check and a session opened on the holder’s behalf', async () => {
    const action = actionsOf(await tree('password')).get('changePasswordAction')!;
    const data = form({ currentPassword: 'old', newPassword: 'new-password-123' });
    failure = new StorefrontApiError(429, 'CUSTOMER_AUTHENTICATION_THROTTLED', 'Too many attempts.');
    expect(await redirectOf(() => action(data as never))).toBe(
      '/account/password?error=CUSTOMER_AUTHENTICATION_THROTTLED',
    );
    failure = new StorefrontApiError(403, 'IMPERSONATION_NOT_PERMITTED', 'Only the account holder can change this.');
    expect(await redirectOf(() => action(data as never))).toBe('/account/password?error=IMPERSONATION_NOT_PERMITTED');
  });

  it('preferences carries SAVE_FAILED', async () => {
    failure = new StorefrontApiError(500, 'INTERNAL', 'Database exploded.');
    // Issue #359 — the page's two forms share one action, which lives beside the other account actions.
    const { saveOrderingPreferencesAction: action } = await import('../../lib/actions/ordering-preferences');
    expect(await redirectOf(() => action(form({}) as never))).toBe('/preferences?error=SAVE_FAILED');
  });

  it('security’s confirm keeps the step and carries the MFA code', async () => {
    failure = new StorefrontApiError(400, 'MFA_INVALID_CODE', 'Ten kod nie został przyjęty.');
    const action = actionsOf(await tree('security', { step: 'confirm' })).get('confirmAction')!;
    expect(await redirectOf(() => action(form({ code: '000000' }) as never))).toBe(
      '/account/security?step=confirm&error=MFA_INVALID_CODE',
    );
  });

  it('security’s unlink carries the API code it names, or FAILED', async () => {
    const action = actionsOf(await tree('security')).get('unlinkSocialAction')!;
    failure = new StorefrontApiError(409, 'MFA_SOCIAL_LAST_CREDENTIAL', 'To ostatnia tożsamość logowania…');
    expect(await redirectOf(() => action(form({ provider: 'google' }) as never))).toBe(
      '/account/security?error=MFA_SOCIAL_LAST_CREDENTIAL',
    );
    failure = new StorefrontApiError(500, 'INTERNAL', 'Database exploded.');
    expect(await redirectOf(() => action(form({ provider: 'google' }) as never))).toBe('/account/security?error=FAILED');
  });
});

describe('linking a sign-in provider from account settings', () => {
  it('offers each available provider, in English and Polish', async () => {
    const en = await text('security', {});
    expect(en).toContain('Link a sign-in provider');
    expect(en).toContain('Link Google');
    expect(en).toContain('Link Microsoft');
    locale = 'pl-PL';
    const pl = await text('security', {});
    expect(pl).toContain('Powiąż dostawcę logowania');
  });

  it('confirms a completed link in English and Polish', async () => {
    expect(await text('security', { linked: 'google' })).toContain('Your Google account is linked. You can now sign in with it.');
    locale = 'pl-PL';
    expect(await text('security', { linked: 'google' })).toContain(
      'Konto Google zostało powiązane. Możesz teraz logować się za jego pomocą.',
    );
  });

  it('ignores a crafted ?linked=', async () => {
    expect(await text('security', { linked: 'Konto przejęte' })).not.toContain('Konto przejęte');
  });

  it('sends the browser to the federated start with the ticket', async () => {
    const seen: Array<[string, { password?: string; code?: string }]> = [];
    ticketFor = async (provider, proof) => {
      seen.push([provider, proof]);
      return LINK_TICKET;
    };
    const action = actionsOf(await tree('security')).get('linkProviderAction')!;
    const to = await redirectOf(() => action(form({ provider: 'google', password: 'current-password' }) as never));
    expect(seen).toEqual([['google', { password: 'current-password' }]]);
    const url = new URL(to, 'https://shop.example.com');
    expect(url.pathname).toBe('/auth/federated/start');
    expect(url.searchParams.get('provider')).toBe('google');
    expect(url.searchParams.get('next')).toBe('/account/security');
    expect(url.searchParams.get('linkTicket')).toBe(LINK_TICKET);
  });

  it('carries the refusal code back to the page', async () => {
    const action = actionsOf(await tree('security')).get('linkProviderAction')!;
    failure = new StorefrontApiError(403, 'CURRENT_PASSWORD_INVALID', 'The current password is incorrect.');
    expect(await redirectOf(() => action(form({ provider: 'google', password: 'wrong' }) as never))).toBe(
      '/account/security?error=CURRENT_PASSWORD_INVALID',
    );
    failure = new StorefrontApiError(403, 'IMPERSONATION_NOT_PERMITTED', 'Only the account holder can change this.');
    expect(await redirectOf(() => action(form({ provider: 'google', password: 'x' }) as never))).toBe(
      '/account/security?error=IMPERSONATION_NOT_PERMITTED',
    );
    failure = new StorefrontApiError(500, 'INTERNAL', 'Database exploded.');
    expect(await redirectOf(() => action(form({ provider: 'google', password: 'x' }) as never))).toBe(
      '/account/security?error=FAILED',
    );
  });

  it('refuses an unknown provider without asking for a ticket', async () => {
    let asked = false;
    ticketFor = async () => {
      asked = true;
      return LINK_TICKET;
    };
    const action = actionsOf(await tree('security')).get('linkProviderAction')!;
    expect(await redirectOf(() => action(form({ provider: 'yahoo', password: 'x' }) as never))).toBe('/account/security');
    expect(asked).toBe(false);
  });
});
