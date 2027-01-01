import { useId, useState, type FormEvent, type ReactNode } from 'react';
import {
  TASK_STATUS_NAME_MAX,
  taskPriorityCodeSchema,
  type CreateTaskPriorityBody,
  type TaskPriorityConfig,
  type UpdateTaskPriorityBody,
} from '@endora-commerce/contracts';
import { ApiError, useDerivedKey, useFocusFirstInvalid } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription, Button, ColorPicker, Input, Label } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { LocalizedTextFields, ModalDialog, useTranslationLanguageOffer } from '@endora-commerce/admin-kit/components';
import { errorMessage, workflowStatusName } from '../../lib/labels.js';
import { DEFAULT_NAME_LANGUAGE, englishFirst, namesToSave, sameNames } from '../../lib/names.js';

const DEFAULT_COLOR = '#64748b';

/** The filter token for "no priority" — never a priority's code. */
const NO_PRIORITY = 'none';

/** The longest code `taskPriorityCodeSchema` accepts. */
const CODE_MAX_LENGTH = 64;

/** Whether the server refused a create because the code is taken (`priority_code_taken`). */
function isCodeTaken(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.envelope.error.details as { rule?: unknown } | undefined)?.rule === 'priority_code_taken'
  );
}

export type TaskPriorityDialogSubmit =
  | { mode: 'create'; body: CreateTaskPriorityBody }
  | { mode: 'edit'; code: string; body: UpdateTaskPriorityBody };

export interface TaskPriorityDialogProps {
  /** The priority being edited, or `null` to add one. */
  priority: TaskPriorityConfig | null;
  /** Where a new priority lands: after the least urgent one. The order is changed on the list (issue #1560). */
  nextWeight: number;
  /** The codes of the existing priorities: a new one may not reuse one. */
  takenCodes: readonly string[];
  language: string;
  /** Resolves when the write was accepted; a rejection is shown in the dialog. */
  onSubmit: (submit: TaskPriorityDialogSubmit) => Promise<void>;
  onClose: () => void;
}

/**
 * Add or edit one Task priority (`specs/165-task-management/` User Story 9,
 * FR-024, research R-9; the status dialog, the model): its code (on create
 * only — Tasks hold it, so it is immutable; derived from the English name
 * until edited, normalised on blur, a taken one refused rather than suffixed —
 * issue #1560, the architect ruling on #512), its name in every enabled
 * translation language, English required (issue #2583), and its colour. A new priority goes last (least urgent); the order is changed on
 * the list, one batch reorder per move (issue #1560). An edit sends only what
 * changed.
 */
export function TaskPriorityDialog(props: TaskPriorityDialogProps): ReactNode {
  const { priority, onSubmit, onClose } = props;
  const t = useTranslation('tasks');
  const tCore = useTranslation('core');
  const fieldId = useId();

  const [code, setCode] = useState(priority?.code ?? '');
  // The whole stored map, so a language no longer enabled is drawn and sent back (#2583).
  const [names, setNames] = useState<Record<string, string>>(() => ({ ...(priority?.name ?? {}) }));
  const nameOffer = englishFirst(useTranslationLanguageOffer(Object.keys(priority?.name ?? {})));
  const [color, setColor] = useState(priority?.color ?? DEFAULT_COLOR);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const invalid = useFocusFirstInvalid<HTMLFormElement>();
  const codeField = useDerivedKey({
    source: names.en ?? '',
    value: code,
    onChange: (next): void => {
      setCode(next);
      setCodeError(null);
    },
    separator: '_',
    maxLength: CODE_MAX_LENGTH,
    enabled: priority === null,
  });

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    // Enter in the code field submits without a blur: normalise here too.
    const trimmedCode = codeField.commit().trim();
    const saved = namesToSave(names);
    const english = saved[DEFAULT_NAME_LANGUAGE] ?? '';
    const name = { ...saved, en: english };
    let nextCodeError: string | null = null;
    if (priority === null) {
      if (!taskPriorityCodeSchema.safeParse(trimmedCode).success) nextCodeError = t('workflow.error.code');
      else if (trimmedCode === NO_PRIORITY) nextCodeError = t('priorities.error.codeNone');
      else if (props.takenCodes.includes(trimmedCode)) nextCodeError = t('priorities.error.codeTaken');
    }
    // English is the default name, so it alone is required.
    const nextNameError = english.length === 0 ? t('workflow.error.name') : null;
    setCodeError(nextCodeError);
    setNameError(nextNameError);
    if (nextCodeError || nextNameError) {
      invalid.refuse();
      return;
    }

    let payload: TaskPriorityDialogSubmit;
    if (priority === null) {
      payload = { mode: 'create', body: { code: trimmedCode, name, color, weight: props.nextWeight } };
    } else {
      const body: UpdateTaskPriorityBody = {};
      if (!sameNames(name, priority.name)) body.name = name;
      if (color.toLowerCase() !== priority.color.toLowerCase()) body.color = color;
      if (Object.keys(body).length === 0) {
        onClose();
        return;
      }
      payload = { mode: 'edit', code: priority.code, body };
    }

    setBusy(true);
    setSubmitError(null);
    try {
      await onSubmit(payload);
      onClose();
    } catch (error) {
      setBusy(false);
      if (priority === null && isCodeTaken(error)) {
        setCodeError(t('priorities.error.codeTaken'));
        invalid.refuse();
        return;
      }
      setSubmitError(errorMessage(error, t('priorities.error.save')));
    }
  };

  const title =
    priority === null
      ? t('priorities.dialog.createTitle')
      : t('priorities.dialog.editTitle', { name: workflowStatusName(priority, props.language) });

  return (
    <ModalDialog title={title} onClose={onClose} busy={busy}>
      <form ref={invalid.containerRef} className="space-y-4" noValidate onSubmit={(event): void => void submit(event)}>
        {submitError ? (
          <Alert variant="destructive">
            <AlertDescription>{submitError}</AlertDescription>
          </Alert>
        ) : null}

        {priority === null ? (
          <div className="space-y-1">
            <Label htmlFor={`${fieldId}-code`}>{t('workflow.field.code')}</Label>
            <Input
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
            <p id={`${fieldId}-code-hint`} className={codeError ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
              {codeError ?? t('priorities.field.codeHint')}
            </p>
          </div>
        ) : null}

        <LocalizedTextFields
          idBase={`${fieldId}-name`}
          source="translationLanguages"
          offer={nameOffer}
          values={names}
          maxLength={TASK_STATUS_NAME_MAX}
          requireFirst
          // The set needs its English name: the refusal is said at that field, the first.
          error={nameError}
          hint={t('workflow.field.nameHint')}
          fieldLabel={(language): string => tCore('localizedTextFields.nameIn', { language })}
          onChange={(language, value): void => setNames((previous) => ({ ...previous, [language]: value }))}
        />

        <div className="space-y-1">
          <span className="block text-sm font-medium leading-none">{t('workflow.field.color')}</span>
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
