/** A consent definition's code, as the surfaces post it and the backend reads it. */
export const NEWSLETTER_CONSENT_CODE_RE = /^[a-z][a-z0-9_]{0,63}$/;

/** The most consent codes one submission carries (the request schema reads at most 32). */
export const NEWSLETTER_CONSENTS_MAX = 32;

/** Valid consent codes, in the order given, de-duplicated, at most 32. */
export function newsletterConsentCodes(values: readonly unknown[]): string[] {
  return [
    ...new Set(values.filter((value): value is string => typeof value === 'string' && NEWSLETTER_CONSENT_CODE_RE.test(value))),
  ].slice(0, NEWSLETTER_CONSENTS_MAX);
}
