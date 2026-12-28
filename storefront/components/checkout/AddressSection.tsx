'use client';

import { useState } from 'react';
import { BillingTaxIdInput } from './BillingTaxIdInput';
import type { AddressSummary } from '../../lib/api/organization';
import { PayerBillingSection, useCheckoutPayer } from './CheckoutPayer';
import { useTranslator } from '../../lib/i18n/translation-overrides';

/**
 * Checkout address section (feature 036, US2). Per address kind the buyer can
 * either pick a saved address or enter a new one (persisted to the org address
 * book by the server action). A "Billing same as shipping" toggle hides the
 * billing inputs and reuses the shipping address.
 *
 * Field-name contract consumed by the checkout server action:
 *   - saved shipping → `deliveryAddressId`; new shipping → `delivery_*` inputs
 *   - saved billing  → `billingAddressId`;  new billing  → `billing_*` inputs
 *   - `billingSameAsShipping` checkbox (when checked, billing inputs omitted)
 * The action treats an empty/absent id as "create from the `*_` inputs".
 */
export interface CountryOption {
  code: string;
  label: string;
}

export interface AddressSectionProps {
  deliveryAddresses: AddressSummary[];
  billingAddresses: AddressSummary[];
  /** Active storefront locale; resolves the PL/EN copy. */
  locale: string;
  /** Valid, active countries for the address country picker. */
  countries: CountryOption[];
  /** Feature 039 — resolved default shipping address to pre-select, if any. */
  preferredShippingAddressId?: string | null;
  /** Feature 039 — resolved default billing address to pre-select, if any. */
  preferredBillingAddressId?: string | null;
  /** Organization name used as the default billing company (overridable). */
  organizationName?: string | null;
  /** Organization tax-id (NIP) used as the default billing tax-id (overridable). */
  organizationTaxId?: string | null;
  /**
   * Issue #759 — the buyer's Organization is a personal (B2C) one. It is not a
   * company, so its name and its placeholder tax id are never offered as
   * company data: the buyer opts in with the company-invoice checkbox instead.
   */
  personalOrganization?: boolean;
  /** Whether the company-invoice checkbox starts checked (personal Organization only). */
  initialCompanyInvoice?: boolean;
  /**
   * Issue #3642 — choices kept after a refused order. Whether "billing same as shipping" starts
   * ticked (`undefined`: ticked unless a billing default is resolved), the invoice company name
   * and tax ID to start with (`undefined`: the Organization's), and the payer's billing address.
   */
  initialBillingSame?: boolean | undefined;
  initialBillingCompanyName?: string | undefined;
  initialBillingTaxId?: string | undefined;
  preferredPayerBillingAddressId?: string | null;
}

function defaultAddressId(
  addresses: AddressSummary[],
  preferredId: string | null | undefined,
): string | undefined {
  if (preferredId && addresses.some((a) => a.id === preferredId)) return preferredId;
  return addresses[0]?.id;
}

function label(a: AddressSummary): string {
  return `${a.recipientName} — ${a.street}, ${a.postalCode} ${a.city}, ${a.country}`;
}

// Shared Tailwind styling for the checkout form controls, matching the rest of
// the storefront (border-line / surface tokens, brand focus ring).
const FIELD_CLASS =
  'h-[40px] w-full rounded-sm border border-line bg-surface px-[12px] text-[14px] text-fg outline-none transition-[border-color,box-shadow] duration-150 hover:border-line-strong focus:border-[color:var(--brand-600)] focus:shadow-[0_0_0_3px_rgba(37,99,235,0.16)]';
const SELECT_CLASS = 'industria-select h-[40px] w-full pr-[32px] text-[14px] text-fg';

function NewAddressFields({
  prefix,
  required,
  locale,
  countries,
}: {
  prefix: string;
  required: boolean;
  locale: string;
  countries: CountryOption[];
}): React.ReactNode {
  const t = useTranslator(locale);
  return (
    <div className="b2b-auth__form" style={{ border: 0, padding: 0 }}>
      <input
        name={`${prefix}_recipientName`}
        placeholder={t('checkout.address.recipientName')}
        required={required}
        className={FIELD_CLASS}
      />
      <input
        name={`${prefix}_street`}
        placeholder={t('checkout.address.street')}
        required={required}
        className={FIELD_CLASS}
      />
      <input
        name={`${prefix}_postalCode`}
        placeholder={t('checkout.address.postalCode')}
        required={required}
        className={FIELD_CLASS}
      />
      <input
        name={`${prefix}_city`}
        placeholder={t('checkout.address.city')}
        required={required}
        className={FIELD_CLASS}
      />
      <select
        name={`${prefix}_country`}
        required={required}
        defaultValue=""
        aria-label={t('account.addresses.add.country')}
        className={SELECT_CLASS}
      >
        <option value="" disabled>
          {t('checkout.address.country')}
        </option>
        {countries.map((c) => (
          <option key={c.code} value={c.code}>
            {c.label}
          </option>
        ))}
      </select>
      <input
        name={`${prefix}_phone`}
        placeholder={t('checkout.address.phone')}
        inputMode="tel"
        autoComplete="tel"
        className={FIELD_CLASS}
      />
    </div>
  );
}

export function AddressSection({
  deliveryAddresses,
  billingAddresses,
  locale,
  countries,
  preferredShippingAddressId,
  preferredBillingAddressId,
  organizationName,
  organizationTaxId,
  personalOrganization = false,
  initialCompanyInvoice = false,
  initialBillingSame,
  initialBillingCompanyName,
  initialBillingTaxId,
  preferredPayerBillingAddressId = null,
}: AddressSectionProps): React.ReactNode {
  const t = useTranslator(locale);
  // `specs/182-related-payers/` FR-061 — with a payer chosen at checkout, billing is the
  // payer's: its company data read-only and one of its allowed billing addresses.
  const payer = useCheckoutPayer();
  const [companyInvoice, setCompanyInvoice] = useState(initialCompanyInvoice);
  const [shippingMode, setShippingMode] = useState<'saved' | 'new'>(
    deliveryAddresses.length > 0 ? 'saved' : 'new',
  );
  // When a distinct billing default is resolved, surface the billing block so
  // the default actually applies (otherwise keep the "same as shipping" default).
  const [billingSame, setBillingSame] = useState(initialBillingSame ?? !preferredBillingAddressId);
  const [billingMode, setBillingMode] = useState<'saved' | 'new'>(
    billingAddresses.length > 0 ? 'saved' : 'new',
  );
  const deliveryDefaultId = defaultAddressId(deliveryAddresses, preferredShippingAddressId);
  const billingDefaultId = defaultAddressId(billingAddresses, preferredBillingAddressId);

  return (
    <>
      <fieldset className="b2b-auth__form" style={{ border: 0, padding: 0 }}>
        <legend style={{ fontWeight: 600 }}>{t('checkout.address.shippingTitle')}</legend>
        {deliveryAddresses.length > 0 ? (
          <label>
            <input
              type="radio"
              name="shippingMode"
              checked={shippingMode === 'saved'}
              onChange={() => setShippingMode('saved')}
            />{' '}
            {t('checkout.address.useSaved')}
          </label>
        ) : null}
        <label>
          <input
            type="radio"
            name="shippingMode"
            checked={shippingMode === 'new'}
            onChange={() => setShippingMode('new')}
          />{' '}
          {t('checkout.address.enterNew')}
        </label>

        {shippingMode === 'saved' && deliveryAddresses.length > 0 ? (
          <select name="deliveryAddressId" defaultValue={deliveryDefaultId} className={SELECT_CLASS}>
            {deliveryAddresses.map((a) => (
              <option key={a.id} value={a.id} data-phone={a.phone ?? ''}>
                {label(a)}
              </option>
            ))}
          </select>
        ) : (
          <NewAddressFields
            prefix="delivery"
            required={shippingMode === 'new'}
            locale={locale}
            countries={countries}
          />
        )}
      </fieldset>

      {payer ? (
        <PayerBillingSection payer={payer} locale={locale} preferredAddressId={preferredPayerBillingAddressId} />
      ) : personalOrganization ? (
        <>
          {/* Issue #759 (owner ruling of 2026-11-05) — a personal Organization
              is billed to the person. Company data is opt-in, starts empty and
              is validated as at company registration (name + NIP of 8–32). */}
          <label style={{ display: 'block', margin: 'var(--b2b-spacing, 12px) 0' }}>
            <input
              type="checkbox"
              name="companyInvoice"
              checked={companyInvoice}
              onChange={(e) => setCompanyInvoice(e.target.checked)}
            />{' '}
            {t('checkout.address.companyInvoice')}
          </label>
          {companyInvoice ? (
            <fieldset className="b2b-auth__form" style={{ border: 0, padding: 0 }}>
              <legend style={{ fontWeight: 600 }}>
                {t('checkout.address.billingCompanyTitle')}
              </legend>
              <p className="b2b-auth__hint" style={{ margin: 0 }}>
                {t('checkout.address.companyInvoiceHint')}
              </p>
              <input
                name="billingCompanyName"
                placeholder={t('checkout.address.companyName')}
                aria-label={t('checkout.address.companyName')}
                required
                maxLength={255}
                autoComplete="organization"
                defaultValue={initialBillingCompanyName ?? ''}
                className={FIELD_CLASS}
              />
              <BillingTaxIdInput
                deliveryAddresses={deliveryAddresses}
                billingAddresses={billingAddresses}
                message={t('checkout.address.taxIdChecksum')}
                placeholder={t('checkout.address.taxId')}
                aria-label={t('checkout.address.taxId')}
                required
                minLength={8}
                maxLength={32}
                defaultValue={initialBillingTaxId ?? ''}
                className={FIELD_CLASS}
              />
            </fieldset>
          ) : null}
        </>
      ) : (
        /* Billing company details — defaults to the buyer's organization name +
           NIP; either may be overridden for this order only. Always visible so
           the override is reachable even when billing == shipping. */
        <fieldset className="b2b-auth__form" style={{ border: 0, padding: 0 }}>
          <legend style={{ fontWeight: 600 }}>
            {t('checkout.address.billingCompanyTitle')}
          </legend>
          <p className="b2b-auth__hint" style={{ margin: 0 }}>
            {t('checkout.address.billingCompanyHint')}
          </p>
          <input
            name="billingCompanyName"
            placeholder={t('checkout.address.companyName')}
            defaultValue={initialBillingCompanyName ?? organizationName ?? ''}
            maxLength={255}
            className={FIELD_CLASS}
          />
          <BillingTaxIdInput
            organizationTaxId={organizationTaxId}
            deliveryAddresses={deliveryAddresses}
            billingAddresses={billingAddresses}
            message={t('checkout.address.taxIdChecksum')}
            placeholder={t('checkout.address.taxId')}
            defaultValue={initialBillingTaxId ?? organizationTaxId ?? ''}
            maxLength={32}
            className={FIELD_CLASS}
          />
        </fieldset>
      )}

      {payer ? null : (
      <label style={{ display: 'block', margin: 'var(--b2b-spacing, 12px) 0' }}>
        <input
          type="checkbox"
          name="billingSameAsShipping"
          checked={billingSame}
          onChange={(e) => setBillingSame(e.target.checked)}
        />{' '}
        {t('checkout.address.sameAsShipping')}
      </label>
      )}

      {!payer && !billingSame ? (
        <fieldset className="b2b-auth__form" style={{ border: 0, padding: 0 }}>
          <legend style={{ fontWeight: 600 }}>{t('checkout.address.billingTitle')}</legend>
          {billingAddresses.length > 0 ? (
            <label>
              <input
                type="radio"
                name="billingMode"
                checked={billingMode === 'saved'}
                onChange={() => setBillingMode('saved')}
              />{' '}
              {t('checkout.address.useSaved')}
            </label>
          ) : null}
          <label>
            <input
              type="radio"
              name="billingMode"
              checked={billingMode === 'new'}
              onChange={() => setBillingMode('new')}
            />{' '}
            {t('checkout.address.enterNew')}
          </label>

          {billingMode === 'saved' && billingAddresses.length > 0 ? (
            <select name="billingAddressId" defaultValue={billingDefaultId} className={SELECT_CLASS}>
              {billingAddresses.map((a) => (
                <option key={a.id} value={a.id}>
                  {label(a)}
                </option>
              ))}
            </select>
          ) : (
            <NewAddressFields
              prefix="billing"
              required={!billingSame && billingMode === 'new'}
              locale={locale}
              countries={countries}
            />
          )}
        </fieldset>
      ) : null}
    </>
  );
}
