import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { OPPORTUNITY_FIELD_SET, OPPORTUNITY_FORMS, type OpportunityDetail } from '@endora-commerce/contracts';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription, Button, Input } from '@endora-commerce/admin-kit/ui';
import {
  DeclaredFormNotices,
  DeclaredFormProvider,
  DeclaredFormSection,
  InlineEdit,
  ReferenceText,
  useDeclaredForm,
  type DeclaredFormController,
} from '@endora-commerce/admin-kit/components';
import { useAppLanguage, useTranslation } from '@endora-commerce/admin-kit/i18n';
import { crmApi, type OrderStatusOption } from '../../api.js';
import { AssigneeSection } from '../../components/AssigneeSection.js';
import { ContactLookup, SalesChannelLookup } from '../../components/LookupPickers.js';
import { OpportunityValue } from '../../components/OpportunityValue.js';
import { ReferenceField } from '../../components/ReferenceField.js';
import { TagsSection } from '../../components/TagsSection.js';
import { calendarDateLabel, errorMessage, NO_VALUE } from '../../lib/labels.js';
import { useOrderStatusLabel } from '../../lib/references.js';
import { useOpportunityUpdate } from '../../lib/use-opportunity-update.js';

/**
 * The Opportunity screen's editable facts as the declared form
 * `opportunity.edit` (`specs/193-admin-form-extensions/` WP-E4; FR-004,
 * FR-016, D-300.1).
 *
 * The screen edits each fact **where it is shown, on its own**
 * (`specs/158-crm-opportunity-inline-editing/`): there is no form and no one
 * Save. The declared form therefore lays the facts out — in the sidebar's
 * groups and the Overview tab — with the effective overrides (a relabelled,
 * explained, moved, hidden or locked fact) and the slot fields of present
 * modules at their anchors, and each fact keeps its own `InlineEdit` and its
 * own `PATCH`, naming that field alone, as before. With no override and no
 * slot, every fact is the one it was.
 *
 * A slot field holds its value until **Save added fields**, which sends the
 * changed slot values alone as the edit's `extensions` (`crm.opportunity.update`
 * with no field of the Opportunity changed), under the version on screen. A
 * field rule or a slot's refusal is said at the field it names, and the first
 * of them takes the focus. The values come with the detail read, from exactly
 * the modules whose slots the form renders (`?extensions=`).
 */

/** The dash every CRM screen shows for a fact with no value — and says "not set". */
export function NotSet(): ReactNode {
  const t = useTranslation('crm');
  return (
    <>
      <span aria-hidden="true" className="text-muted-foreground">
        {NO_VALUE}
      </span>
      <span className="sr-only">{t('opportunity.facts.notSet')}</span>
    </>
  );
}

/** The description's limit — `opportunityCreateShape.description` in `@endora-commerce/contracts`. */
const DESCRIPTION_MAX_LENGTH = 20_000;

/** What every editable fact is drawn with. */
interface FactProps {
  readonly opportunity: OpportunityDetail;
  /** `crm:write`, and no override locking the fact. */
  readonly canEdit: boolean;
  readonly onChange: (next: OpportunityDetail) => void;
  /** An override's label, in place of the screen's own. */
  readonly label?: string | undefined;
  /** An override's help, said under the fact. */
  readonly help?: string | undefined;
}

/** An override's help under a fact: `InlineEdit` draws its own label, so the help is a line of its own. */
function withHelp(fact: ReactNode, help: string | undefined): ReactNode {
  if (help === undefined) return fact;
  return (
    <div className="space-y-1">
      {fact}
      <p className="text-xs text-muted-foreground">{help}</p>
    </div>
  );
}

export function ExpectedCloseDateFact(props: FactProps): ReactNode {
  const { opportunity, canEdit, onChange } = props;
  const t = useTranslation('crm');
  const { language } = useAppLanguage();
  const update = useOpportunityUpdate(opportunity, onChange);
  return withHelp(
    <InlineEdit<string>
      label={props.label ?? t('opportunity.field.expectedCloseDate')}
      canEdit={canEdit}
      display={opportunity.expectedCloseDate ? calendarDateLabel(opportunity.expectedCloseDate, language) : <NotSet />}
      initial={(): string => opportunity.expectedCloseDate ?? ''}
      unchanged={(draft): boolean => draft === (opportunity.expectedCloseDate ?? '')}
      save={(draft): Promise<void> => update({ expectedCloseDate: draft === '' ? null : draft })}
      editor={({ id, draft, setDraft, busy, errorId }): ReactNode => (
        <Input
          id={id}
          type="date"
          value={draft}
          disabled={busy}
          aria-invalid={errorId !== undefined}
          aria-describedby={errorId}
          onChange={(event): void => setDraft(event.target.value)}
        />
      )}
    />,
    props.help,
  );
}

export function ContactFact(props: FactProps): ReactNode {
  const { opportunity, canEdit, onChange } = props;
  const t = useTranslation('crm');
  const contact = opportunity.customerAccount;
  const update = useOpportunityUpdate(opportunity, onChange);
  const label = props.label ?? t('opportunity.field.contact');
  return withHelp(
    <InlineEdit<string | null>
      label={label}
      canEdit={canEdit}
      display={
        contact ? (
          <>
            <span>{contact.name}</span>
            <span className="block text-xs text-muted-foreground">{contact.email}</span>
          </>
        ) : (
          <NotSet />
        )
      }
      initial={(): string | null => contact?.id ?? null}
      unchanged={(draft): boolean => draft === (contact?.id ?? null)}
      save={(draft): Promise<void> => update({ customerAccountId: draft })}
      editor={({ id, draft, setDraft, busy, errorId }): ReactNode => (
        <ContactLookup
          id={id}
          ariaLabel={label}
          ariaDescribedBy={errorId}
          invalid={errorId !== undefined}
          organizationId={opportunity.organization.id}
          value={draft}
          disabled={busy}
          onChange={setDraft}
          placeholder={t('opportunity.picker.contactPlaceholder')}
          emptyMessage={t('opportunity.picker.contactEmpty')}
          {...(contact && draft === contact.id ? { selectedLabel: contact.name } : {})}
        />
      )}
    />,
    props.help,
  );
}

export function SalesChannelFact(props: FactProps & { readonly salesChannelName: string | null }): ReactNode {
  const { opportunity, canEdit, onChange, salesChannelName } = props;
  const t = useTranslation('crm');
  const update = useOpportunityUpdate(opportunity, onChange);
  const label = props.label ?? t('opportunity.field.salesChannel');
  return withHelp(
    <InlineEdit<string | null>
      label={label}
      canEdit={canEdit}
      display={salesChannelName ?? <NotSet />}
      initial={(): string | null => opportunity.salesChannelId}
      unchanged={(draft): boolean => draft === opportunity.salesChannelId}
      save={(draft): Promise<void> => update({ salesChannelId: draft })}
      editor={({ id, draft, setDraft, busy, errorId }): ReactNode => (
        <SalesChannelLookup
          id={id}
          ariaLabel={label}
          ariaDescribedBy={errorId}
          invalid={errorId !== undefined}
          value={draft}
          disabled={busy}
          onChange={setDraft}
          placeholder={t('opportunity.picker.salesChannelPlaceholder')}
          emptyMessage={t('opportunity.picker.salesChannelEmpty')}
        />
      )}
    />,
    props.help,
  );
}

/**
 * The description, under its heading, edited in the formatted field in place
 * of the text, with its own *Save* (or Ctrl/Cmd + Enter) and *Cancel*.
 */
export function DescriptionFact(props: FactProps & { readonly orderStatuses: readonly OrderStatusOption[] }): ReactNode {
  const { opportunity, canEdit, onChange } = props;
  const t = useTranslation('crm');
  const headingId = useId();
  const update = useOpportunityUpdate(opportunity, onChange);
  const stored = opportunity.description ?? '';
  const orderStatusLabel = useOrderStatusLabel(props.orderStatuses);
  const label = props.label ?? t('opportunity.field.description');
  return (
    <section aria-labelledby={headingId} className="space-y-3">
      <h2 id={headingId} className="text-sm font-semibold tracking-tight">
        {label}
      </h2>
      {props.help !== undefined ? <p className="text-xs text-muted-foreground">{props.help}</p> : null}
      <InlineEdit<string>
        label={label}
        labelVisible={false}
        canEdit={canEdit}
        display={
          stored ? (
            <div className="max-w-prose">
              <ReferenceText text={stored} references={opportunity.references} orderStatusLabel={orderStatusLabel} />
            </div>
          ) : (
            <p className="text-muted-foreground">
              {canEdit ? t('opportunity.description.empty') : t('opportunity.description.emptyReadOnly')}
            </p>
          )
        }
        initial={(): string => stored}
        unchanged={(draft): boolean => draft.trim() === stored.trim()}
        save={(draft): Promise<void> => update({ description: draft.trim() === '' ? null : draft.trim() })}
        editor={({ id, draft, setDraft, busy, errorId, submit }): ReactNode => (
          <ReferenceField
            id={id}
            rows={6}
            value={draft}
            maxLength={DESCRIPTION_MAX_LENGTH}
            organizationId={opportunity.organization.id}
            opportunityId={opportunity.id}
            references={opportunity.references}
            disabled={busy}
            {...(errorId ? { 'aria-invalid': true, 'aria-describedby': errorId } : {})}
            onValueChange={setDraft}
            onSubmitShortcut={submit}
          />
        )}
      />
    </section>
  );
}

// ---------------------------------------------------------------------------
// The declared form around the screen
// ---------------------------------------------------------------------------

interface EditFormContextValue {
  readonly declared: DeclaredFormController;
}

const EditFormContext = createContext<EditFormContextValue | null>(null);

export interface OpportunityEditFormProps {
  readonly opportunity: OpportunityDetail;
  readonly canWrite: boolean;
  readonly salesChannelName: string | null;
  readonly orderStatuses: readonly OrderStatusOption[];
  readonly onChange: (next: OpportunityDetail) => void;
  readonly reload: () => Promise<void>;
  /**
   * The modules whose slots the form renders, comma-separated — exactly what
   * the detail is read with as `?extensions=`; `''` with none (D-300.1).
   */
  readonly onExtensionModules: (modules: string) => void;
  readonly children: ReactNode;
}

/** The stored values of the facts the form lays out, keyed as the field set is. */
function storedValuesOf(opportunity: OpportunityDetail): Record<string, unknown> {
  return {
    manualValue: opportunity.manualValue,
    valueMode: opportunity.valueMode,
    expectedCloseDate: opportunity.expectedCloseDate,
    customerAccountId: opportunity.customerAccount?.id ?? null,
    assignedAdminUserId: opportunity.assignee?.id ?? null,
    salesChannelId: opportunity.salesChannelId,
    tagIds: opportunity.tags.map((tag) => tag.id),
    description: opportunity.description,
  };
}

export function OpportunityEditForm(props: OpportunityEditFormProps): ReactNode {
  const { opportunity, canWrite, salesChannelName, orderStatuses, onChange, reload } = props;
  const stored = storedValuesOf(opportunity);
  const declared = useDeclaredForm({
    form: OPPORTUNITY_FORMS.edit,
    fieldSet: OPPORTUNITY_FIELD_SET,
    recordId: opportunity.id,
    values: stored,
    initialValues: stored,
    // Each fact saves itself; nothing is staged in the form.
    onChange: () => undefined,
    extensions: opportunity.extensions ?? null,
    readOnly: !canWrite,
    render: {
      manualValue: {
        field: (p) =>
          withHelp(
            <OpportunityValue
              opportunity={opportunity}
              canWrite={canWrite && !p.readOnly}
              onChange={onChange}
              reload={reload}
              {...(p.labelOverride === undefined ? {} : { label: p.labelOverride })}
            />,
            p.helpOverride,
          ),
      },
      expectedCloseDate: {
        field: (p) => (
          <ExpectedCloseDateFact
            opportunity={opportunity}
            canEdit={canWrite && !p.readOnly}
            onChange={onChange}
            label={p.labelOverride}
            help={p.helpOverride}
          />
        ),
      },
      customerAccountId: {
        field: (p) => (
          <ContactFact
            opportunity={opportunity}
            canEdit={canWrite && !p.readOnly}
            onChange={onChange}
            label={p.labelOverride}
            help={p.helpOverride}
          />
        ),
      },
      assignedAdminUserId: {
        field: (p) =>
          withHelp(
            <AssigneeSection
              opportunity={opportunity}
              canWrite={canWrite && !p.readOnly}
              onChange={onChange}
              {...(p.labelOverride === undefined ? {} : { label: p.labelOverride })}
            />,
            p.helpOverride,
          ),
      },
      salesChannelId: {
        field: (p) => (
          <SalesChannelFact
            opportunity={opportunity}
            canEdit={canWrite && !p.readOnly}
            onChange={onChange}
            salesChannelName={salesChannelName}
            label={p.labelOverride}
            help={p.helpOverride}
          />
        ),
      },
      tagIds: {
        field: (p) =>
          withHelp(
            <TagsSection
              opportunity={opportunity}
              canWrite={canWrite && !p.readOnly}
              onChange={onChange}
              {...(p.labelOverride === undefined ? {} : { label: p.labelOverride })}
            />,
            p.helpOverride,
          ),
      },
      description: {
        field: (p) => (
          <DescriptionFact
            opportunity={opportunity}
            canEdit={canWrite && !p.readOnly}
            onChange={onChange}
            orderStatuses={orderStatuses}
            label={p.labelOverride}
            help={p.helpOverride}
          />
        ),
      },
    },
  });

  const modules = declared.extensionModules.join(',');
  const { onExtensionModules } = props;
  useEffect(() => {
    onExtensionModules(modules);
  }, [modules, onExtensionModules]);

  return (
    <EditFormContext.Provider value={{ declared }}>
      <DeclaredFormProvider form={OPPORTUNITY_FORMS.edit} declared={declared}>
        {props.children}
      </DeclaredFormProvider>
    </EditFormContext.Provider>
  );
}

/**
 * One section of `opportunity.edit` where the screen shows it; `fallback` — the
 * facts themselves — where the screen renders it outside the form (a tab drawn
 * on its own).
 */
export function OpportunityFormSection(props: {
  readonly section: string;
  readonly className?: string;
  readonly fallback: ReactNode;
}): ReactNode {
  const form = useContext(EditFormContext);
  if (form === null) return <>{props.fallback}</>;
  return <DeclaredFormSection section={props.section} {...(props.className === undefined ? {} : { className: props.className })} />;
}

/**
 * The slot fields' Save: shown while a slot field holds a changed value. It
 * sends the changed slot values alone as `extensions`, under the version on
 * screen, then reads the Opportunity again with them.
 */
export function OpportunityExtensionsSave(props: {
  readonly opportunity: OpportunityDetail;
  readonly reload: () => Promise<void>;
}): ReactNode {
  const form = useContext(EditFormContext);
  const t = useTranslation('crm');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const region = useRef<HTMLDivElement>(null);
  // Drawn only while the form renders a slot field: with none, the screen is the one it was.
  if (form === null || form.declared.extensionModules.length === 0) return null;
  const { declared } = form;
  const { extensions } = declared.submission();
  const pending = extensions !== undefined && Object.keys(extensions).length > 0;

  /** After a refusal the form names at its fields, the first of them takes the focus. */
  const focusFirstInvalid = (): void => {
    setTimeout(() => {
      const root = region.current?.closest('aside') ?? document;
      root.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
    }, 0);
  };

  const save = async (): Promise<void> => {
    if (extensions === undefined) return;
    setError(null);
    setNotice('');
    // The deployment's rules on the slot fields, before the round trip.
    if (!declared.validate()) {
      focusFirstInvalid();
      return;
    }
    setBusy(true);
    declared.clearErrors();
    try {
      await crmApi.updateOpportunity(props.opportunity.id, { extensions }, props.opportunity.version);
      await props.reload();
      setNotice(t('opportunity.extensions.saved'));
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 409 && failure.envelope.error.code === 'VERSION_CONFLICT') {
        await props.reload();
        setError(t('inlineEdit.conflict'));
      } else {
        if (declared.applyError(failure)) focusFirstInvalid();
        setError(errorMessage(failure, t('opportunity.edit.error')));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div ref={region} className="space-y-2 empty:hidden">
      <DeclaredFormNotices />
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {pending ? (
        <Button type="button" size="sm" className="min-h-11 sm:min-h-8" disabled={busy} aria-busy={busy} onClick={(): void => void save()}>
          {busy ? t('opportunity.extensions.saving') : t('opportunity.extensions.save')}
        </Button>
      ) : null}
      {/* Mounted before it has text, so the announcement is reliable. */}
      <p role="status" className="text-xs text-muted-foreground empty:sr-only">
        {notice}
      </p>
    </div>
  );
}
