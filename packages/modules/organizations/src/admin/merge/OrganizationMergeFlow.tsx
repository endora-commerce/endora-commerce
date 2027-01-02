import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { AlertCircle, AlertTriangle, ArrowRight, Lock } from 'lucide-react';
import {
  MERGE_CONFLICT_UNRESOLVABLE,
  type OrganizationMergeFieldCode,
  type OrganizationMergePreview,
  type OrganizationMergeView,
  type RecordMergeChoice,
} from '@endora-commerce/contracts';
import { ApiError, apiClient } from '@endora-commerce/admin-kit/lib';
import { OrganizationPicker } from '@endora-commerce/admin-kit/components';
import { Alert, AlertDescription, AlertTitle, Button, Checkbox, EditorSection, Label, Skeleton } from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { customerGroupNames, organizationMergesApi } from './merge-api.js';
import { canStart, customerGroupIdsOf, emailUnionNotice, fieldValueText, incompleteModules, initialFieldChoices, isLockedField, mergeCustomFieldRefusals, mergeFieldRefusals, moduleName, permissionLabel, noticeMessage, isHostStep, participantCounts, participantLabel, refusalMessage, shownInPreview, totalMoving, undeclaredReferencesText, type MergeFieldRefusals, type Translate } from './merge-view.js';

export interface OrganizationMergeFlowProps {
  /** The organization that stays. */
  readonly survivorId: string;
  readonly survivorName: string;
  readonly onCancel: () => void;
  /** The merge started; the caller opens its progress view. */
  readonly onStarted: (merge: OrganizationMergeView) => void;
}

type Step = 1 | 2 | 3;

type PreviewState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  // The customer groups' names travel with the preview, so the row never shows an id it is about to replace (#2132).
  | { readonly kind: 'ready'; readonly preview: OrganizationMergePreview; readonly customerGroupNames: ReadonlyMap<string, string> };

/**
 * *Merge a duplicate into this organization* (`specs/192-organization-merge/`
 * FR-080; `contracts/organization-merge.md` §5) — the operator's flow, in three
 * steps shown as such from the start (Zeigarnik): choose the duplicate, review
 * what the preview says and choose the values to keep, then confirm.
 *
 * - The picker lists company organizations only (a personal one is never
 *   merged) and only those the operator reaches.
 * - The review shows every refusal in words, and while some module cannot move
 *   its records yet (`RECORD_MERGE_PARTICIPATION_INCOMPLETE`) a notice naming
 *   them — the flow goes no further, since the start would be refused.
 * - Each differing value is a choice between the two organizations, with the
 *   preview's default chosen (Choice Overload); what nobody chooses keeps the
 *   default. A field the preview says the operator may not change is locked
 *   to the survivor's value, with why (`specs/193-admin-form-extensions/` T107),
 *   so the start is not refused for a choice the screen could have prevented.
 * - The start is the one primary action, enabled only once the operator ticks
 *   that a merge cannot be undone (FR-012); it shows that it is working
 *   (Doherty) and says why it failed in the server's words.
 */
export function OrganizationMergeFlow(props: OrganizationMergeFlowProps): ReactNode {
  const own = useTranslation('organizations');
  const { t } = useTranslationContext();
  const translate: Translate = t;
  const pickerId = useId();
  const [step, setStep] = useState<Step>(1);
  // The organization that stays is never offered as its own duplicate.
  const survivorExcluded = useMemo(() => [props.survivorId], [props.survivorId]);
  const [loserId, setLoserId] = useState<string | null>(null);
  const [loserName, setLoserName] = useState<string>('');
  const [preview, setPreview] = useState<PreviewState>({ kind: 'idle' });
  const [fieldChoices, setFieldChoices] = useState<Record<string, RecordMergeChoice>>({});
  const [customFieldChoices, setCustomFieldChoices] = useState<Record<string, RecordMergeChoice>>({});
  const [acknowledged, setAcknowledged] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  // `specs/193-admin-form-extensions/` D-300.28 — values the start refused under
  // this deployment's field rules, marked on their rows of the review step.
  const [fieldRefusals, setFieldRefusals] = useState<MergeFieldRefusals | null>(null);
  // `specs/223-project-value-and-parties/` FR-046 — chosen custom-field values the
  // definitions refuse (a value that is not a web address), marked on their rows.
  const [customFieldRefusals, setCustomFieldRefusals] = useState<Readonly<Record<string, string>> | null>(null);

  const loadPreview = useCallback(async (id: string): Promise<void> => {
    setPreview({ kind: 'loading' });
    try {
      const answer = await organizationMergesApi.preview(props.survivorId, id);
      // Asked only when the preview names a group; it never fails (an id stands in for a name it lacks).
      const groups = customerGroupIdsOf(answer).length > 0 ? await customerGroupNames() : new Map<string, string>();
      setFieldChoices(initialFieldChoices(answer));
      setCustomFieldChoices(Object.fromEntries(answer.customFields.map((f) => [f.key, f.default])));
      setPreview({ kind: 'ready', preview: answer, customerGroupNames: groups });
    } catch (err) {
      setPreview({ kind: 'error', message: err instanceof ApiError ? err.envelope.error.message : own('merge.flow.previewError') });
    }
  }, [props.survivorId, own]);

  const review = (): void => {
    if (loserId === null) return;
    setStep(2);
    setAcknowledged(false);
    setStartError(null);
    // The marks of a refused start belong to the pair it was refused for: another duplicate starts clean.
    setFieldRefusals(null);
    setCustomFieldRefusals(null);
    void loadPreview(loserId);
    // The duplicate's name, for the sentences that follow; the preview carries values, not names.
    void apiClient
      .get<{ data?: { name?: string } }>(`/api/v1/admin/organizations/${loserId}`)
      .then((res) => setLoserName(typeof res.data?.name === 'string' ? res.data.name : ''))
      .catch(() => setLoserName(''));
  };

  const ready = preview.kind === 'ready' ? preview.preview : null;
  const startable = canStart(ready);

  const start = async (): Promise<void> => {
    if (loserId === null || !startable || !acknowledged) return;
    setStarting(true);
    setStartError(null);
    setFieldRefusals(null);
    setCustomFieldRefusals(null);
    try {
      const merge = await organizationMergesApi.start(props.survivorId, {
        loserId,
        fieldChoices: fieldChoices as Partial<Record<OrganizationMergeFieldCode, RecordMergeChoice>>,
        customFieldChoices,
        acknowledgeIrreversible: true,
      });
      props.onStarted(merge);
    } catch (err) {
      // Only the rows the review step shows can be marked; a refusal that names
      // none of them is said here, where the start failed.
      const offered = new Set(ready?.fields.map((field) => field.code) ?? []);
      const refused =
        err instanceof ApiError
          ? mergeFieldRefusals(err.envelope.error, own('merge.flow.fieldRefused.forbidden'), offered)
          : null;
      const refusedCustom =
        err instanceof ApiError
          ? mergeCustomFieldRefusals(err.envelope.error, new Set(ready?.customFields.map((field) => field.key) ?? []))
          : null;
      if (refusedCustom !== null) {
        // The same remedy as a field rule's refusal: change the choice on the review step.
        setCustomFieldRefusals(refusedCustom);
        setAcknowledged(false);
        setStep(2);
      } else if (refused !== null) {
        // The choices are made on the review step, so the remedy is there; the
        // review step moves focus to the refusal's summary (the Start button
        // focus was on unmounts with this step).
        setFieldRefusals(refused);
        setAcknowledged(false);
        setStep(2);
      } else {
        setStartError(err instanceof ApiError ? err.envelope.error.message : own('merge.flow.startError'));
      }
    } finally {
      setStarting(false);
    }
  };

  const stepClass = (n: Step): string => (step === n ? 'font-medium text-foreground' : 'text-muted-foreground');
  const duplicate = loserName.length > 0 ? loserName : own('merge.flow.theDuplicate');

  return (
    <div className="grid gap-4">
      <ol className="flex flex-wrap items-center gap-3 text-sm" aria-label={own('merge.flow.steps')}>
        {([1, 2, 3] as const).map((n, i) => (
          <li key={n} className={`flex items-center gap-3 ${stepClass(n)}`} aria-current={step === n ? 'step' : undefined}>
            {i > 0 ? <ArrowRight aria-hidden="true" className="size-3 text-muted-foreground" /> : null}
            {own(n === 1 ? 'merge.flow.step.choose' : n === 2 ? 'merge.flow.step.review' : 'merge.flow.step.confirm')}
          </li>
        ))}
      </ol>

      {step === 1 ? (
        <div className="grid gap-4 md:max-w-md">
          <p className="text-sm text-muted-foreground">{own('merge.flow.intro', { survivor: props.survivorName })}</p>
          <div className="grid gap-1.5">
            <Label htmlFor={pickerId}>{own('merge.flow.picker')}</Label>
            <OrganizationPicker
              id={pickerId}
              ariaLabel={own('merge.flow.picker')}
              kind="company"
              excludeIds={survivorExcluded}
              value={loserId}
              onChange={(id): void => {
                setLoserId(id);
                setLoserName('');
              }}
              placeholder={own('merge.flow.pickerPlaceholder')}
              clearable
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" onClick={props.onCancel}>
              {t('core', 'common.action.cancel')}
            </Button>
            <Button type="button" disabled={loserId === null} onClick={review}>
              {own('merge.flow.next')}
            </Button>
          </div>
        </div>
      ) : null}

      {step === 2 ? (
        <div className="grid gap-4" aria-busy={preview.kind === 'loading' ? true : undefined}>
          {preview.kind === 'loading' || preview.kind === 'idle' ? (
            <div className="grid gap-2" aria-label={own('merge.flow.loading')}>
              <Skeleton className="h-6 w-1/2" />
              <Skeleton className="h-24 w-full" />
            </div>
          ) : null}
          {preview.kind === 'error' ? (
            <Alert variant="destructive">
              <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
                {preview.message}
                <Button type="button" variant="outline" size="sm" onClick={(): void => void (loserId && loadPreview(loserId))}>
                  {t('core', 'common.action.retry')}
                </Button>
              </AlertDescription>
            </Alert>
          ) : null}
          {ready !== null ? (
            <PreviewReview
              preview={ready}
              customerGroupNames={preview.kind === 'ready' ? preview.customerGroupNames : undefined}
              survivorName={props.survivorName}
              loserName={duplicate}
              fieldChoices={fieldChoices}
              customFieldChoices={customFieldChoices}
              onFieldChoice={(code, choice): void => {
                setFieldChoices((c) => ({ ...c, [code]: choice }));
                // A changed choice is the remedy for its refusal: the start asks again.
                setFieldRefusals((current) => {
                  if (current === null || current.fields[code] === undefined) return current;
                  const { [code]: _resolved, ...fields } = current.fields;
                  return { ...current, fields };
                });
              }}
              refusals={fieldRefusals}
              customFieldRefusals={customFieldRefusals}
              onCustomFieldChoice={(key, choice): void => {
                setCustomFieldChoices((c) => ({ ...c, [key]: choice }));
                setCustomFieldRefusals((current) => {
                  if (current === null || current[key] === undefined) return current;
                  const { [key]: _resolved, ...rest } = current;
                  return Object.keys(rest).length > 0 ? rest : null;
                });
              }}
              translate={translate}
            />
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" onClick={(): void => setStep(1)}>
              {t('core', 'common.action.back')}
            </Button>
            <Button type="button" disabled={!startable} onClick={(): void => setStep(3)}>
              {own('merge.flow.next')}
            </Button>
            {ready !== null && !startable ? (
              <span className="text-sm text-muted-foreground">{own('merge.flow.cannotContinue')}</span>
            ) : null}
            {fieldRefusals?.union ? (
              // After a refused start: nothing on this screen changes the combined
              // list, so going on starts a merge that is refused again until it is
              // fixed elsewhere. Before a start (#2169) the union row's own notice
              // names the remedy, a holder of the permission, so this is not said.
              <span className="text-sm text-muted-foreground">{own('merge.flow.union.notHere')}</span>
            ) : null}
          </div>
        </div>
      ) : null}

      {step === 3 && ready !== null ? (
        <div className="grid gap-4">
          <Alert variant="warning">
            <AlertTriangle aria-hidden="true" />
            <AlertTitle>{own('merge.confirm.title', { loser: duplicate, survivor: props.survivorName })}</AlertTitle>
            <AlertDescription>
              <p>{own('merge.confirm.what', { count: totalMoving(ready), survivor: props.survivorName, loser: duplicate })}</p>
              <p>{own('merge.confirm.irreversible')}</p>
            </AlertDescription>
          </Alert>
          {Object.entries(fieldChoices).some(([, c]) => c === 'loser') ? (
            <p className="text-sm">
              {own('merge.confirm.fromDuplicate', {
                fields: Object.entries(fieldChoices)
                  .filter(([, c]) => c === 'loser')
                  .map(([code]) => own(`merge.field.${code}`))
                  .join(', '),
              })}
            </p>
          ) : null}
          <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
            <Checkbox checked={acknowledged} onChange={(e): void => setAcknowledged(e.target.checked)} />
            {own('merge.flow.acknowledge')}
          </label>
          {startError !== null ? (
            <Alert variant="destructive">
              <AlertDescription>{startError}</AlertDescription>
            </Alert>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" disabled={starting} onClick={(): void => setStep(2)}>
              {t('core', 'common.action.back')}
            </Button>
            <Button
              type="button"
              disabled={!acknowledged || starting}
              aria-busy={starting ? true : undefined}
              onClick={(): void => void start()}
            >
              {own('merge.flow.start')}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

interface PreviewReviewProps {
  readonly preview: OrganizationMergePreview;
  /** Customer group id → name; a group it does not hold shows as its id (#2132). */
  readonly customerGroupNames?: ReadonlyMap<string, string> | undefined;
  readonly survivorName: string;
  readonly loserName: string;
  readonly fieldChoices: Readonly<Record<string, RecordMergeChoice>>;
  readonly customFieldChoices: Readonly<Record<string, RecordMergeChoice>>;
  readonly onFieldChoice: (code: string, choice: RecordMergeChoice) => void;
  readonly onCustomFieldChoice: (key: string, choice: RecordMergeChoice) => void;
  /** What the start refused under this deployment's field rules (D-300.28). */
  readonly refusals: MergeFieldRefusals | null;
  /** Custom-field key → why the start refused its chosen value (FR-046). */
  readonly customFieldRefusals: Readonly<Record<string, string>> | null;
  readonly translate: Translate;
}

/** The preview: refusals and the incomplete notice first, then what moves, then the value choices. */
function PreviewReview(props: PreviewReviewProps): ReactNode {
  const own = useTranslation('organizations');
  const { preview, translate } = props;
  const lookups = { translate, customerGroupNames: props.customerGroupNames };
  const incomplete = incompleteModules(preview);
  const undeclared = undeclaredReferencesText(preview);
  const otherRefusals = preview.refusals.filter((r) => r.code !== 'RECORD_MERGE_PARTICIPATION_INCOMPLETE');
  const participants = useMemo(
    () =>
      preview.participants.filter(shownInPreview).map((p) => ({
        ...p,
        moving: participantCounts(p),
        name: isHostStep(p) ? own('merge.step.hostStructure') : participantLabel(translate, p.moduleId, p.key),
      })),
    [preview.participants, translate, own],
  );

  const refused = props.refusals !== null && (Object.keys(props.refusals.fields).length > 0 || props.refusals.union !== null);
  const customRefused = props.customFieldRefusals !== null;
  // #2169 — the combined e-mails the admin may not change, said before the
  // start; the start's own refusal of them, once there is one, takes the row.
  const union = props.refusals?.union ?? null;
  const unionNotice = union === null ? emailUnionNotice(preview) : null;
  const unionRow =
    union !== null ? (
      <UnionRow message={union.message} permission={union.permission} translate={translate} />
    ) : unionNotice !== null ? (
      <UnionRow message={null} permission={unionNotice.permission} translate={translate} />
    ) : null;
  // The refused start unmounted the button focus was on, and this step mounts
  // with its messages already in place, which no live region announces. Focus
  // goes to the summary, which is read once on focus: it is not a live region
  // (WCAG 2.2 SC 2.4.3, 4.1.3).
  const summaryRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (props.refusals !== null || props.customFieldRefusals !== null) summaryRef.current?.focus();
  }, [props.refusals, props.customFieldRefusals]);
  return (
    <div className="grid gap-4">
      {refused || customRefused ? (
        <Alert variant="destructive" live="off" ref={summaryRef} tabIndex={-1} className="focus-visible:outline-none">
          <AlertTitle>{own('merge.flow.fieldRefused.title')}</AlertTitle>
          <AlertDescription>{own(refused ? 'merge.flow.fieldRefused.body' : 'merge.flow.customFieldRefused.body')}</AlertDescription>
        </Alert>
      ) : null}
      {otherRefusals.length > 0 ? (
        <Alert variant="destructive">
          <AlertTitle>{own('merge.flow.refused.title')}</AlertTitle>
          <AlertDescription>
            <ul className="list-disc pl-5">
              {otherRefusals.map((refusal, i) => (
                <li key={`${refusal.code}-${i}`}>{refusalMessage(translate, refusal)}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}
      {incomplete.length > 0 ? (
        <Alert variant="warning">
          <AlertTitle>{own('merge.flow.incomplete.title')}</AlertTitle>
          <AlertDescription>
            <p>
              {own('merge.flow.incomplete.body', { modules: incomplete.map((id) => moduleName(translate, id)).join(', ') })}
            </p>
            {undeclared !== '' ? (
              <>
                <p>{own('merge.flow.incomplete.passOn')}</p>
                <p className="break-words font-mono text-xs">{own('merge.flow.incomplete.instruction', { references: undeclared })}</p>
              </>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      <EditorSection title={own('merge.preview.moves.title', { survivor: props.survivorName })}>
        {participants.length === 0 ? (
          <p className="text-sm text-muted-foreground">{own('merge.preview.moves.none')}</p>
        ) : (
          <ul className="divide-y text-sm">
            {participants.map((p) => (
              <li key={`${p.moduleId}:${p.key}`} className="grid gap-1 py-2">
                <div className="flex items-center justify-between gap-3">
                  <span>{p.name}</span>
                  <span className="tabular-nums">{p.moving.visible}</span>
                </div>
                {p.moving.deleted > 0 ? (
                  <p className="text-xs text-muted-foreground">{own('merge.preview.moves.deleted', { count: p.moving.deleted })}</p>
                ) : null}
                {p.conflicts.map((c, i) => (
                  <p key={`c${i}`} className="text-xs text-muted-foreground">
                    {c.resolution === MERGE_CONFLICT_UNRESOLVABLE
                      ? noticeMessage(translate, 'conflict', p.moduleId, c)
                      : own('merge.preview.conflict', {
                          conflict: noticeMessage(translate, 'conflict', p.moduleId, c),
                          resolution: c.resolution,
                        })}
                  </p>
                ))}
                {p.warnings.map((w, i) => (
                  <p key={`w${i}`} className="flex items-center gap-1 text-xs text-[var(--warn-soft-fg)]">
                    <AlertTriangle aria-hidden="true" className="size-3" />
                    <span className="sr-only">{own('merge.preview.warning')}: </span>
                    <span>{noticeMessage(translate, 'warning', p.moduleId, w)}</span>
                  </p>
                ))}
              </li>
            ))}
          </ul>
        )}
      </EditorSection>

      {preview.fields.length > 0 || preview.customFields.length > 0 || unionRow !== null ? (
        <EditorSection title={own('merge.preview.values.title')}>
          <p className="text-sm text-muted-foreground">{own('merge.preview.values.hint')}</p>
          <div className="grid gap-4">
            {preview.fields.map((field) => (
              <ValueChoice
                key={field.code}
                locked={isLockedField(field) ? own('merge.flow.fieldRefused.forbidden') : undefined}
                name={`merge-field-${field.code}`}
                label={own(`merge.field.${field.code}`)}
                survivor={fieldValueText(field.code, field.survivor, own, lookups)}
                loser={fieldValueText(field.code, field.loser, own, lookups)}
                survivorName={props.survivorName}
                loserName={props.loserName}
                value={props.fieldChoices[field.code] ?? field.default}
                onChange={(choice): void => props.onFieldChoice(field.code, choice)}
                error={props.refusals?.fields[field.code]}
              />
            ))}
            {unionRow}
            {preview.customFields.map((field) => (
              <ValueChoice
                key={field.key}
                name={`merge-custom-${field.key}`}
                label={field.key}
                survivor={fieldValueText(field.key, field.survivor, own)}
                loser={fieldValueText(field.key, field.loser, own)}
                survivorName={props.survivorName}
                loserName={props.loserName}
                value={props.customFieldChoices[field.key] ?? field.default}
                onChange={(choice): void => props.onCustomFieldChoice(field.key, choice)}
                error={props.customFieldRefusals?.[field.key]}
              />
            ))}
          </div>
        </EditorSection>
      ) : (
        <p className="text-sm text-muted-foreground">{own('merge.preview.values.none')}</p>
      )}
    </div>
  );
}

/** One differing value: keep the survivor's or take the duplicate's. The whole row is the target (Fitts). */
function ValueChoice(props: {
  name: string;
  label: string;
  survivor: string | null;
  loser: string | null;
  survivorName: string;
  loserName: string;
  value: RecordMergeChoice;
  onChange: (choice: RecordMergeChoice) => void;
  /** The start's refusal of this row's chosen value (D-300.28). */
  error?: string | undefined;
  /**
   * Why the duplicate's value cannot be taken (T107): the row keeps the
   * survivor's value and its other option is disabled.
   */
  locked?: string | undefined;
}): ReactNode {
  const own = useTranslation('organizations');
  const labelId = useId();
  const errorId = `${labelId}-error`;
  const lockedId = `${labelId}-locked`;
  const locked = props.locked !== undefined;
  // *Keep the survivor's value* removes itself; focus goes to the value it chose.
  const survivorRef = useRef<HTMLInputElement>(null);
  const option = (choice: RecordMergeChoice, from: string, text: string | null): ReactNode => (
    <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-md border px-3 py-2 text-sm has-[:checked]:border-primary has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-60">
      <input
        type="radio"
        ref={choice === 'survivor' ? survivorRef : undefined}
        className="mt-1 accent-primary"
        name={props.name}
        checked={locked ? choice === 'survivor' : props.value === choice}
        disabled={locked && choice === 'loser'}
        onChange={(): void => {
          if (!locked) props.onChange(choice);
        }}
        {...(props.error !== undefined && props.value === choice ? { 'aria-invalid': true, 'aria-describedby': errorId } : {})}
      />
      <span className="grid gap-0.5">
        <span className="text-xs text-muted-foreground">{from}</span>
        <span>{text ?? own('merge.value.empty')}</span>
      </span>
    </label>
  );
  return (
    <div className="grid gap-1.5">
      <p id={labelId} className="text-sm font-medium">
        {props.label}
      </p>
      <div
        role="radiogroup"
        aria-labelledby={labelId}
        {...(locked ? { 'aria-describedby': lockedId } : {})}
        className="grid gap-2 sm:grid-cols-2"
      >
        {option('survivor', own('merge.value.from', { name: props.survivorName }), props.survivor)}
        {option('loser', own('merge.value.from', { name: props.loserName }), props.loser)}
      </div>
      {locked ? (
        <p id={lockedId} className="flex items-start gap-1 text-xs text-muted-foreground">
          <Lock aria-hidden="true" className="mt-px size-3.5 shrink-0" />
          <span>{props.locked}</span>
        </p>
      ) : null}
      {/* Mounted with the row, so a message that changes while the row is shown is
          announced (WCAG 2.2 SC 4.1.3); a refusal the step mounts with is read
          from its summary, which takes focus. */}
      <p id={errorId} aria-live="polite" className={props.error !== undefined ? 'flex items-start gap-1 text-xs font-medium text-destructive' : 'text-xs'}>
        {props.error !== undefined ? (
          <>
            <AlertCircle aria-hidden="true" className="mt-px size-3.5 shrink-0" />
            <span>{props.error}</span>
          </>
        ) : null}
      </p>
      {props.error !== undefined && props.value !== 'survivor' ? (
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={(): void => {
              props.onChange('survivor');
              survivorRef.current?.focus();
            }}
          >
            {own('merge.flow.fieldRefused.keepSurvivor')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * The order-confirmation e-mails are never a choice: the survivor takes both
 * lists. A start that refused the combined list shows it read-only, with the
 * remedy that fits the refusal (`specs/193-admin-form-extensions/` D-300.28);
 * so does a preview that said the admin may not change it (issue #2169), before
 * any start, with no refusal message (`message` is `null`) — the start's `403`
 * stays the control.
 */
function UnionRow({
  message,
  permission,
  translate,
}: {
  message: string | null;
  permission: string | null;
  translate: Translate;
}): ReactNode {
  const own = useTranslation('organizations');
  const labelId = useId();
  const remedy =
    permission !== null
      ? own('merge.flow.union.needsPermission', { permission: permissionLabel(translate, permission) })
      : message !== null
        ? own('merge.flow.union.fixRecipients')
        : own('merge.flow.fieldRefused.forbidden');
  return (
    <div className="grid gap-1.5" role="group" aria-labelledby={labelId}>
      <p id={labelId} className="text-sm font-medium">
        {own('merge.flow.union.label')}
      </p>
      <p className="text-xs text-muted-foreground">{own('merge.flow.union.hint')}</p>
      {message !== null ? (
        <>
          <p className="flex items-start gap-1 text-xs font-medium text-destructive">
            <AlertCircle aria-hidden="true" className="mt-px size-3.5 shrink-0" />
            <span>{message}</span>
          </p>
          <p className="text-sm">{remedy}</p>
        </>
      ) : (
        <p className="flex items-start gap-1 text-sm">
          <Lock aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
          <span>{remedy}</span>
        </p>
      )}
    </div>
  );
}
