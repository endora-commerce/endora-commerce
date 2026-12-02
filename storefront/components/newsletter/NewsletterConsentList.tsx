import type { ReactNode } from 'react';
import type { PublicNewsletterConsent } from '@endora-commerce/contracts';
import type { InlineRichText } from '@endora-commerce/page-builder-core';
import { InlineRich } from '@endora-commerce/cms-components/components/InlineRich';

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

/**
 * `specs/194-newsletter-consents/` FR-019 — the newsletter's consent definitions as checkboxes, one per
 * definition, labelled with its text (links kept), each posting its code under `name`.
 *
 * `required` decides how a required definition is marked: `'browser'` makes it `required` to the
 * browser (the account page and the reusable form, where the newsletter is the whole submission);
 * `'data'` only marks it `data-required` (registration, where the newsletter must never block the
 * account — a client guard checks it there). A code in `missing` is shown invalid with `errorText`.
 */
export function NewsletterConsentList({
  consents,
  name,
  required,
  idPrefix,
  missing = [],
  errorText,
  className,
}: {
  consents: readonly PublicNewsletterConsent[];
  name: string;
  required: 'browser' | 'data';
  idPrefix: string;
  missing?: readonly string[];
  errorText?: string;
  className?: string;
}): ReactNode {
  if (consents.length === 0) return null;
  return (
    <div className={className ?? 'newsletter-consents flex flex-col gap-2'}>
      {consents.map((consent, index) => {
        const id = `${idPrefix}-${index}`;
        const invalid = missing.includes(consent.code);
        const marks = consent.required ? (required === 'browser' ? { required: true, 'aria-required': true as const } : { 'data-required': 'true' }) : {};
        return (
          <div key={consent.code} className="newsletter-consent">
            <label htmlFor={id} style={{ display: 'flex', alignItems: 'flex-start', gap: '0.5rem' }}>
              <input
                id={id}
                type="checkbox"
                name={name}
                value={consent.code}
                style={{ marginTop: '0.25rem' }}
                {...marks}
                {...(invalid ? { 'aria-invalid': true as const, 'aria-describedby': `${id}-error` } : {})}
              />
              <span className="newsletter-consent__text">
                <InlineRich value={consent.text as InlineRichText} />
              </span>
            </label>
            {invalid && errorText ? (
              <p id={`${id}-error`} className="newsletter-consent__error text-sm text-destructive">
                {errorText}
              </p>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
