import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { newsletterTokenSecretFrom } from './newsletter-token-secret.js';

/**
 * The key newsletter links are signed with — `NEWSLETTER_TOKEN_SECRET`, and,
 * outside production only, the session key when it has none. A production
 * process signs with its own key and nothing else: the boot refuses one that
 * is unset (`../kernel/production-secrets.ts`), and this answers `''` rather
 * than the session key, so rotating that key never invalidates a link.
 *
 * **Empty is absent.** Compose's `${NEWSLETTER_TOKEN_SECRET}` hands the process
 * an empty string for an `.env` that leaves the line blank, and the chain was
 * written with `??`, which keeps `''`. The newsletter token helper refuses an
 * empty key, so the backend exited 1 inside `buildServer` on exactly the
 * configuration every example described as "leave it empty and the session key
 * is used". `resolveSessionCookieSecret` in the backend states the same rule for
 * the session key.
 *
 * The second half holds `composeApp` to this function, so the registration
 * cannot drift back to an inline chain.
 */
describe('newsletterTokenSecret', () => {
  it('uses NEWSLETTER_TOKEN_SECRET when it has a value', () => {
    expect(newsletterTokenSecretFrom('n', 's', false)).toBe('n');
    expect(newsletterTokenSecretFrom('n', 's', true)).toBe('n');
  });

  it('never falls back to the session key in production', () => {
    expect(newsletterTokenSecretFrom(undefined, 's', true)).toBe('');
    expect(newsletterTokenSecretFrom('', 's', true)).toBe('');
  });

  it('falls back to SESSION_COOKIE_SECRET outside production when NEWSLETTER_TOKEN_SECRET is unset', () => {
    expect(newsletterTokenSecretFrom(undefined, 's', false)).toBe('s');
  });

  it('falls back to SESSION_COOKIE_SECRET outside production when NEWSLETTER_TOKEN_SECRET is empty', () => {
    expect(newsletterTokenSecretFrom('', 's', false)).toBe('s');
  });

  it('answers empty only when neither has a value, inventing no key', () => {
    expect(newsletterTokenSecretFrom('', '', false)).toBe('');
    expect(newsletterTokenSecretFrom(undefined, undefined, false)).toBe('');
  });

  it('is what composeApp registers, reading both as process.env[NAME]', () => {
    const source = readFileSync(
      fileURLToPath(new URL('./compose-app.ts', import.meta.url)),
      'utf8',
    );
    expect(source).toMatch(
      /newsletterTokenSecret: newsletterTokenSecretFrom\(\s*process\.env\['NEWSLETTER_TOKEN_SECRET'\],\s*process\.env\['SESSION_COOKIE_SECRET'\],\s*process\.env\['NODE_ENV'\] === 'production',\s*\)/,
    );
  });
});
