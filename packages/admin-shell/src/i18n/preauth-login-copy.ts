import type { FederatedSignInErrorCode } from '@endora-commerce/contracts';

/** The language of everything in this file, for `<html lang>` (issue #3458). */
export const PREAUTH_LANGUAGE = 'en';

/**
 * Copy for the screens that render **before** a session exists.
 *
 * English-only by construction, not by omission: `TranslationProvider` fetches
 * its bundles from an endpoint that needs an admin session, so the login screen
 * has no bundle to read (see the provider's `initialBundle` note). Every string
 * an authenticated admin sees goes through the module i18n bundles in `en`+`pl`
 * instead. Adding a language to this file means giving the pre-auth screen a
 * language source first — that is a feature, not a copy change.
 */
export const loginCopy = {
  title: 'B2B Admin · sign in',
  subheading: 'Use the email and password issued by your platform administrator.',
  sessionExpired: 'Session expired',
  failed: 'Sign-in failed',
  email: 'Email',
  password: 'Password',
  submitting: 'Signing in…',
  submit: 'Sign in',
  /**
   * The hint below the form. It used to name `pnpm --filter backend run
   * admin:create`, which exists only in this repository's checkout: a
   * scaffolded instance spells it `pnpm run admin:create`, a production image
   * `node dist/cli.js admin_users create`, and the person reading a sign-in
   * screen is usually not the one with a shell at all. So it names the two
   * routes that are true everywhere and links to the page that spells the
   * command for each setting.
   */
  noAccount: 'No account yet? Ask your platform administrator, or create one from the command line:',
  noAccountLink: 'see the Getting started guide',
  /**
   * Issue #193 — federated sign-in. `divider` is deliberately just "or": the
   * button carries the whole intent ("Continue with Google"), so a longer rule
   * label would repeat it, and "or" is what every sign-in screen a user has
   * already met puts there (Jakob's Law).
   */
  federatedGroupLabel: 'Other sign-in options',
  federatedDivider: 'or',
  federatedGoogle: 'Continue with Google',
  federatedMicrosoft: 'Continue with Microsoft',
  /**
   * Issue #1481 — the lines for a failed step the backend sent no sentence for
   * (`AuthProvider`'s `lastLoginReason`), which the kit used to word itself in
   * English it hard-coded.
   */
  signInFailedLine: 'Sign-in failed. Check your connection and try again.',
  verificationFailedLine: 'The code could not be checked. Check your connection and try again.',
  /** Issue #1481 — the second step (feature 042), moved here from the screen's JSX. */
  mfaTitle: 'Two-step verification',
  mfaDescription: 'Enter the 6-digit code from your authenticator app, or a recovery code.',
  mfaCodeLabel: 'Authentication code',
  mfaSubmit: 'Verify',
  mfaBack: 'Back to sign in',
} as const;

/**
 * Issue #813 — the line the sign-in screen shows for each code a refused
 * federated sign-in comes back with (`/login?error=<code>`). The backend sends
 * the code, never a sentence, because `?error=` is text anyone can put there
 * with a crafted link; the screen words it here and reads any other value as
 * {@link loginCopy}`.failed` (`federatedSignInErrorLine`). The contract's type
 * makes a code added to `federatedSignInErrorCodeSchema` a compile error here
 * until it has a line. The last four are customer-only refusals the admin
 * surface never produces; they still have a line, so no code goes unworded.
 */
export const federatedSignInErrorCopy = {
  unknown_provider: 'Unknown sign-in provider.',
  provider_unavailable: 'Sign-in with this provider is not available.',
  sign_in_cancelled: 'Sign-in was cancelled or failed.',
  sign_in_expired: 'This sign-in attempt has expired.',
  sign_in_failed: 'Sign-in failed. Please try again.',
  email_unverified: 'Your provider email is not verified.',
  no_matching_account: 'No account matches this provider. Please contact an administrator.',
  account_blocked: 'This account has been blocked. Please contact support.',
  mfa_setup_required:
    'Two-step verification is required for your account. Please contact a platform administrator to finish setup.',
  registration_disabled_in_channel: 'Sign-in failed. Please try again.',
  sales_channel_sign_in_required: 'Sign-in failed. Please try again.',
  sales_channel_not_permitted: 'Sign-in failed. Please try again.',
  account_link_required: 'Sign-in failed. Please try again.',
} as const satisfies Record<FederatedSignInErrorCode, string>;

/**
 * The line for a federated sign-in refusal: the wording of a code the screen
 * knows, or `loginCopy.failed` for anything else — never the value itself.
 */
export function federatedSignInErrorLine(code: string): string {
  return Object.hasOwn(federatedSignInErrorCopy, code)
    ? federatedSignInErrorCopy[code as FederatedSignInErrorCode]
    : loginCopy.failed;
}

/**
 * Where `noAccountLink` points: the published guide's section on creating an
 * administrator. The public site rather than an instance's own, because an
 * instance may build no documentation site at all (`--without docs`).
 */
export const ADMIN_ACCOUNT_HELP_URL =
  'https://docs.commerce.endora.software/getting-started#creating-an-administrator';

export const appBootstrapCopy = {
  loading: 'Loading...',
} as const;
