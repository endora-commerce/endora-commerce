import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  ERROR_CODES,
  opportunityStatusCodeSchema,
  type CreateOpportunityStatusRequest,
  type OpportunityStageKind,
  type OpportunityWorkflowStatus,
  type UpdateOpportunityStatusRequest,
} from '@endora-commerce/contracts';
import {
  Alert,
  AlertDescription,
  Button,
  Checkbox,
  ColorPicker,
  HelpTip,
  Input,
  Label,
  Select,
} from '@endora-commerce/admin-kit/ui';
import { ApiError, useDerivedKey, useModulePresence } from '@endora-commerce/admin-kit/lib';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { LocalizedTextFields, ModalDialog, useTranslationLanguageOffer } from '@endora-commerce/admin-kit/components';
import { errorMessage, workflowStatusLabel } from '../../lib/labels.js';

const KINDS: readonly OpportunityStageKind[] = ['open', 'won', 'lost'];

const DEFAULT_COLOR = '#64748b';

/** The longest code `opportunityStatusCodeSchema` accepts. */
const CODE_MAX_LENGTH = 64;

/** Whether the server refused a create because the code is taken. */
function isCodeTaken(error: unknown): boolean {
  return error instanceof ApiError && error.envelope.error.code === ERROR_CODES.CRM_STATUS_CODE_TAKEN;
}

export type StatusDialogSubmit =
  | { mode: 'create'; body: CreateOpportunityStatusRequest }
  | { mode: 'edit'; code: string; body: UpdateOpportunityStatusRequest };

export interface StatusDialogProps {
  /** The status being edited, or `null` to add one. */
  status: OpportunityWorkflowStatus | null;
  /** Where a new status lands: after the last one. The order is changed on the list (issue #1560). */
  nextWeight: number;
  /** The codes already in the workflow: a new status may not reuse one. */
  takenCodes: readonly string[];
  language: string;
  /** Resolves when the write was accepted; a rejection is shown in the dialog. */
  onSubmit: (submit: StatusDialogSubmit) => Promise<void>;
  onClose: () => void;
}

/**
 * Drop the languages left blank: the schema refuses an empty name. Every other
 * language of the map is sent, the ones the form does not draw included, so a
 * save keeps them: the server replaces the whole map.
 */
function cleanNames(names: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(names)
      .map(([language, value]) => [language, value.trim()] as const)
      .filter(([, value]) => value.length > 0),
  );
}

/** A field the dialog refuses before the server, focused once its error is shown. */
type RefusedField = 'code' | 'name' | 'threshold' | 'probability';

/** The threshold's and the probability's bounds (`contracts/admin-api.md` §2). */
const THRESHOLD_MIN = 1;
const THRESHOLD_MAX = 365;
const PROBABILITY_MIN = 0;
const PROBABILITY_MAX = 100;

/**
 * A typed whole number within `[min, max]`; `null` for an empty field; `undefined` for anything
 * else, which the dialog refuses before the server does. A trailing `%` or unit word ("40%",
 * "7 days", "7 dni") is what the label already says, and is let through (Postel's Law).
 */
function wholeNumber(text: string, min: number, max: number): number | null | undefined {
  const trimmed = text.trim().replace(/\s*(?:%|\p{L}+\.?)$/u, '');
  if (text.trim() !== '' && trimmed === '') return undefined;
  if (trimmed === '') return null;
  if (!/^\d+$/.test(trimmed)) return undefined;
  const value = Number(trimmed);
  return value >= min && value <= max ? value : undefined;
}

function sameNames(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) if ((a[key] ?? '') !== (b[key] ?? '')) return false;
  return true;
}

/**
 * Add or edit one status: its code (on create only — it is immutable; derived
 * from the default name until edited, normalised on blur, a taken one refused
 * rather than suffixed — issue #1560, the architect ruling on #512), its
 * names, whether it is open or closes an Opportunity as won or lost, whether
 * new Opportunities start in it, and its colour. A new status goes last; the
 * order is changed on the list, one batch reorder per move (issue #1560).
 *
 * An edit sends **only what changed**. The server refuses a change of `kind`
 * while Opportunities are in the status, and a body that restated an unchanged
 * `kind` would make every rename of such a status look like that refusal.
 */
export function StatusDialog(props: StatusDialogProps): ReactNode {
  const { status, onSubmit, onClose } = props;
  const t = useTranslation('crm');
  const tCore = useTranslation('core');
  const fieldId = useId();

  const [code, setCode] = useState(status?.code ?? '');
  const [defaultName, setDefaultName] = useState(status?.defaultName ?? '');
  const [names, setNames] = useState<Record<string, string>>({ ...(status?.name ?? {}) });
  // Issue #2583 (owner ruling of 2026-12-15, superseding the Admin UI's own two languages): a
  // field per language enabled on the Languages screen, then any other language the status holds.
  const nameOffer = useTranslationLanguageOffer(Object.keys(status?.name ?? {}));
  const [kind, setKind] = useState<OpportunityStageKind>(status?.kind ?? 'open');
  // `specs/209-quote-led-crm/` FR-056 — `closed` (no outcome) is offered only in quote-led mode,
  // where a quote's progress uses it; a stage that already has it keeps showing it.
  const quoteLed = useModulePresence().surfaceFlag('crm.quote_led_mode') === true;
  const kindsOffered: readonly OpportunityStageKind[] =
    quoteLed || status?.kind === 'closed' ? [...KINDS, 'closed'] : KINDS;
  const [isInitial, setIsInitial] = useState(status?.isInitial ?? false);
  const [color, setColor] = useState(status?.color ?? DEFAULT_COLOR);
  // `specs/224-crm-stalled-opportunities/` FR-010, FR-014 — on an open status only.
  const [threshold, setThreshold] = useState(status?.stallThresholdDays?.toString() ?? '');
  const [probability, setProbability] = useState(status?.winProbability?.toString() ?? '');
  const [thresholdError, setThresholdError] = useState<string | null>(null);
  const [probabilityError, setProbabilityError] = useState<string | null>(null);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const codeInputRef = useRef<HTMLInputElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const thresholdInputRef = useRef<HTMLInputElement>(null);
  const probabilityInputRef = useRef<HTMLInputElement>(null);
  /**
   * The first field refused, and a count bumped on every refusal — so focus moves to it once its
   * error is rendered, and again on a second refusal of the same field (WCAG 3.3.1). Its error is
   * then read as part of its description.
   */
  const [refusal, setRefusal] = useState<{ field: RefusedField; count: number } | null>(null);
  const codeField = useDerivedKey({
    source: defaultName,
    value: code,
    onChange: (next): void => {
      setCode(next);
      setCodeError(null);
    },
    separator: '_',
    maxLength: CODE_MAX_LENGTH,
    enabled: status === null,
  });

  useEffect(() => {
    if (refusal === null) return;
    const target = {
      code: codeInputRef,
      name: nameInputRef,
      threshold: thresholdInputRef,
      probability: probabilityInputRef,
    }[refusal.field];
    target.current?.focus();
  }, [refusal]);

  const focusRefused = (field: RefusedField): void =>
    setRefusal((previous) => ({ field, count: (previous?.count ?? 0) + 1 }));

  const refuseCode = (sentence: string): void => {
    setCodeError(sentence);
    focusRefused('code');
  };

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    // Enter in the code field submits without a blur: normalise here too.
    const trimmedCode = codeField.commit().trim();
    const trimmedName = defaultName.trim();
    let nextCodeError: string | null = null;
    if (status === null) {
      if (!opportunityStatusCodeSchema.safeParse(trimmedCode).success) nextCodeError = t('workflow.error.code');
      else if (props.takenCodes.includes(trimmedCode)) nextCodeError = t('workflow.error.codeTaken');
    }
    const nextNameError = trimmedName.length === 0 ? t('workflow.error.name') : null;
    setNameError(nextNameError);
    setCodeError(nextCodeError);
    // A closed kind carries neither: the fields are gone, and the server clears both (FR-013).
    const open = kind === 'open';
    const thresholdDays = open ? wholeNumber(threshold, THRESHOLD_MIN, THRESHOLD_MAX) : null;
    const winProbability = open ? wholeNumber(probability, PROBABILITY_MIN, PROBABILITY_MAX) : null;
    setThresholdError(thresholdDays === undefined ? t('workflow.error.stallThresholdDays') : null);
    setProbabilityError(winProbability === undefined ? t('workflow.error.winProbability') : null);
    // Focus goes to the first refused field, in the order the form shows them.
    const firstRefused: RefusedField | null = nextCodeError
      ? 'code'
      : nextNameError
        ? 'name'
        : thresholdDays === undefined
          ? 'threshold'
          : winProbability === undefined
            ? 'probability'
            : null;
    if (firstRefused !== null) {
      focusRefused(firstRefused);
      return;
    }
    const cleanedNames = cleanNames(names);

    let payload: StatusDialogSubmit;
    if (status === null) {
      payload = {
        mode: 'create',
        body: {
          code: trimmedCode,
          defaultName: trimmedName,
          name: cleanedNames,
          kind,
          weight: props.nextWeight,
          color,
          ...(isInitial ? { isInitial: true } : {}),
          ...(open && thresholdDays !== null ? { stallThresholdDays: thresholdDays } : {}),
          ...(open && winProbability !== null ? { winProbability } : {}),
        },
      };
    } else {
      const body: UpdateOpportunityStatusRequest = {};
      if (trimmedName !== status.defaultName) body.defaultName = trimmedName;
      if (!sameNames(cleanedNames, status.name)) body.name = cleanedNames;
      if (kind !== status.kind) body.kind = kind;
      if (isInitial && !status.isInitial) body.isInitial = true;
      if (color.toLowerCase() !== status.color.toLowerCase()) body.color = color;
      if (open && thresholdDays !== (status.stallThresholdDays ?? null)) body.stallThresholdDays = thresholdDays;
      if (open && winProbability !== (status.winProbability ?? null)) body.winProbability = winProbability;
      if (Object.keys(body).length === 0) {
        onClose();
        return;
      }
      payload = { mode: 'edit', code: status.code, body };
    }

    setBusy(true);
    setSubmitError(null);
    try {
      await onSubmit(payload);
      onClose();
    } catch (error) {
      setBusy(false);
      if (status === null && isCodeTaken(error)) {
        refuseCode(t('workflow.error.codeTaken'));
        return;
      }
      setSubmitError(errorMessage(error, t('workflow.error.save'), t));
    }
  };

  const title =
    status === null
      ? t('workflow.dialog.createTitle')
      : t('workflow.dialog.editTitle', { name: workflowStatusLabel(status, props.language) });

  return (
    <ModalDialog title={title} onClose={onClose} busy={busy}>
      <form className="space-y-4" noValidate onSubmit={(event): void => void submit(event)}>
        {submitError ? (
          <Alert variant="destructive">
            <AlertDescription>{submitError}</AlertDescription>
          </Alert>
        ) : null}

        {status === null ? (
          <div className="space-y-1">
            <Label htmlFor={`${fieldId}-code`}>{t('workflow.field.code')}</Label>
            <Input
              ref={codeInputRef}
              id={`${fieldId}-code`}
              value={code}
              autoComplete="off"
              spellCheck={false}
              className="font-mono"
              aria-invalid={codeError !== null}
              aria-describedby={`${fieldId}-code-hint`}
              onChange={codeField.onChange}
              onBlur={codeField.onBlur}
            />
            <p
              id={`${fieldId}-code-hint`}
              className={codeError ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}
            >
              {codeError ?? t('workflow.field.codeHint')}
            </p>
          </div>
        ) : null}

        <div className="space-y-1">
          <Label htmlFor={`${fieldId}-name`}>{t('workflow.field.defaultName')}</Label>
          <Input
            ref={nameInputRef}
            id={`${fieldId}-name`}
            value={defaultName}
            aria-invalid={nameError !== null}
            aria-describedby={nameError ? `${fieldId}-name-error` : undefined}
            onChange={(event): void => setDefaultName(event.target.value)}
          />
          {nameError ? (
            <p id={`${fieldId}-name-error`} className="text-xs text-destructive">
              {nameError}
            </p>
          ) : null}
        </div>

        <LocalizedTextFields
          idBase={`${fieldId}-names`}
          source="translationLanguages"
          offer={nameOffer}
          values={names}
          maxLength={120}
          hint={t('workflow.field.nameHint')}
          fieldLabel={(language): string => t('workflow.field.nameIn', { language })}
          onChange={(language, value): void => setNames((previous) => ({ ...previous, [language]: value }))}
        />

        <div className="space-y-1">
          <Label htmlFor={`${fieldId}-kind`}>{t('workflow.field.kind')}</Label>
          <Select
            id={`${fieldId}-kind`}
            value={kind}
            aria-describedby={`${fieldId}-kind-hint`}
            onChange={(event): void => {
              setKind(event.target.value as OpportunityStageKind);
              // The two fields go with an open kind, and their refusals with them.
              setThresholdError(null);
              setProbabilityError(null);
            }}
          >
            {kindsOffered.map((option) => (
              <option key={option} value={option}>
                {t(`workflow.kind.${option}`)}
              </option>
            ))}
          </Select>
          <p id={`${fieldId}-kind-hint`} className="text-xs text-muted-foreground">
            {t('workflow.field.kindHint')}
          </p>
        </div>

        {kind === 'open' ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1">
              <div className="flex items-center gap-1.5">
                <Label id={`${fieldId}-threshold-label`} htmlFor={`${fieldId}-threshold`}>
                  {t('workflow.field.stallThresholdDays')}
                </Label>
                <HelpTip subjectId={`${fieldId}-threshold-label`}>{t('workflow.field.stallThresholdHelp')}</HelpTip>
              </div>
              <Input
                ref={thresholdInputRef}
                id={`${fieldId}-threshold`}
                inputMode="numeric"
                value={threshold}
                aria-invalid={thresholdError !== null}
                aria-describedby={
                  thresholdError ? `${fieldId}-threshold-hint ${fieldId}-threshold-error` : `${fieldId}-threshold-hint`
                }
                onChange={(event): void => setThreshold(event.target.value)}
              />
              <p id={`${fieldId}-threshold-hint`} className="text-xs text-muted-foreground">
                {t('workflow.field.stallThresholdHint')}
              </p>
              {thresholdError ? (
                <p id={`${fieldId}-threshold-error`} className="text-xs text-destructive">
                  {thresholdError}
                </p>
              ) : null}
            </div>
            <div className="space-y-1">
              <Label htmlFor={`${fieldId}-probability`}>{t('workflow.field.winProbability')}</Label>
              <Input
                ref={probabilityInputRef}
                id={`${fieldId}-probability`}
                inputMode="numeric"
                value={probability}
                aria-invalid={probabilityError !== null}
                aria-describedby={
                  probabilityError
                    ? `${fieldId}-probability-hint ${fieldId}-probability-error`
                    : `${fieldId}-probability-hint`
                }
                onChange={(event): void => setProbability(event.target.value)}
              />
              <p id={`${fieldId}-probability-hint`} className="text-xs text-muted-foreground">
                {t('workflow.field.winProbabilityHint')}
              </p>
              {probabilityError ? (
                <p id={`${fieldId}-probability-error`} className="text-xs text-destructive">
                  {probabilityError}
                </p>
              ) : null}
            </div>
          </div>
        ) : null}

        <div className="space-y-1">
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={isInitial}
              // The start status cannot be unmarked: the workflow needs one, so
              // it moves only by marking another status.
              disabled={status?.isInitial === true}
              aria-describedby={status?.isInitial ? `${fieldId}-initial-hint` : undefined}
              onChange={(event): void => setIsInitial(event.target.checked)}
            />
            {t('workflow.field.initial')}
          </label>
          {status?.isInitial ? (
            <p id={`${fieldId}-initial-hint`} className="text-xs text-muted-foreground">
              {t('workflow.field.initialLockedHint')}
            </p>
          ) : null}
        </div>

        <div className="space-y-1">
          <span className="block text-sm font-medium leading-none">
            {t('workflow.field.color')}
          </span>
          <ColorPicker
            value={color}
            onChange={setColor}
            label={t('workflow.field.color')}
            customLabel={t('workflow.field.colorCustom')}
          />
        </div>

        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <Button className="min-h-11 sm:min-h-9" type="button" variant="outline" disabled={busy} onClick={onClose}>
            {tCore('common.action.cancel')}
          </Button>
          <Button className="min-h-11 sm:min-h-9" type="submit" disabled={busy} aria-busy={busy}>
            {busy ? tCore('common.state.saving') : tCore('common.action.save')}
          </Button>
        </div>
      </form>
    </ModalDialog>
  );
}
