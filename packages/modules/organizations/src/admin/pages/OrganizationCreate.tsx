import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ORGANIZATION_FIELD_SET,
  ORGANIZATION_FORMS,
  taxIdProblem,
  type OrganizationSalesChannelOption,
} from '@endora-commerce/contracts';
import { ApiError, useAuth } from '@endora-commerce/admin-kit/lib';
import {
  CustomFieldValuesPanel,
  DeclaredFormNotices,
  DeclaredFormProvider,
  DeclaredFormSection,
  OrganizationPicker,
  customFieldErrorsOf,
  useDeclaredForm,
} from '@endora-commerce/admin-kit/components';
import {
  Alert,
  AlertDescription,
  Button,
  Card,
  CardContent,
  FormField,
  HelpTip,
  Input,
  Label,
  PageHeader,
  Select,
} from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { organizationSalesChannelsClient } from '../api/sales-channels.js';
import { SalesChannelChecklist } from '../components/SalesChannelChecklist.js';
import { DeclaredFieldError, describedBy } from '../components/declared-field-notes.js';

/**
 * *New organization* — an operator creates a customer Organization and chooses
 * the stores its members may use (feature 154, US5;
 * `specs/154-sales-channel-access/contracts/admin-api-and-ui.md` §3).
 *
 * The fields are self-registration's organization part — name, tax id and the
 * registered address — plus the status an operator may start it in and its
 * sales channels. *Sales channels* pre-selects the system-default channel,
 * which is what every other creation path without a store assigns; the form
 * cannot be submitted with none, because an Organization with no channel may
 * shop nowhere. On success it opens the new Organization, where members are
 * invited.
 *
 * Feature 175 (FR-018, FR-039) — the Organization's custom fields are part of
 * the form: the shared panel, embedded, its bag sent as `customFieldValues` in
 * the create and a refusal said at the field it names. Its definitions are
 * `custom_fields:read`'s, so without that code the panel is not shown and the
 * create carries no values, as before.
 *
 * `specs/193-admin-form-extensions/` WP-E1 — the form is the declared form
 * `organization.create` (`ORGANIZATION_FORMS.create`): its fields render
 * through the admin kit's `DeclaredFormSection`, so a module may add a slot
 * field at an anchor and a deployment or an operator may relabel, move, hide
 * or lock what the field set invites. Each field keeps its own markup (`field`
 * renderers), so with no override and no slot the form is the form it was. The
 * slot values travel in the create's one request as `extensions`. The custom
 * fields stay their own panel: they are operator-defined fields, not the field
 * set's (D0).
 *
 * The inputs keep their native constraints (`required`, `pattern`, …), and the form is
 * `noValidate`: a refused one is said under its field in the operator's language, not in the
 * browser's bubble. A refusal of the server is said above the form, which takes focus, so it is
 * never off screen; a tax ID already in use leads to the organizations list searched for it.
 */

/** The panel's starting bag: a new Organization has none. */
const EMPTY_VALUES: Record<string, unknown> = {};

/** The inputs whose native constraints this form words itself, by element id. */
const CHECKED_INPUTS = [
  'org-new-name',
  'org-new-tax-id',
  'org-new-street',
  'org-new-postal-code',
  'org-new-city',
  'org-new-country',
] as const;
type CheckedInput = (typeof CHECKED_INPUTS)[number];
type InputErrors = Partial<Record<CheckedInput, string>>;

const isCheckedInput = (id: string): id is CheckedInput => (CHECKED_INPUTS as readonly string[]).includes(id);

const STATUSES = ['active', 'pending_verification'] as const;

/**
 * The role whose reach is a subset of the installation — the backend's own rule
 * (`services/admin-tenant-scope.ts`). Naming a parent is parentage, the tenancy
 * graph, so it is an unscoped administrator's alone (D-260); the route refuses
 * anybody else with 403, and the form does not offer it to them
 * (`specs/177-tax-id-scope/` FR-018).
 */
const SCOPED_ROLE_CODE = 'sales_representative';
type Status = (typeof STATUSES)[number];

/** The declared form's values: the field set's keys, in the shapes the create sends. */
type CreateValues = {
  name: string;
  taxId: string;
  parentId: string | null;
  registeredAddress: { street: string; postalCode: string; city: string; country: string };
  status: Status;
  salesChannelIds: string[];
};

const INITIAL_VALUES: CreateValues = {
  name: '',
  taxId: '',
  parentId: null,
  registeredAddress: { street: '', postalCode: '', city: '', country: '' },
  status: 'active',
  salesChannelIds: [],
};

export function OrganizationCreate(): ReactNode {
  const t = useTranslation('organizations');
  const navigate = useNavigate();
  const [values, setValues] = useState<CreateValues>(INITIAL_VALUES);
  const { name, taxId, parentId, registeredAddress: address, status, salesChannelIds: channels } = values;
  const canNameParent = (useAuth().me?.role?.code ?? SCOPED_ROLE_CODE) !== SCOPED_ROLE_CODE;
  const [options, setOptions] = useState<OrganizationSalesChannelOption[] | null>(null);
  const [optionsError, setOptionsError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The tax ID the server refused as already in use, for the link to its organization. */
  const [takenTaxId, setTakenTaxId] = useState<string | null>(null);
  const [inputErrors, setInputErrors] = useState<InputErrors>({});
  const errorRef = useRef<HTMLDivElement>(null);
  const { hasPermission } = useAuth();
  const [customFieldValues, setCustomFieldValues] = useState<Record<string, unknown>>({});
  const [customFieldErrors, setCustomFieldErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    let cancelled = false;
    setOptionsError(false);
    organizationSalesChannelsClient
      .options()
      .then((res) => {
        if (cancelled) return;
        setOptions(res.data);
        setValues((current) => ({ ...current, salesChannelIds: res.data.filter((o) => o.systemDefault).map((o) => o.id) }));
      })
      .catch(() => {
        if (!cancelled) setOptionsError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  // The refusal is above the form and its Save below it: focus brings it on screen.
  useEffect(() => {
    if (error !== null) errorRef.current?.focus();
  }, [error]);

  const noChannel = options !== null && channels.length === 0;
  const cannotSubmit = saving || options === null || noChannel;

  /**
   * The native constraints of every control in the form, in document order: this form's own
   * inputs get a sentence under the field and the first refused one takes focus. A control
   * that is another component's (a custom field) has no place for a sentence of ours, so the
   * refusal above the form names it, never the browser's bubble in the browser's language.
   * The tax ID is measured as the server reads it, without spaces, dots and dashes.
   */
  const checkInputs = (form: HTMLFormElement): boolean => {
    const found: InputErrors = {};
    let first: HTMLInputElement | null = null;
    for (const element of Array.from(form.elements)) {
      const input = element as HTMLInputElement;
      if (!input.willValidate) continue;
      if (!isCheckedInput(input.id)) {
        if (!input.validity.valid) first ??= input;
        continue;
      }
      const text = input.value.trim();
      if (text === '') found[input.id] = t('create.error.required');
      else if (input.id === 'org-new-tax-id' && text.replace(/[\s.-]+/g, '').length < input.minLength) found[input.id] = t('create.error.taxIdLength');
      // Issue #3292 — the backend's own rule, read by the country typed in the same form. Not for a
      // branch: it may share its parent's stored id, which this form does not hold, so the server
      // decides and its refusal lands on this field (review of #3335).
      else if (input.id === 'org-new-tax-id' && !parentId && taxIdProblem({ taxId: text, country: address.country }) !== null) found[input.id] = t('taxId.error.checksum');
      else if (input.id === 'org-new-country' && input.validity.patternMismatch) found[input.id] = t('create.error.country');
      else continue;
      first ??= input;
    }
    setInputErrors(found);
    if (first === null) return true;
    if (isCheckedInput(first.id)) first.focus();
    else setError(t('create.error.customField', { field: first.labels?.[0]?.textContent?.replace(/\s*\*\s*$/, '').trim() || first.name }));
    return false;
  };
  const clearInputError = (id: CheckedInput): void => setInputErrors(({ [id]: _cleared, ...rest }) => rest);

  const submit = async (e: FormEvent<HTMLFormElement>): Promise<void> => {
    e.preventDefault();
    if (cannotSubmit) return;
    // A previous attempt's page error is not this one's.
    setError(null);
    setTakenTaxId(null);
    if (!checkInputs(e.currentTarget)) return;
    // The deployment's tightened rules, before the round trip; the server holds
    // the same ones whatever the form showed (FR-062).
    if (!declared.validate()) return;
    setSaving(true);
    setCustomFieldErrors({});
    // A field the declared form does not submit — hidden, or read-only — is
    // left out, so the create stores the field's default (`field-slots.md` §3).
    const { core, extensions } = declared.submission();
    const sent = (key: keyof CreateValues): boolean => Object.prototype.hasOwnProperty.call(core, key);
    try {
      const res = await organizationSalesChannelsClient.create({
        name: name.trim(),
        taxId: taxId.trim(),
        registeredAddress: {
          street: address.street.trim(),
          postalCode: address.postalCode.trim(),
          city: address.city.trim(),
          country: address.country.trim().toUpperCase(),
        },
        ...(sent('status') ? { status } : {}),
        salesChannelIds: channels,
        ...(parentId && sent('parentId') ? { parentId } : {}),
        ...(Object.keys(customFieldValues).length > 0 ? { customFieldValues } : {}),
        ...(extensions ? { extensions } : {}),
      });
      navigate(`/organizations/${res.data.id}`, { replace: true });
    } catch (err) {
      setCustomFieldErrors(customFieldErrorsOf(err) ?? {});
      // A field rule or a slot's refusal, said at the field it names.
      declared.applyError(err);
      if (err instanceof ApiError && err.envelope.error.code === 'ORGANIZATION_TAX_ID_INVALID') {
        setInputErrors((current) => ({ ...current, 'org-new-tax-id': t('taxId.error.checksum') }));
        document.getElementById('org-new-tax-id')?.focus();
      } else if (err instanceof ApiError && err.envelope.error.code === 'ORGANIZATION_TAX_ID_EXISTS') {
        // The server's sentence is a registering customer's ("sign in, or ask for an invitation").
        // The answer names no organization: the list shows it only within the operator's reach.
        setTakenTaxId(taxId.trim());
        setError(t('create.error.taxIdExists'));
      } else {
        setError(err instanceof ApiError ? err.envelope.error.message : t('create.error'));
      }
      setSaving(false);
    }
  };

  const declared = useDeclaredForm({
    form: ORGANIZATION_FORMS.create,
    fieldSet: ORGANIZATION_FIELD_SET,
    recordId: null,
    values,
    onChange: (key, value) => setValues((current) => ({ ...current, [key]: value })),
    render: {
      // Each field keeps its id and its own copy; `FormField` wires the label,
      // the override's help, the error and the required marker (IX). A field
      // core requires keeps its native `required` and shows no marker, as it
      // did before; a marker appears where an override makes a field required.
      name: {
        field: (p) => (
          <FormField label={p.labelOverride ?? t('create.field.name')} help={p.helpOverride} error={inputErrors['org-new-name'] ?? p.error}>
            <Input
              id="org-new-name"
              value={name}
              onChange={(e) => {
                clearInputError('org-new-name');
                p.onChange(e.target.value);
              }}
              maxLength={255}
              required
              readOnly={p.readOnly}
              placeholder={p.placeholder}
            />
          </FormField>
        ),
      },
      taxId: {
        field: (p) => (
          <FormField
            id="org-new-tax-id"
            label={p.labelOverride ?? t('create.field.taxId')}
            help={p.helpOverride}
            error={inputErrors['org-new-tax-id'] ?? p.error}
            {...(parentId ? { describedBy: 'org-new-tax-id-hint' } : {})}
          >
            {(control) => (
              <>
                <Input
                  {...control}
                  value={taxId}
                  onChange={(e) => {
                    clearInputError('org-new-tax-id');
                    p.onChange(e.target.value);
                  }}
                  minLength={8}
                  maxLength={32}
                  required
                  readOnly={p.readOnly}
                  placeholder={p.placeholder}
                />
                {parentId ? (
                  <p id="org-new-tax-id-hint" className="mt-1 text-xs text-muted-foreground">
                    {t('create.hint.sharedTaxId')}
                  </p>
                ) : null}
              </>
            )}
          </FormField>
        ),
      },
      parentId: {
        // Naming a parent is an unscoped administrator's alone (D-260).
        field: (p) =>
          canNameParent ? (
            <FormField
              id="org-new-parent"
              className="md:max-w-md"
              label={p.labelOverride ?? t('create.field.parent')}
              help={p.helpOverride}
              error={p.error}
              required={p.required}
              describedBy="org-new-parent-help"
            >
              {(control) => (
                <>
                  <OrganizationPicker
                    id={control.id}
                    ariaLabel={p.labelOverride ?? t('create.field.parent')}
                    value={parentId}
                    onChange={(next) => p.onChange(next)}
                    clearable
                    disabled={saving || p.readOnly}
                    describedBy={control['aria-describedby']}
                    invalid={control['aria-invalid'] === true}
                    ariaRequired={control['aria-required'] === true}
                  />
                  <p id="org-new-parent-help" className="mt-1 text-xs text-muted-foreground">
                    {t('create.field.parentHelp')}
                  </p>
                </>
              )}
            </FormField>
          ) : null,
      },
      registeredAddress: {
        // A fieldset of four inputs: a group `FormField` cannot wrap. The
        // error is on each input, and the fieldset carries none (`aria-invalid`
        // is not supported on a group).
        field: (p) => {
          const change = (id: CheckedInput, part: keyof CreateValues['registeredAddress'], next: string): void => {
            clearInputError(id);
            p.onChange({ ...address, [part]: next });
          };
          // An input's own error region, then the address's, then what else describes it.
          const wired = (id: CheckedInput, ...existing: string[]) => ({
            'aria-describedby': describedBy(id, inputErrors[id], describedBy('org-new-address', p.error), ...existing),
            ...(inputErrors[id] !== undefined || p.error !== undefined ? { 'aria-invalid': true as const } : {}),
          });
          return (
            <fieldset className="grid gap-2">
              <legend className="mb-2 flex items-center gap-1.5 text-sm font-medium">
                <span id="org-new-address-legend">{p.labelOverride ?? t('create.field.registeredAddress')}</span>
                {p.helpOverride !== undefined ? <HelpTip subjectId="org-new-address-legend">{p.helpOverride}</HelpTip> : null}
              </legend>
              <div className="grid content-start gap-1.5">
                <Label htmlFor="org-new-street">{t('create.field.street')}</Label>
                <div>
                  <Input
                    id="org-new-street"
                    value={address.street}
                    onChange={(e) => change('org-new-street', 'street', e.target.value)}
                    maxLength={255}
                    autoComplete="street-address"
                    required
                    readOnly={p.readOnly}
                    {...wired('org-new-street')}
                  />
                  <DeclaredFieldError id="org-new-street" error={inputErrors['org-new-street']} />
                </div>
              </div>
              <div className="grid gap-2 md:grid-cols-3">
                <div className="grid content-start gap-1.5">
                  <Label htmlFor="org-new-postal-code">{t('create.field.postalCode')}</Label>
                  <div>
                    <Input
                      id="org-new-postal-code"
                      value={address.postalCode}
                      onChange={(e) => change('org-new-postal-code', 'postalCode', e.target.value)}
                      maxLength={20}
                      autoComplete="postal-code"
                      required
                      readOnly={p.readOnly}
                      {...wired('org-new-postal-code')}
                    />
                    <DeclaredFieldError id="org-new-postal-code" error={inputErrors['org-new-postal-code']} />
                  </div>
                </div>
                <div className="grid content-start gap-1.5">
                  <Label htmlFor="org-new-city">{t('create.field.city')}</Label>
                  <div>
                    <Input
                      id="org-new-city"
                      value={address.city}
                      onChange={(e) => change('org-new-city', 'city', e.target.value)}
                      maxLength={120}
                      autoComplete="address-level2"
                      required
                      readOnly={p.readOnly}
                      {...wired('org-new-city')}
                    />
                    <DeclaredFieldError id="org-new-city" error={inputErrors['org-new-city']} />
                  </div>
                </div>
                <div className="grid content-start gap-1.5">
                  <Label htmlFor="org-new-country">{t('create.field.country')}</Label>
                  <div>
                    <Input
                      id="org-new-country"
                      value={address.country}
                      onChange={(e) => change('org-new-country', 'country', e.target.value)}
                      minLength={2}
                      maxLength={2}
                      pattern="[A-Za-z]{2}"
                      autoComplete="country"
                      required
                      readOnly={p.readOnly}
                      {...wired('org-new-country', 'org-new-country-help')}
                    />
                    <DeclaredFieldError id="org-new-country" error={inputErrors['org-new-country']} />
                  </div>
                  <p id="org-new-country-help" className="text-xs text-muted-foreground">
                    {t('create.field.countryHelp')}
                  </p>
                </div>
              </div>
              <DeclaredFieldError id="org-new-address" error={p.error} />
            </fieldset>
          );
        },
      },
      status: {
        field: (p) => (
          <FormField className="md:max-w-xs" label={p.labelOverride ?? t('create.field.status')} help={p.helpOverride} error={p.error}>
            <Select
              id="org-new-status"
              value={status}
              onChange={(e) => p.onChange(e.target.value as Status)}
              // A select has no read-only state (D-300.18).
              disabled={p.readOnly}
            >
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {t(`create.status.${s}`)}
                </option>
              ))}
            </Select>
          </FormField>
        ),
      },
      salesChannelIds: {
        // A checklist with a label of its own (`SalesChannelChecklist`'s group):
        // not a `FormField`; the error region is `DeclaredFieldError`'s, linked
        // from the group.
        field: (p) => (
          <div className="grid gap-2">
            <p id="org-new-channels-label" className="flex items-center gap-1.5 text-sm font-medium">
              <span>{p.labelOverride ?? t('salesChannels.title')}</span>
              {p.helpOverride !== undefined ? <HelpTip subjectId="org-new-channels-label">{p.helpOverride}</HelpTip> : null}
            </p>
            <p id="org-new-channels-help" className="text-xs text-muted-foreground">
              {t('salesChannels.description')}
            </p>
            {optionsError ? (
              <Alert variant="destructive">
                <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                  <span>{t('salesChannels.loadError')}</span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setAttempt((n) => n + 1)}
                  >
                    {t('salesChannels.retry')}
                  </Button>
                </AlertDescription>
              </Alert>
            ) : options === null ? (
              <p className="text-sm text-muted-foreground">{t('salesChannels.loading')}</p>
            ) : (
              <SalesChannelChecklist
                options={options}
                value={channels}
                onChange={(next) => p.onChange(next)}
                disabled={saving || p.readOnly}
                idPrefix="org-new-channel"
                labelledBy="org-new-channels-label"
                describedBy={describedBy('org-new-channels', p.error, 'org-new-channels-help', noChannel && 'org-new-channels-error')}
                invalid={noChannel || p.error !== undefined}
              />
            )}
            {noChannel ? (
              <p id="org-new-channels-error" role="alert" className="text-xs font-medium text-destructive">
                {t('salesChannels.atLeastOne')}
              </p>
            ) : null}
            <DeclaredFieldError id="org-new-channels" error={p.error} />
          </div>
        ),
      },
    },
  });

  return (
    <>
      <PageHeader title={t('create.title')} back={{ label: t('create.back'), to: '/organizations' }} />
      {/* A form, not a table: a wide screen does not stretch its fields (TaskCreate's width). */}
      <Card className="max-w-3xl">
        <CardContent>
          {error ? (
            <div ref={errorRef} tabIndex={-1} className="mb-4 rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <Alert variant="destructive">
                <AlertDescription className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span>{error}</span>
                  {takenTaxId !== null ? (
                    <Link to={`/organizations?q=${encodeURIComponent(takenTaxId)}`} className="underline underline-offset-2">
                      {t('create.error.taxIdExistsLink')}
                    </Link>
                  ) : null}
                </AlertDescription>
              </Alert>
            </div>
          ) : null}
          <form className="grid gap-4" noValidate onSubmit={(e) => void submit(e)}>
            <DeclaredFormProvider form={ORGANIZATION_FORMS.create} declared={declared}>
              <DeclaredFormNotices />
              <DeclaredFormSection section="identity" className="grid gap-x-2 gap-y-4 space-y-0 md:grid-cols-2" />
              <DeclaredFormSection section="parent" className="empty:hidden" />
              <DeclaredFormSection section="address" />
              <DeclaredFormSection section="access" />
            </DeclaredFormProvider>

            {hasPermission('custom_fields:read') ? (
              <CustomFieldValuesPanel
                entityType="organization"
                values={EMPTY_VALUES}
                onChange={setCustomFieldValues}
                fieldErrors={customFieldErrors}
              />
            ) : null}

            <div className="flex flex-wrap items-center justify-end gap-2">
              {/* What follows the Save, said beside it rather than as the page's description. */}
              <p className="mr-auto text-xs text-muted-foreground">{t('create.hint.inviteMembers')}</p>
              <Button type="button" variant="ghost" onClick={() => { navigate('/organizations'); }} disabled={saving}>
                {t('create.cancel')}
              </Button>
              <Button type="submit" disabled={cannotSubmit}>
                {t('create.submit')}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </>
  );
}

/**
 * The registry loads a route component through a dynamic-import factory and
 * reads its default export (feature 091, FR-013).
 */
export default OrganizationCreate;
