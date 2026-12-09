/**
 * The key newsletter confirmation and unsubscribe links are signed with.
 *
 * `NEWSLETTER_TOKEN_SECRET`. Outside production, absent that, the session key —
 * the platform declaration's own sentence (`../env/index.ts`) — so development
 * and test keep composing with no newsletter key of their own. **In production
 * there is no fallback**: the answer is the newsletter key or `''`, and the boot
 * refuses an unset one before anything reads it
 * (`../kernel/production-secrets.ts`). Signing with the session key coupled the
 * two: rotating it invalidated every confirmation and unsubscribe link still
 * waiting in an inbox.
 *
 * **An empty value is absent**, the rule `resolveSessionCookieSecret` states for
 * the session key. Compose's `${NEWSLETTER_TOKEN_SECRET}` hands the process an
 * empty string for an `.env` that leaves the line blank, and the inline chain
 * this replaced used `??`, which keeps `''`: the newsletter token helper refuses
 * an empty key, so the backend exited 1 inside `buildServer` on exactly the
 * configuration every example described as "leave it empty and the session key
 * is used". The answer is `''` only when no key applies; no key is invented.
 *
 * It takes the values rather than an environment, so `composeApp` keeps reading
 * each as `process.env['NAME']` — the form `check:env-inputs` sees.
 */
export function newsletterTokenSecretFrom(
  newsletterTokenSecret: string | undefined,
  sessionCookieSecret: string | undefined,
  production: boolean,
): string {
  if (newsletterTokenSecret !== undefined && newsletterTokenSecret !== '') {
    return newsletterTokenSecret;
  }
  if (production) return '';
  return sessionCookieSecret ?? '';
}
