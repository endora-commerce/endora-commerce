import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { useModulePresence } from '@endora-commerce/admin-kit/lib';
import { OPPORTUNITY_FIELD_SET, OPPORTUNITY_FORMS, type AdminCreateOpportunityBody } from '@endora-commerce/contracts';
import {
  Alert,
  AlertDescription,
  Button,
  Card,
  CardContent,
  FormField,
  HelpTip,
  Input,
  PageHeader,
  Select,
} from '@endora-commerce/admin-kit/ui';
import {
  DeclaredFormNotices,
  DeclaredFormProvider,
  DeclaredFormSection,
  StickyFormActions,
  TagMultiSelect,
  useDeclaredForm,
} from '@endora-commerce/admin-kit/components';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { crmApi } from '../api.js';
import { BOARD_PATH, QUOTE_LED_CREATE_NOTICE } from '../lib/opportunity-address.js';
import {
  AssigneeLookup,
  ContactLookup,
  OrganizationLookup,
  SalesChannelSelect,
  useSalesChannelOptions,
} from '../components/LookupPickers.js';
import { customFieldIssues, NewOpportunityCustomFields } from '../components/OpportunityCustomFields.js';
import { ReferenceField } from '../components/ReferenceField.js';
import { errorMessage, normaliseAmount } from '../lib/labels.js';
import { isUuidShape } from '@endora-commerce/contracts';

type FieldErrors = Partial<
  Record<'title' | 'organization' | 'currency' | 'value', string | undefined>
>;

/** The declared form's values: the field set's keys, in the shapes the form edits them. */
type CreateValues = {
  title: string;
  organizationId: string | null;
  customerAccountId: string | null;
  salesChannelId: string | null;
  assignedAdminUserId: string | null;
  tagIds: string[];
  expectedCloseDate: string;
  manualValue: string;
  currency: string;
  description: string;
};

/**
 * Creating an Opportunity by hand (`specs/143-crm-sales-opportunities/`, User
 * Story 1 — FR-001, FR-002).
 *
 * Three fields are required — a title, the Organization and the currency the
 * value is in; the last two cannot be changed afterwards. Everything else is
 * optional and can be added on the Opportunity later.
 *
 * `?organizationId=<uuid>` preselects the Organization, which is how a "New
 * opportunity" link on an Organization's own screen arrives here.
 *
 * `?linkDocumentKind=order|quote_request&linkDocumentId=<uuid>` is how "Create
 * opportunity" on an Order's or a Quote Request's screen arrives: once the
 * Opportunity exists, the document is linked to it through the link endpoint,
 * and then the Opportunity is opened. Two requests, not one: if the link is
 * refused the Opportunity still exists, the form says so and links to it, and
 * the document can be linked from there.
 *
 * `specs/193-admin-form-extensions/` WP-E4 — the form is the declared form
 * `opportunity.create` (`OPPORTUNITY_FORMS.create`): its fields render through
 * the admin kit's `DeclaredFormSection`, so a module may add a slot field at an
 * anchor and a deployment or an operator may relabel, move, hide or lock what
 * the field set invites. Each field keeps its own markup (`field` renderers),
 * so with no override and no slot the form is the form it was. The slot values
 * travel in the create's one request as `extensions`. The custom fields stay
 * their own panel: they are operator-defined fields, not the field set's (D0).
 */
/**
 * `specs/203-quote-led-crm/` FR-030 — in quote-led mode nobody creates an Opportunity by hand
 * (the server refuses it, `create`): the address leads to the Quotes board, which says to start
 * the sale with a new quote. With the mode off it is the create screen it always was.
 */
export function OpportunityCreatePage(): ReactNode {
  const quoteLed = useModulePresence().surfaceFlag('crm.quote_led_mode') === true;
  if (quoteLed) return <Navigate replace to={BOARD_PATH} state={{ [QUOTE_LED_CREATE_NOTICE]: true }} />;
  return <OpportunityCreateForm />;
}

function OpportunityCreateForm(): ReactNode {
  const t = useTranslation('crm');
  const tCore = useTranslation('core');
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const requestedOrganization = searchParams.get('organizationId');
  const preselected =
    requestedOrganization && isUuidShape(requestedOrganization) ? requestedOrganization : null;

  // --- The document this Opportunity is being created from (US17) -----------
  const requestedLinkId = searchParams.get('linkDocumentId');
  const requestedLinkKind = searchParams.get('linkDocumentKind');
  const linkDocument =
    (requestedLinkKind === 'order' || requestedLinkKind === 'quote_request') &&
    requestedLinkId &&
    isUuidShape(requestedLinkId)
      ? ({ documentKind: requestedLinkKind, documentId: requestedLinkId } as const)
      : null;
  const linksAnOrder = linkDocument?.documentKind === 'order';
  /** Created, but the document could not be linked: the Opportunity to open, and why. */
  const [unlinked, setUnlinked] = useState<{ id: string; number: string; reason: string } | null>(null);
  // --- end ------------------------------------------------------------------

  const [values, setValues] = useState<CreateValues>({
    title: '',
    organizationId: preselected,
    customerAccountId: null,
    salesChannelId: null,
    assignedAdminUserId: null,
    tagIds: [],
    expectedCloseDate: '',
    manualValue: '',
    currency: '',
    description: '',
  });
  const {
    title,
    organizationId,
    customerAccountId,
    salesChannelId,
    assignedAdminUserId: assigneeId,
    tagIds,
    expectedCloseDate,
    manualValue: value,
    currency,
    description,
  } = values;
  const [organizationName, setOrganizationName] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  // Operator-defined fields (US15): the bag the embedded panel reports, and
  // the fields the server refused. `null` until a field is touched, so a form
  // with no custom field sends no bag at all.
  const [customFieldValues, setCustomFieldValues] = useState<Record<string, unknown> | null>(null);
  const [customFieldErrors, setCustomFieldErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const messageRef = useRef<HTMLDivElement>(null);
  // One read for two fields: the channel picker, and the currencies offered —
  // the ones the platform's active channels sell in. The currency dictionary is
  // another module's list behind another module's permission (research N-D4).
  const salesChannels = useSalesChannelOptions();
  const currencies = useMemo(
    () =>
      [
        ...new Set(
          salesChannels.channels
            .filter((channel) => channel.active)
            .flatMap((channel) => [channel.defaultCurrency, ...channel.currencies]),
        ),
      ].sort(),
    [salesChannels.channels],
  );

  // The preselected Organization arrives as an id; its name is what the picker
  // shows. A failed lookup leaves the id in place — the create still works.
  useEffect(() => {
    if (!preselected) return undefined;
    let alive = true;
    void crmApi.organizationName(preselected).then((name) => {
      if (alive && name) setOrganizationName(name);
    });
    return (): void => {
      alive = false;
    };
  }, [preselected]);

  const chooseOrganization = (next: string | null): void => {
    setOrganizationName('');
    // A contact person belongs to one Organization.
    setValues((current) => ({ ...current, organizationId: next, customerAccountId: null }));
    setErrors((previous) => ({ ...previous, organization: undefined }));
  };

  /** After a refusal the form names at its fields: the first of them takes the focus. */
  const focusFirstInvalid = (): void => {
    setTimeout(() => formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 0);
  };

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const trimmedTitle = title.trim();
    const amount = value.trim() === '' ? undefined : normaliseAmount(value);
    const next: FieldErrors = {};
    if (trimmedTitle === '') next.title = t('opportunity.create.error.title');
    if (!organizationId) next.organization = t('opportunity.create.error.organization');
    if (currency === '') next.currency = t('opportunity.create.error.currency');
    if (amount === null) next.value = t('opportunity.create.error.value');
    setErrors(next);
    // The deployment's tightened rules, run with the host's own checks so every
    // field in error is marked at once, before the round trip; the server holds
    // the same ones whatever the form showed (FR-062). The first field in error,
    // in the order the form shows them, takes the focus.
    const declaredValid = declared.validate();
    if (Object.values(next).some(Boolean) || !organizationId || !declaredValid) {
      focusFirstInvalid();
      return;
    }

    // A field the declared form does not submit — hidden, or read-only — is
    // left out, so the create stores the field's default (`field-slots.md` §3).
    const { core, extensions } = declared.submission();
    const sent = (key: keyof CreateValues): boolean => Object.prototype.hasOwnProperty.call(core, key);
    const body: AdminCreateOpportunityBody = {
      title: trimmedTitle,
      organizationId,
      currency,
      ...(customerAccountId && sent('customerAccountId') ? { customerAccountId } : {}),
      ...(salesChannelId && sent('salesChannelId') ? { salesChannelId } : {}),
      // Absent means "apply the default rule" (the Organization's Sales Reps);
      // only a person the operator chose is sent.
      ...(assigneeId && sent('assignedAdminUserId') ? { assignedAdminUserId: assigneeId } : {}),
      ...(tagIds.length > 0 && sent('tagIds') ? { tagIds } : {}),
      ...(amount && sent('manualValue') ? { manualValue: amount } : {}),
      ...(expectedCloseDate && sent('expectedCloseDate') ? { expectedCloseDate } : {}),
      ...(description.trim() && sent('description') ? { description: description.trim() } : {}),
      ...(customFieldValues ? { customFieldValues } : {}),
      ...(extensions ? { extensions } : {}),
    };

    setBusy(true);
    setSubmitError(null);
    setCustomFieldErrors({});
    try {
      const created = await crmApi.createOpportunity(body);
      if (linkDocument) {
        try {
          await crmApi.addLink(created.id, linkDocument);
        } catch (failure) {
          // The Opportunity exists; submitting again would create a second one.
          setUnlinked({
            id: created.id,
            number: created.number,
            reason: errorMessage(failure, t('orderPanel.createForm.linkFailedGeneric'), t),
          });
          setBusy(false);
          return;
        }
      }
      navigate(`/crm/opportunities/${created.id}`);
    } catch (failure) {
      const issues = customFieldIssues(failure);
      setCustomFieldErrors(issues ?? {});
      // A field rule or a slot's refusal, said at the field it names; a refusal
      // no field claims is said in the page's message, which takes the focus.
      if (declared.applyError(failure)) focusFirstInvalid();
      else setTimeout(() => messageRef.current?.focus(), 0);
      // The server's sentence, and what it said about each field — shown here
      // as well as at the fields, because the fields are not on screen for
      // somebody who may not read their definitions.
      setSubmitError(
        [errorMessage(failure, t('opportunity.create.error.generic'), t), ...Object.values(issues ?? {})].join(' '),
      );
      setBusy(false);
    }
  };

  const declared = useDeclaredForm({
    form: OPPORTUNITY_FORMS.create,
    fieldSet: OPPORTUNITY_FIELD_SET,
    recordId: null,
    values,
    onChange: (key, next) => {
      if (key === 'organizationId') chooseOrganization(next as string | null);
      else setValues((current) => ({ ...current, [key]: next }));
    },
    render: {
      // Each field keeps its id and its own copy; `FormField` wires the label,
      // the override's help, the error and the required marker (IX), and a
      // replacing control takes the host input's place (`input-controls.md` §3).
      title: {
        // Issue #1564 (WORK-16): required is the kit FormField's asterisk and aria-required, not a prose note.
        field: (p) => (
          <FormField
            id="crm-create-title"
            label={p.labelOverride ?? t('opportunity.field.title')}
            help={p.helpOverride}
            error={errors.title ?? p.error}
            required
          >
            {(control): ReactNode =>
              p.overrideControl?.(control) ?? (
                <Input
                  {...control}
                  ref={titleRef}
                  value={title}
                  maxLength={200}
                  required
                  readOnly={p.readOnly}
                  placeholder={p.placeholder}
                  onChange={(event): void => p.onChange(event.target.value)}
                />
              )
            }
          </FormField>
        ),
      },
      organizationId: {
        field: (p) => (
          <FormField
            id="crm-create-organization"
            label={p.labelOverride ?? t('opportunity.field.organization')}
            hint={t('opportunity.field.organizationHint')}
            help={p.helpOverride}
            error={errors.organization ?? p.error}
            required
          >
            {(control): ReactNode =>
              p.overrideControl?.(control) ?? (
                <OrganizationLookup
                  id={control.id}
                  ariaLabel={p.labelOverride ?? t('opportunity.field.organization')}
                  ariaDescribedBy={control['aria-describedby']}
                  ariaRequired={control['aria-required'] === true}
                  invalid={control['aria-invalid'] === true}
                  value={organizationId}
                  selectedLabel={organizationName}
                  onChange={(next): void => p.onChange(next)}
                  disabled={p.readOnly}
                  placeholder={p.placeholder ?? t('opportunity.picker.organizationPlaceholder')}
                  emptyMessage={t('opportunity.picker.organizationEmpty')}
                />
              )
            }
          </FormField>
        ),
      },
      customerAccountId: {
        field: (p) => (
          <FormField
            id="crm-create-contact"
            label={p.labelOverride ?? t('opportunity.field.contact')}
            hint={t('opportunity.field.contactHint')}
            help={p.helpOverride}
            error={p.error}
            required={p.required}
          >
            {(control): ReactNode =>
              p.overrideControl?.(control) ?? (
                <ContactLookup
                  // Remounted per Organization: the picker caches what it found.
                  key={organizationId ?? 'none'}
                  id={control.id}
                  ariaLabel={p.labelOverride ?? t('opportunity.field.contact')}
                  ariaDescribedBy={control['aria-describedby']}
                  ariaRequired={control['aria-required'] === true}
                  invalid={control['aria-invalid'] === true}
                  value={customerAccountId}
                  onChange={(next): void => p.onChange(next)}
                  disabled={!organizationId || p.readOnly}
                  placeholder={p.placeholder ?? t('opportunity.picker.contactPlaceholder')}
                  emptyMessage={t('opportunity.picker.contactEmpty')}
                  {...(organizationId ? { organizationId } : {})}
                />
              )
            }
          </FormField>
        ),
      },
      salesChannelId: {
        field: (p) => (
          <FormField
            id="crm-create-channel"
            label={p.labelOverride ?? t('opportunity.field.salesChannel')}
            help={p.helpOverride}
            error={p.error}
            required={p.required}
          >
            {(control): ReactNode =>
              p.overrideControl?.(control) ?? (
                <SalesChannelSelect
                  source={salesChannels}
                  id={control.id}
                  ariaLabel={p.labelOverride ?? t('opportunity.field.salesChannel')}
                  ariaDescribedBy={control['aria-describedby']}
                  ariaRequired={control['aria-required'] === true}
                  invalid={control['aria-invalid'] === true}
                  value={salesChannelId}
                  onChange={(next): void => p.onChange(next)}
                  disabled={p.readOnly}
                  activeOnly
                  placeholder={p.placeholder ?? t('opportunity.picker.salesChannelPlaceholder')}
                  emptyMessage={t('opportunity.picker.salesChannelEmpty')}
                />
              )
            }
          </FormField>
        ),
      },
      assignedAdminUserId: {
        field: (p) => (
          <FormField
            id="crm-create-assignee"
            label={p.labelOverride ?? t('assignment.label')}
            hint={t('assignment.create.hint')}
            help={p.helpOverride}
            error={p.error}
            required={p.required}
          >
            {(control): ReactNode =>
              p.overrideControl?.(control) ?? (
                <AssigneeLookup
                  id={control.id}
                  ariaLabel={p.labelOverride ?? t('assignment.label')}
                  ariaDescribedBy={control['aria-describedby']}
                  ariaRequired={control['aria-required'] === true}
                  invalid={control['aria-invalid'] === true}
                  value={assigneeId}
                  onChange={(next): void => p.onChange(next)}
                  disabled={p.readOnly}
                  placeholder={p.placeholder ?? t('assignment.picker.placeholder')}
                  emptyMessage={t('assignment.picker.empty')}
                />
              )
            }
          </FormField>
        ),
      },
      tagIds: {
        // The tag picker names itself and carries no error of its own: tags
        // invite presentation kinds only, so no rule can refuse them. An
        // override's help is a help tip beside the label, describing the picker.
        field: (p) => (
          <div className="space-y-1">
            <span className="inline-flex items-center gap-1.5">
              <span id="crm-create-tags-label" className="text-sm font-medium leading-none">
                {p.labelOverride ?? t('tags.section')}
              </span>
              {p.helpOverride !== undefined ? <HelpTip subjectId="crm-create-tags-label">{p.helpOverride}</HelpTip> : null}
            </span>
            {p.helpOverride !== undefined ? (
              <span id="crm-create-tags-help" className="sr-only">
                {p.helpOverride}
              </span>
            ) : null}
            <TagMultiSelect
              ariaLabel={p.labelOverride ?? t('tags.section')}
              loadTags={crmApi.listTags}
              selected={tagIds}
              onChange={(next): void => p.onChange(next)}
              disabled={p.readOnly}
              placeholder={p.placeholder}
              ariaDescribedBy={p.helpOverride === undefined ? undefined : 'crm-create-tags-help'}
              className="w-full"
            />
          </div>
        ),
      },
      expectedCloseDate: {
        field: (p) => (
          <FormField
            id="crm-create-close-date"
            label={p.labelOverride ?? t('opportunity.field.expectedCloseDate')}
            help={p.helpOverride}
            error={p.error}
            required={p.required}
          >
            {(control): ReactNode =>
              p.overrideControl?.(control) ?? (
                <Input
                  {...control}
                  type="date"
                  value={expectedCloseDate}
                  readOnly={p.readOnly}
                  onChange={(event): void => p.onChange(event.target.value)}
                />
              )
            }
          </FormField>
        ),
      },
      manualValue: {
        field: (p) => (
          <FormField
            id="crm-create-value"
            label={p.labelOverride ?? t('opportunity.field.value')}
            hint={t('opportunity.field.valueHint')}
            help={p.helpOverride}
            error={errors.value ?? p.error}
            required={p.required}
          >
            {(control): ReactNode =>
              p.overrideControl?.(control) ?? (
                <Input
                  {...control}
                  inputMode="decimal"
                  value={value}
                  readOnly={p.readOnly}
                  placeholder={p.placeholder}
                  onChange={(event): void => p.onChange(event.target.value)}
                />
              )
            }
          </FormField>
        ),
      },
      currency: {
        field: (p) => (
          <FormField
            id="crm-create-currency"
            label={p.labelOverride ?? t('opportunity.field.currency')}
            hint={t('opportunity.field.currencyHint')}
            help={p.helpOverride}
            error={errors.currency ?? p.error}
            required
          >
            {(control): ReactNode => (
              <>
                <Select
                  {...control}
                  required
                  value={currency}
                  onChange={(event): void => {
                    p.onChange(event.target.value);
                    setErrors((previous) => ({ ...previous, currency: undefined }));
                  }}
                >
                  <option value="">{t('opportunity.field.currencyChoose')}</option>
                  {currencies.map((code) => (
                    <option key={code} value={code}>
                      {code}
                    </option>
                  ))}
                </Select>
                {salesChannels.failed ? (
                  <p role="alert" className="mt-1 text-xs text-destructive">
                    {t('opportunity.picker.loadError')}
                  </p>
                ) : null}
              </>
            )}
          </FormField>
        ),
      },
      description: {
        // User Story 12: the description may refer to products and orders.
        field: (p) => (
          <FormField
            id="crm-create-description"
            label={p.labelOverride ?? t('opportunity.field.description')}
            help={p.helpOverride}
            error={p.error}
            required={p.required}
          >
            {(control): ReactNode =>
              p.overrideControl?.(control) ?? (
                <ReferenceField
                  id={control.id}
                  {...(control['aria-describedby'] === undefined ? {} : { 'aria-describedby': control['aria-describedby'] })}
                  {...(control['aria-invalid'] === true ? { 'aria-invalid': true } : {})}
                  rows={5}
                  value={description}
                  maxLength={20000}
                  organizationId={organizationId}
                  // The formatted field has no read-only state (D-300.18).
                  disabled={p.readOnly}
                  {...(p.placeholder === undefined ? {} : { placeholder: p.placeholder })}
                  onValueChange={(next): void => p.onChange(next)}
                />
              )
            }
          </FormField>
        ),
      },
    },
  });

  return (
    <>
      <PageHeader
        title={t('opportunity.create.title')}
        back={{ label: t('opportunity.detail.back'), to: '/crm/opportunities' }}
      />

      <form ref={formRef} noValidate onSubmit={(event): void => void submit(event)}>
        <Card>
          <CardContent className="space-y-5">
            {/*
              The page's message: mounted empty from the first render, so a refusal
              is announced (WCAG 4.1.3), and focusable, for the refusal no field claims.
            */}
            <div
              ref={messageRef}
              id="crm-create-message"
              role="status"
              aria-live="polite"
              tabIndex={-1}
              // `sr-only` while empty, never `display: none`: an empty live region stays in the tree.
              className="outline-none empty:sr-only"
            >
              {submitError ? (
                // The region above is the one live region; the Alert inside it is a static banner.
                <Alert variant="destructive" live="off">
                  <AlertDescription>{submitError}</AlertDescription>
                </Alert>
              ) : null}
            </div>

            {unlinked ? (
              <Alert variant="destructive">
                <AlertDescription>
                  {linksAnOrder
                    ? t('orderPanel.createForm.linkFailed', { number: unlinked.number, reason: unlinked.reason })
                    : t('orderPanel.createForm.linkFailedQuoteRequest', {
                        number: unlinked.number,
                        reason: unlinked.reason,
                      })}{' '}
                  <Link to={`/crm/opportunities/${unlinked.id}`} className="font-medium underline underline-offset-4">
                    {t('orderPanel.createForm.open')}
                  </Link>
                </AlertDescription>
              </Alert>
            ) : null}
            {linkDocument && !unlinked ? (
              <p className="text-sm text-muted-foreground">
                {linksAnOrder ? t('orderPanel.createForm.hint') : t('orderPanel.createForm.hintQuoteRequest')}
              </p>
            ) : null}

            <DeclaredFormProvider form={OPPORTUNITY_FORMS.create} declared={declared}>
              <DeclaredFormNotices />
              <DeclaredFormSection section="title" />
              <DeclaredFormSection section="details" className="grid gap-x-4 gap-y-5 space-y-0 md:grid-cols-2" />
              <DeclaredFormSection section="description" />
            </DeclaredFormProvider>
          </CardContent>
        </Card>

        <div className="mt-4">
          <NewOpportunityCustomFields onChange={setCustomFieldValues} fieldErrors={customFieldErrors} />
        </div>

        {/* Issue #1449 (DS-19) — in view while the form scrolls; Cancel, then Create last. */}
        <StickyFormActions
          desktop="sticky"
          secondary={
            <Button
              className="min-h-11 sm:min-h-9"
              type="button"
              variant="outline"
              disabled={busy}
              onClick={(): void => void navigate('/crm/opportunities')}
            >
              {tCore('common.action.cancel')}
            </Button>
          }
          primary={
            <Button className="min-h-11 sm:min-h-9" type="submit" disabled={busy || unlinked !== null} aria-busy={busy}>
              {busy ? t('opportunity.create.submitting') : t('opportunity.create.submit')}
            </Button>
          }
        />
      </form>
    </>
  );
}

/** The default export the route declaration's dynamic-import factory resolves. */
export default OpportunityCreatePage;
