'use client';

import type { ReactNode } from 'react';
import type { PublicNewsletterConsent } from '@endora-commerce/contracts';
import type { InlineRichText } from '@endora-commerce/page-builder-core';
import { InlineRich } from '@endora-commerce/cms-components/components/InlineRich';

/**
 * `specs/196-newsletter-consents/` FR-019 — the newsletter's consent definitions as checkboxes, one per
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
                {/* The visible marker of every other required field (WCAG 3.3.2); the input's
                    `required` says it to assistive technology. Not where the form goes through
                    without the newsletter (`'data'`). */}
                {consent.required && required === 'browser' ? <span aria-hidden="true"> *</span> : null}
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
