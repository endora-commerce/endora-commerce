import { createContext, useContext, useEffect, useId, type ReactNode } from 'react';
import { OPPORTUNITY_FIELD_SET, OPPORTUNITY_FORMS, type OpportunityDetail } from '@endora-commerce/contracts';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { Input } from '@endora-commerce/admin-kit/ui';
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
import type { OrderStatusOption } from '../../api.js';
import { AssigneeSection } from '../../components/AssigneeSection.js';
import { ContactLookup, SalesChannelLookup } from '../../components/LookupPickers.js';
import { OpportunityValue } from '../../components/OpportunityValue.js';
import { ReferenceField } from '../../components/ReferenceField.js';
import { TagsSection } from '../../components/TagsSection.js';
import { calendarDateLabel, NO_VALUE } from '../../lib/labels.js';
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
 * Each slot field is edited like a fact too (D-300.59, the kit's inline mode,
 * `field-slots.md` §3.1): its own *Save* sends its one value as the edit's
 * `extensions` (`crm.opportunity.update` with no field of the Opportunity
 * changed), under the version on screen, and the answer carries the rendered
 * modules' values. A refusal is the slot's inline error; a conflict keeps the
 * draft. The values come with the detail read, from exactly the modules whose
 * slots the form renders (`?extensions=`); until that read the slot is loading.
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
  /** An override's help: behind a help tip beside the fact, describing its *Edit* button and its control. */
  readonly help?: string | undefined;
}

export function ExpectedCloseDateFact(props: FactProps): ReactNode {
  const { opportunity, canEdit, onChange } = props;
  const t = useTranslation('crm');
  const { language } = useAppLanguage();
  const update = useOpportunityUpdate(opportunity, onChange);
  return (
    <InlineEdit<string>
      label={props.label ?? t('opportunity.field.expectedCloseDate')}
      canEdit={canEdit}
      {...(props.help === undefined ? {} : { help: props.help })}
      display={opportunity.expectedCloseDate ? calendarDateLabel(opportunity.expectedCloseDate, language) : <NotSet />}
      initial={(): string => opportunity.expectedCloseDate ?? ''}
      unchanged={(draft): boolean => draft === (opportunity.expectedCloseDate ?? '')}
      save={(draft): Promise<void> => update({ expectedCloseDate: draft === '' ? null : draft })}
      editor={({ id, draft, setDraft, busy, errorId, describedBy }): ReactNode => (
        <Input
          id={id}
          type="date"
          value={draft}
          disabled={busy}
          aria-invalid={errorId !== undefined}
          aria-describedby={describedBy}
          onChange={(event): void => setDraft(event.target.value)}
        />
      )}
    />
  );
}

export function ContactFact(props: FactProps): ReactNode {
  const { opportunity, canEdit, onChange } = props;
  const t = useTranslation('crm');
  const contact = opportunity.customerAccount;
  const update = useOpportunityUpdate(opportunity, onChange);
  const label = props.label ?? t('opportunity.field.contact');
  return (
    <InlineEdit<string | null>
      label={label}
      canEdit={canEdit}
      {...(props.help === undefined ? {} : { help: props.help })}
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
      editor={({ id, draft, setDraft, busy, errorId, describedBy }): ReactNode => (
        <ContactLookup
          id={id}
          ariaLabel={label}
          ariaDescribedBy={describedBy}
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
    />
  );
}

export function SalesChannelFact(props: FactProps & { readonly salesChannelName: string | null }): ReactNode {
  const { opportunity, canEdit, onChange, salesChannelName } = props;
  const t = useTranslation('crm');
  const update = useOpportunityUpdate(opportunity, onChange);
  const label = props.label ?? t('opportunity.field.salesChannel');
  return (
    <InlineEdit<string | null>
      label={label}
      canEdit={canEdit}
      {...(props.help === undefined ? {} : { help: props.help })}
      display={salesChannelName ?? <NotSet />}
      initial={(): string | null => opportunity.salesChannelId}
      unchanged={(draft): boolean => draft === opportunity.salesChannelId}
      save={(draft): Promise<void> => update({ salesChannelId: draft })}
      editor={({ id, draft, setDraft, busy, errorId, describedBy }): ReactNode => (
        <SalesChannelLookup
          id={id}
          ariaLabel={label}
          ariaDescribedBy={describedBy}
          invalid={errorId !== undefined}
          value={draft}
          disabled={busy}
          onChange={setDraft}
          placeholder={t('opportunity.picker.salesChannelPlaceholder')}
          emptyMessage={t('opportunity.picker.salesChannelEmpty')}
        />
      )}
    />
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
      <InlineEdit<string>
        label={label}
        labelVisible={false}
        canEdit={canEdit}
        {...(props.help === undefined ? {} : { help: props.help })}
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
        editor={({ id, draft, setDraft, busy, errorId, describedBy, submit }): ReactNode => (
          <ReferenceField
            id={id}
            rows={6}
            value={draft}
            maxLength={DESCRIPTION_MAX_LENGTH}
            organizationId={opportunity.organization.id}
            opportunityId={opportunity.id}
            references={opportunity.references}
            disabled={busy}
            {...(errorId ? { 'aria-invalid': true } : {})}
            {...(describedBy ? { 'aria-describedby': describedBy } : {})}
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
  /** The read that carries the slot values failed (T136): the slots say so and offer no Edit. */
  readonly extensionsFailed?: boolean;
  /** Bring a field into view: the description lives on the Overview tab. */
  readonly onReveal: (key: string) => void;
  readonly children: ReactNode;
}

/** The keys of the field set a refusal's `details[]` names. */
function refusedKeys(failure: unknown): string[] {
  if (!(failure instanceof ApiError)) return [];
  const details = (failure.envelope.error as { details?: unknown }).details;
  return Array.isArray(details)
    ? details.flatMap((entry) => (typeof (entry as { path?: unknown }).path === 'string' ? [(entry as { path: string }).path] : []))
    : [];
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
  const { opportunity, canWrite, salesChannelName, orderStatuses, onChange, reload, onReveal } = props;
  const stored = storedValuesOf(opportunity);
  // `useOpportunityUpdate`'s 409 handling — the Opportunity read again, the
  // conflict sentence, the draft kept — with any other refusal kept whole, so
  // the kit says it at the slot field its `details[]` names.
  const update = useOpportunityUpdate(opportunity, onChange, { keepRefusal: true });
  const declared = useDeclaredForm({
    form: OPPORTUNITY_FORMS.edit,
    fieldSet: OPPORTUNITY_FIELD_SET,
    recordId: opportunity.id,
    values: stored,
    initialValues: stored,
    // Each fact saves itself; nothing is staged in the form.
    onChange: () => undefined,
    extensions: opportunity.extensions ?? null,
    ...(props.extensionsFailed === true ? { extensionsFailed: true } : {}),
    readOnly: !canWrite,
    // D-300.59 — each slot field is edited like a fact: its own Save sends its
    // one value as the edit's `extensions`, under the version on screen, and
    // the Opportunity is read again with the slot values.
    slotSave: {
      mode: 'inline',
      save: async (moduleId, key, value) => {
        try {
          // The answer carries the rendered modules' values (`?extensions=`):
          // the screen takes the saved value from it.
          await update({ extensions: { [moduleId]: { [key]: value } } });
        } catch (failure) {
          // A refusal naming the description shows its tab, where the fact is.
          if (refusedKeys(failure).includes('description')) onReveal('description');
          throw failure;
        }
      },
    },
    render: {
      manualValue: {
        field: (p) => (
            <OpportunityValue
              opportunity={opportunity}
              canWrite={canWrite && !p.readOnly}
              onChange={onChange}
              reload={reload}
              {...(p.labelOverride === undefined ? {} : { label: p.labelOverride })}
              {...(p.helpOverride === undefined ? {} : { help: p.helpOverride })}
            />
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
        field: (p) => (
            <AssigneeSection
              opportunity={opportunity}
              canWrite={canWrite && !p.readOnly}
              onChange={onChange}
              {...(p.labelOverride === undefined ? {} : { label: p.labelOverride })}
              {...(p.helpOverride === undefined ? {} : { help: p.helpOverride })}
            />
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
        field: (p) => (
            <TagsSection
              opportunity={opportunity}
              canWrite={canWrite && !p.readOnly}
              onChange={onChange}
              {...(p.labelOverride === undefined ? {} : { label: p.labelOverride })}
              {...(p.helpOverride === undefined ? {} : { help: p.helpOverride })}
            />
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
 * The form's module notices (`field-slots.md` §3.1): a slot field's change that
 * was discarded because its module was switched off. Drawn where the screen
 * keeps it whatever the slots do, never inside a slot that leaves with its
 * module; nothing outside the form.
 */
export function OpportunityFormNotices(): ReactNode {
  const form = useContext(EditFormContext);
  if (form === null) return null;
  return <DeclaredFormNotices />;
}
