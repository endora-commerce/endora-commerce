'use client';

import {
  startTransition,
  useActionState,
  useEffect,
  useRef,
  useState,
  useTransition,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { JOIN_REQUEST_NOTE_MAX, sameTaxId } from '@endora-commerce/contracts';
import { CountryPicker } from '../../lib/dictionary/pickers/CountryPicker';
import type { Translator } from '../../lib/i18n/messages';
import { useTranslator } from '../../lib/i18n/translation-overrides';
// Type only: the read module reaches `next/headers`, which a client module may not import.
import type { RegistrationCustomFields } from '../../lib/api/custom-field-input';
import { CustomFieldInputs } from './CustomFieldInputs';

type Translate = Translator;
type MessageKey = Parameters<Translate>[0];
import { format } from '../../lib/i18n/format';
import {
  INITIAL_REGISTER_FORM_STATE,
  type RegisterCompanyField,
  type RegisterFormState,
  type RegisterFormValues,
  type RegisterLookupState,
} from '../../lib/auth/register-form-state';

/**
 * The business registration form (feature 173,
 * `specs/173-registration-registry-lookup/contracts/storefront-ux.md`).
 *
 * One `useActionState` action serves both buttons, so **without JavaScript**
 * "Fetch company data" (`intent=lookup`, `formNoValidate`) posts the form and
 * the page comes back pre-filled, every value but the password kept, nothing in
 * the URL. **With JavaScript** the lookup runs in a transition through
 * `lookupAction` and fills the company fields in place; registration submits
 * from `onSubmit` inside a transition, as `RoleEditorForm` does, so React does
 * not reset what was typed after a refusal.
 *
 * Which button an Enter means (research R-10, decided in the designer review
 * T060): an Enter in a field clicks the form's *default* button, the first
 * submit button in tree order. When the lookup is on, that is a visually hidden
 * "register" button, out of the tab order and the accessibility tree, placed
 * before "Fetch company data" — so an Enter registers, with or without
 * JavaScript, as on every other form (Jakob's Law), and a buyer without
 * JavaScript no longer loses the password to a lookup they did not ask for.
 * With JavaScript an Enter in the tax ID field fetches instead (its own key
 * handler); without it, that Enter registers and the browser's validation
 * points at the first empty field, and the visible button still fetches.
 *
 * Accessibility: the outcome region is mounted empty, `role="status"` with
 * `aria-live="polite"`, after the tax ID row, so its text is announced when it
 * arrives (WCAG 4.1.3); focus stays on the control that started the lookup; a
 * refused registration is announced in a `role="alert"` region that takes focus.
 * A filled field says so in text, not colour alone.
 *
 * Feature 175 — the custom fields open on `organization.register`
 * ({@link CustomFieldInputs}): the company's at the end of the company section,
 * the account owner's at the end of the personal one. They travel with the
 * form and come back in the state, as typed, with any refusal beside its field.
 */

/** No custom field open on registration — the form as it was before feature 175. */
const NO_CUSTOM_FIELDS: RegistrationCustomFields = { organization: [], customer: [] };

type CompanyValues = Pick<RegisterFormValues, 'organizationName' | 'taxId' | 'country' | RegisterCompanyField>;

const COMPANY_FIELDS: readonly RegisterCompanyField[] = ['organizationName', 'street', 'postalCode', 'city'];

function companyOf(values: RegisterFormValues): CompanyValues {
  return {
    organizationName: values.organizationName,
    taxId: values.taxId,
    country: values.country,
    street: values.street,
    postalCode: values.postalCode,
    city: values.city,
  };
}

/** The fields a found answer filled, as far as a returned state can tell. */
function filledOf(state: RegisterFormState): ReadonlySet<RegisterCompanyField> {
  const lookup = state.lookup;
  if (lookup?.status !== 'found' || lookup.noDetails || lookup.source === null) return new Set();
  return new Set(COMPANY_FIELDS.filter((field) => state.values[field] !== ''));
}

/** What the lookups made on this page wrote, and which company they wrote it about. */
interface RegistryFill {
  readonly taxId: string;
  readonly country: string;
  /** A field the buyer has edited since is no longer here. */
  readonly values: Partial<Record<RegisterCompanyField, string>>;
}

type CompanyIdentity = Pick<CompanyValues, 'taxId' | 'country'>;

/** Whether both name one company: separators, case and a `PL` prefix do not count (`sameTaxId`). */
const sameCompany = (a: CompanyIdentity, b: CompanyIdentity): boolean => a.country === b.country && sameTaxId(a.taxId, b.taxId);

export type RegisterLookupAction = (input: {
  taxId: string;
  country: string;
}) => Promise<{ lookup: RegisterLookupState; company: Partial<RegisterFormValues> | null }>;

export function RegisterForm({
  locale,
  lookupEnabled,
  action,
  lookupAction,
  initialState = INITIAL_REGISTER_FORM_STATE,
  termsVersion = '2025-01',
  customFields = NO_CUSTOM_FIELDS,
  joinRequestsOffered = false,
}: {
  locale: string;
  lookupEnabled: boolean;
  /**
   * `specs/191-membership-join-requests/` FR-044, FR-091 — the store lets a
   * registrant on a company's tax ID ask to join it: an optional note to that
   * company is offered. Absent, the form is the one it always was.
   */
  joinRequestsOffered?: boolean;
  action: (state: RegisterFormState, formData: FormData) => Promise<RegisterFormState>;
  lookupAction: RegisterLookupAction;
  initialState?: RegisterFormState;
  termsVersion?: string;
  /** Feature 175 — the custom fields open on registration; none by default. */
  customFields?: RegistrationCustomFields;
}): ReactNode {
  const t = useTranslator(locale);
  // Not `useFormStatus`: that would also read the registry lookup as the registration.
  const [state, formAction, registering] = useActionState(action, initialState);
  const [company, setCompany] = useState<CompanyValues>(() => companyOf(initialState.values));
  const [lookup, setLookup] = useState<RegisterLookupState | null>(initialState.lookup);
  const [filled, setFilled] = useState<ReadonlySet<RegisterCompanyField>>(() => filledOf(initialState));
  const [lookupPending, startLookup] = useTransition();
  /** The fields as they are now, for an answer that arrives after the buyer has typed on. */
  const latest = useRef(company);
  const registryFill = useRef<RegistryFill | null>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const seen = useRef(state);

  useEffect(() => {
    latest.current = company;
  }, [company]);

  // Every state after the first is an answer of the action: a lookup posted as
  // a form, or a refused registration. It re-seeds the company fields.
  useEffect(() => {
    if (seen.current === state) return;
    seen.current = state;
    setCompany(companyOf(state.values));
    setLookup(state.lookup);
    // A refusal returns the values as posted and cannot tell a typed one from a fetched one; this page can.
    if (!state.error) setFilled(filledOf(state));
    if (state.error) errorRef.current?.focus();
  }, [state]);

  const runLookup = (): void => {
    if (lookupPending) return;
    const asked = company;
    startLookup(async () => {
      const answer = await lookupAction({ taxId: asked.taxId, country: asked.country });
      const now = latest.current;
      // The buyer has moved on to another company: this answer is about the old one.
      if (now.country !== asked.country || (now.taxId !== asked.taxId && !sameTaxId(asked.taxId, now.taxId))) return;
      setLookup(answer.lookup);
      if (answer.company) {
        const { country = asked.country, ...found } = answer.company;
        // A field typed in while the answer was on its way keeps what was typed.
        const fills = COMPANY_FIELDS.filter((field) => found[field] !== undefined && now[field] === asked[field]);
        const values = Object.fromEntries(fills.map((field) => [field, found[field]])) as RegistryFill['values'];
        registryFill.current = { taxId: now.taxId, country, values: { ...registryFill.current?.values, ...values } };
        setCompany((current) => ({ ...current, ...values, country }));
        setFilled(new Set(fills));
      }
    });
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    // Only the visible button itself is a lookup: an Enter in a field arrives
    // with the hidden default "register" button as its submitter.
    if (lookupEnabled && submitter?.value === 'lookup') {
      runLookup();
      return;
    }
    if (registering) return;
    const data = new FormData(event.currentTarget);
    data.set('intent', 'register');
    startTransition(() => formAction(data));
  };

  const onTaxIdKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (!lookupEnabled || event.key !== 'Enter') return;
    event.preventDefault();
    runLookup();
  };

  /** A change of the number or the country makes the reference stale (the backend would ignore it anyway). */
  const setIdentity = (patch: Partial<CompanyIdentity>): void => {
    setCompany((current) => ({ ...current, ...patch }));
    setLookup(null);
    // Another company: what only the registry wrote about the old one goes, what the buyer typed stays.
    const fill = registryFill.current;
    if (!fill || sameCompany(fill, { ...company, ...patch })) return;
    registryFill.current = null;
    const written = COMPANY_FIELDS.filter((field) => fill.values[field] !== undefined);
    setCompany((current) => ({ ...current, ...Object.fromEntries(written.map((field) => [field, ''])) }));
    setFilled((current) => new Set([...current].filter((field) => !written.includes(field))));
  };

  const setField = (field: RegisterCompanyField, value: string): void => {
    setCompany((current) => ({ ...current, [field]: value }));
    if (registryFill.current) {
      const { [field]: _typedOver, ...values } = registryFill.current.values;
      registryFill.current = { ...registryFill.current, values };
    }
    if (filled.has(field)) setFilled((current) => new Set([...current].filter((f) => f !== field)));
  };

  const messages = lookupEnabled ? lookupMessages(t, lookup) : [];
  // Issue #3292 — a refused tax id is said under its input, which points at it.
  const taxIdError = state.fieldErrors?.['organization.taxId']?.message ?? null;
  const describedBy =
    [lookupEnabled ? 'org-tax-hint org-lookup-status' : null, taxIdError ? 'org-tax-error' : null].filter(Boolean).join(' ') ||
    undefined;

  const companyField = (field: RegisterCompanyField, id: string, labelKey: MessageKey, maxLength: number): ReactNode => (
    <div className="b2b-auth__field">
      <label htmlFor={id}>{t(labelKey)}</label>
      <input
        id={id}
        name={field}
        required
        maxLength={maxLength}
        placeholder=" "
        value={company[field]}
        onChange={(event) => setField(field, event.target.value)}
        aria-describedby={filled.has(field) ? `${id}-filled` : undefined}
      />
      {filled.has(field) ? (
        <span id={`${id}-filled`} className="b2b-auth__filled">
          {t('auth.register.lookup.filledMark')}
        </span>
      ) : null}
    </div>
  );

  return (
    <form action={formAction} onSubmit={onSubmit} className="b2b-auth__form">
      <div
        ref={errorRef}
        tabIndex={-1}
        role="alert"
        className={state.error ? 'b2b-auth__error' : undefined}
      >
        {state.error?.message ?? null}
      </div>
      {lookupEnabled ? (
        // The form's default button (research R-10, T060): an Enter in any field
        // clicks the first submit button in tree order, and this one registers.
        // Hidden from sight, the tab order and assistive technology — the
        // visible "Create account" below is the one a person operates.
        <button type="submit" name="intent" value="register" tabIndex={-1} aria-hidden="true" className="sr-only">
          {t('auth.common.createAccount')}
        </button>
      ) : null}
      <fieldset className="b2b-auth__form" style={{ border: 0, padding: 0 }}>
        <legend style={{ fontWeight: 600 }}>{t('auth.register.organizationLegend')}</legend>
        <div className="b2b-auth__field">
          <label htmlFor="addr-country">{t('auth.register.country')}</label>
          <CountryPicker
            id="addr-country"
            name="country"
            required
            value={company.country}
            onChange={(event) => setIdentity({ country: event.target.value })}
          />
        </div>
        <div className={lookupEnabled ? 'b2b-auth__lookup' : undefined}>
          <div className="b2b-auth__field">
            <label htmlFor="org-tax">{t('auth.register.taxId')}</label>
            <input
              id="org-tax"
              name="taxId"
              required
              minLength={8}
              maxLength={32}
              placeholder=" "
              autoComplete="off"
              inputMode="text"
              value={company.taxId}
              onChange={(event) => setIdentity({ taxId: event.target.value })}
              onKeyDown={onTaxIdKeyDown}
              aria-describedby={describedBy}
              aria-invalid={(lookupEnabled && lookup?.status === 'invalid_tax_id') || taxIdError !== null || undefined}
            />
            {taxIdError ? (
              <p id="org-tax-error" className="b2b-auth__field-error m-0">
                {taxIdError}
              </p>
            ) : null}
          </div>
          {lookupEnabled ? (
            <button
              type="submit"
              name="intent"
              value="lookup"
              formNoValidate
              className="b2b-auth__secondary"
              aria-disabled={lookupPending || undefined}
              aria-busy={lookupPending || undefined}
              onClick={(event) => {
                if (lookupPending) event.preventDefault();
              }}
            >
              {lookupPending ? <Spinner /> : null}
              {lookupPending ? t('auth.register.lookup.loading') : t('auth.register.lookup.button')}
            </button>
          ) : null}
        </div>
        {lookupEnabled ? (
          // One block, so the hint sits closer to the tax ID than the next field
          // does (Law of Proximity) and the empty status region adds no gap. The
          // region is never `display: none` — a live region that is not rendered
          // when its text arrives is not reliably announced (WCAG 4.1.3).
          <div className="b2b-auth__lookup-help">
            <p id="org-tax-hint" className="b2b-auth__hint m-0">
              {t('auth.register.lookup.hint')}
            </p>
            <div id="org-lookup-status" role="status" aria-live="polite" className="b2b-auth__lookup-status">
              {messages.map((message) => (
                <p key={message} className="m-0">
                  {message}
                </p>
              ))}
            </div>
          </div>
        ) : null}
        {companyField('organizationName', 'org-name', 'auth.register.legalName', 255)}
        {companyField('street', 'addr-street', 'auth.register.street', 255)}
        <div className="b2b-auth__row">
          {companyField('postalCode', 'addr-postal', 'checkout.address.postalCode', 20)}
          {companyField('city', 'addr-city', 'checkout.address.city', 120)}
        </div>
        <input type="hidden" name="registryLookupId" value={lookup?.lookupId ?? ''} />
        <CustomFieldInputs
          group="organization"
          errorPrefix="organization"
          legend={t('auth.register.customFields.organizationLegend')}
          fields={customFields.organization}
          values={state.customFields?.organization ?? {}}
          errors={state.fieldErrors ?? {}}
          t={t}
        />
      </fieldset>
      <fieldset className="b2b-auth__form" style={{ border: 0, padding: 0 }}>
        <legend style={{ fontWeight: 600 }}>{t('auth.register.ownerLegend')}</legend>
        <div className="b2b-auth__row">
          <div className="b2b-auth__field">
            <label htmlFor="user-first">{t('auth.field.firstName')}</label>
            <input
              id="user-first"
              name="firstName"
              required
              maxLength={120}
              placeholder=" "
              defaultValue={state.values.firstName}
            />
          </div>
          <div className="b2b-auth__field">
            <label htmlFor="user-last">{t('auth.field.lastName')}</label>
            <input
              id="user-last"
              name="lastName"
              required
              maxLength={120}
              placeholder=" "
              defaultValue={state.values.lastName}
            />
          </div>
        </div>
        <div className="b2b-auth__field">
          <label htmlFor="user-email">{t('auth.field.email')}</label>
          <input
            id="user-email"
            name="email"
            type="email"
            required
            placeholder=" "
            defaultValue={state.values.email}
          />
        </div>
        <div className="b2b-auth__field">
          <label htmlFor="user-password">{t('auth.field.newPasswordMin')}</label>
          {/* Never seeded: the password is not part of the form state. */}
          <input
            id="user-password"
            name="password"
            type="password"
            required
            minLength={12}
            maxLength={256}
            placeholder=" "
            autoComplete="new-password"
          />
        </div>
        <CustomFieldInputs
          group="customer"
          errorPrefix="firstUser"
          legend={t('auth.register.customFields.customerLegend')}
          fields={customFields.customer}
          values={state.customFields?.customer ?? {}}
          errors={state.fieldErrors ?? {}}
          t={t}
        />
      </fieldset>
      {joinRequestsOffered ? (
        <div className="b2b-auth__field">
          <label htmlFor="join-request-note">{t('auth.register.joinRequestNote.label')}</label>
          <textarea
            id="join-request-note"
            name="joinRequestNote"
            rows={3}
            maxLength={JOIN_REQUEST_NOTE_MAX}
            aria-describedby="join-request-note-hint"
            defaultValue={state.values.joinRequestNote}
          />
          <p id="join-request-note-hint" className="mt-1 mb-0 text-[13px] text-muted">
            {t('auth.register.joinRequestNote.hint')}
          </p>
        </div>
      ) : null}
      <input type="hidden" name="acceptedTermsVersion" value={termsVersion} />
      <div className="b2b-auth__actions">
        <button
          type="submit"
          name="intent"
          value="register"
          disabled={registering}
          aria-busy={registering || undefined}
          aria-live="polite"
        >
          {registering ? <Spinner /> : null}
          {t(registering ? 'auth.common.creatingAccount' : 'auth.common.createAccount')}
        </button>
      </div>
    </form>
  );
}

/** The sentences the status region shows for one lookup outcome. */
const SOURCE_KEYS = {
  gus: 'auth.register.lookup.source.gus',
  mf: 'auth.register.lookup.source.mf',
  vies: 'auth.register.lookup.source.vies',
} as const satisfies Record<'gus' | 'mf' | 'vies', MessageKey>;

export function lookupMessages(t: Translate, lookup: RegisterLookupState | null): string[] {
  if (!lookup) return [];
  switch (lookup.status) {
    case 'found': {
      if (lookup.source === null) return [];
      if (lookup.noDetails) return [t('auth.register.lookup.noDetails')];
      const lines = [
        format(t('auth.register.lookup.found'), { source: t(SOURCE_KEYS[lookup.source]) }),
      ];
      const vat: MessageKey =
        lookup.vatStatus === 'active'
          ? 'auth.register.lookup.vat.active'
          : lookup.vatStatus === 'exempt'
            ? 'auth.register.lookup.vat.exempt'
            : lookup.vatStatus === 'not_registered'
              ? 'auth.register.lookup.vat.notRegistered'
              : 'auth.register.lookup.vat.unknown';
      lines.push(t(vat));
      if (lookup.activityStatus === 'ceased') lines.push(t('auth.register.lookup.ceased'));
      return lines;
    }
    case 'not_found':
      return [t('auth.register.lookup.notFound')];
    case 'unavailable':
      return [t('auth.register.lookup.unavailable')];
    case 'invalid_tax_id':
      return [t('auth.register.lookup.invalidTaxId')];
    case 'unsupported_country':
      return [t('auth.register.lookup.unsupportedCountry')];
    case 'rate_limited':
      return [t('auth.register.lookup.rateLimited')];
  }
}

function Spinner(): ReactNode {
  return (
    <svg
      className="b2b-spin"
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.2}
      strokeLinecap="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M12 3a9 9 0 1 0 9 9" />
    </svg>
  );
}
