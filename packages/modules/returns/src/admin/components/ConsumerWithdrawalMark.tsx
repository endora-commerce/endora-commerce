import { useId, useRef, useState, type ReactNode } from 'react';
import { ApiError, formatDate, useAuth } from '@endora-commerce/admin-kit/lib';
import { ModalDialog } from '@endora-commerce/admin-kit/components';
import { Alert, AlertDescription, Button, DateInput, InlineStatus, Label, Textarea, useInlineStatus } from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import type { ReturnCaseDetail } from '@endora-commerce/contracts';
import { returnsClient } from '../api/returns-client.js';
import { localDateTimeValue } from '../lib/consent-date.js';

const REASON_MAX = 2000;

/** The refusals only the server can judge; the envelope never translates their `details.code`. */
const REFUSED: ReadonlySet<string> = new Set([
  'received_in_future',
  'received_before_order',
  'personal_data_erased',
  'mark_frozen',
  'case_closed',
]);

type Tr = (key: string, params?: Record<string, string | number>) => string;

function messageOf(err: unknown, tr: Tr, fallback: string): string {
  if (!(err instanceof ApiError)) return fallback;
  const code = (err.envelope.error.details as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' && REFUSED.has(code) ? tr(`mark.refused.${code}`) : err.envelope.error.message;
}

/**
 * Issue #3722 — whether the return is a consumer's withdrawal whose statement
 * came by e-mail or letter, as a row of the case card. It says what the mark
 * does and not who has the right to withdraw: that is the shop's to judge.
 *
 * Shown on a marked case, and on a return that can still be marked. A case the
 * withdrawal function filed says so in its own panel.
 */
export function ConsumerWithdrawalMark(props: {
  rc: ReturnCaseDetail;
  /** The case's status is terminal in the configured graph. */
  closed: boolean;
  /** Reloads the case. */
  onChanged: () => Promise<void>;
}): ReactNode {
  const { rc, closed, onChanged } = props;
  const tr = useTranslation('returns');
  const { language } = useTranslationContext();
  const { hasPermission } = useAuth();
  const [dialog, setDialog] = useState<'mark' | 'undo' | null>(null);
  const status = useInlineStatus();
  const mark = rc.withdrawalMark ?? null;
  const editable = rc.resolutionType === null && !closed && hasPermission('returns:write');
  if (!mark && (!editable || rc.consumerWithdrawal === true || rc.personalDataErasedAt)) return null;

  const saved = async (message: string): Promise<void> => {
    setDialog(null);
    await onChanged();
    status.show(tr(message));
  };

  return (
    <>
      <dt className="text-muted-foreground">{tr('mark.label')}</dt>
      <dd className="space-y-1">
        {mark ? (
          <>
            <p>
              {tr(mark.by ? 'mark.markedBy' : 'mark.marked', { at: formatDate(mark.markedAt, language), by: mark.by ?? '' })}
              {' '}
              {mark.receivedOn
                ? tr('mark.receivedOn', { day: formatDate(mark.receivedOn, language) })
                : tr('mark.receivedOnLost', { day: formatDate(rc.submittedAt, language) })}
            </p>
            {mark.reason && <p className="whitespace-pre-line break-words text-muted-foreground">{mark.reason}</p>}
          </>
        ) : (
          <p className="text-xs text-muted-foreground">{tr('mark.description')}</p>
        )}
        {editable && (
          <div className="flex flex-wrap items-center gap-2">
            {!rc.personalDataErasedAt && (
              <Button size="sm" variant="outline" onClick={() => setDialog('mark')}>
                {tr(mark ? 'mark.change' : 'mark.action')}
              </Button>
            )}
            {mark && (
              <Button size="sm" variant="ghost" onClick={() => setDialog('undo')}>
                {tr('mark.undo')}
              </Button>
            )}
          </div>
        )}
        <InlineStatus {...status.props} />
        {dialog === 'mark' && (
          <MarkDialog
            rc={rc}
            onClose={() => setDialog(null)}
            onSaved={() => saved(mark ? 'mark.changedInfo' : 'mark.markedInfo')}
          />
        )}
        {dialog === 'undo' && <UndoDialog caseId={rc.id} onClose={() => setDialog(null)} onUndone={() => saved('mark.undoneInfo')} />}
      </dd>
    </>
  );
}

function MarkDialog(props: { rc: ReturnCaseDetail; onClose: () => void; onSaved: () => Promise<void> }): ReactNode {
  const { rc, onClose, onSaved } = props;
  const tr = useTranslation('returns');
  const tc = useTranslation('core');
  const mark = rc.withdrawalMark ?? null;
  const [day, setDay] = useState(mark?.receivedOn ?? '');
  const [reason, setReason] = useState(mark?.reason ?? '');
  const [invalid, setInvalid] = useState<{ day?: true; reason?: true }>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const dayRef = useRef<HTMLInputElement>(null);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const today = localDateTimeValue(new Date()).slice(0, 10);

  const save = async (): Promise<void> => {
    if (busy) return;
    const wrong: typeof invalid = {
      ...(day === '' ? { day: true as const } : {}),
      ...(reason.trim() === '' ? { reason: true as const } : {}),
    };
    setInvalid(wrong);
    // The field itself says that a day after today is not accepted.
    if (wrong.day || day > today || wrong.reason) {
      (wrong.day || day > today ? dayRef : reasonRef).current?.focus();
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await returnsClient.markConsumerWithdrawal(rc.id, { receivedOn: day, reason: reason.trim() });
      await onSaved();
    } catch (err) {
      setError(messageOf(err, tr, tc('returns.detail.actionFailed')));
      setBusy(false);
    }
  };

  return (
    <ModalDialog
      title={tr(mark ? 'mark.dialog.changeTitle' : 'mark.dialog.title')}
      onClose={onClose}
      busy={busy}
      dismissOnScrim={false}
      initialFocusRef={dayRef}
      aria-describedby={`${id}-intro`}
      footer={
        <>
          <Button variant="outline" size="sm" onClick={onClose} disabled={busy}>
            {tr('mark.cancel')}
          </Button>
          <Button size="sm" onClick={() => void save()} disabled={busy} aria-busy={busy}>
            {tr(mark ? 'mark.dialog.saveChange' : 'mark.dialog.save')}
          </Button>
        </>
      }
    >
      <form
        noValidate
        className="space-y-4 text-sm"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <p id={`${id}-intro`} className="text-muted-foreground">
          {tr('mark.dialog.intro')}
        </p>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <div className="space-y-1">
          <Label htmlFor={`${id}-day`}>{tr('mark.dialog.day')}</Label>
          <DateInput
            id={`${id}-day`}
            ref={dayRef}
            required
            max={today}
            value={day}
            aria-invalid={invalid.day ? true : undefined}
            aria-describedby={invalid.day ? `${id}-day-error` : undefined}
            onChange={(next) => {
              setDay(next);
              setInvalid(({ day: _day, ...rest }) => rest);
            }}
          />
          {invalid.day && (
            <p id={`${id}-day-error`} className="text-xs text-destructive">
              {tr('mark.dialog.dayMissing')}
            </p>
          )}
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${id}-reason`}>{tr('mark.dialog.reason')}</Label>
          <Textarea
            id={`${id}-reason`}
            ref={reasonRef}
            required
            maxLength={REASON_MAX}
            value={reason}
            aria-invalid={invalid.reason ? true : undefined}
            aria-describedby={invalid.reason ? `${id}-reason-hint ${id}-reason-error` : `${id}-reason-hint`}
            onChange={(e) => {
              setReason(e.target.value);
              setInvalid(({ reason: _reason, ...rest }) => rest);
            }}
          />
          <p id={`${id}-reason-hint`} className="text-xs text-muted-foreground">
            {tr('mark.dialog.reasonHint')}
          </p>
          {invalid.reason && (
            <p id={`${id}-reason-error`} className="text-xs text-destructive">
              {tr('mark.dialog.reasonMissing')}
            </p>
          )}
        </div>
      </form>
    </ModalDialog>
  );
}

/** Undoing deletes what was recorded on the strength of the mark, so it asks first; the safe answer has the focus. */
function UndoDialog(props: { caseId: string; onClose: () => void; onUndone: () => Promise<void> }): ReactNode {
  const { caseId, onClose, onUndone } = props;
  const tr = useTranslation('returns');
  const tc = useTranslation('core');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const introId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);

  const undo = async (): Promise<void> => {
    setError(null);
    setBusy(true);
    try {
      await returnsClient.unmarkConsumerWithdrawal(caseId);
      await onUndone();
    } catch (err) {
      setError(messageOf(err, tr, tc('returns.detail.actionFailed')));
      setBusy(false);
    }
  };

  return (
    <ModalDialog
      title={tr('mark.undoDialog.title')}
      onClose={onClose}
      busy={busy}
      initialFocusRef={cancelRef}
      aria-describedby={introId}
      footer={
        <>
          <Button ref={cancelRef} variant="outline" size="sm" onClick={onClose} disabled={busy}>
            {tr('mark.cancel')}
          </Button>
          <Button variant="destructive" size="sm" onClick={() => void undo()} disabled={busy} aria-busy={busy}>
            {tr('mark.undo')}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-sm">
        <p id={introId}>{tr('mark.undoDialog.intro')}</p>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
      </div>
    </ModalDialog>
  );
}
