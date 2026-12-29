import { useId, useRef, useState, type ReactNode } from 'react';
import { ApiError, formatDateTime } from '@endora-commerce/admin-kit/lib';
import { ModalDialog } from '@endora-commerce/admin-kit/components';
import {
  Alert,
  AlertDescription,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  InlineStatus,
  Input,
  Label,
  Textarea,
  useInlineStatus,
} from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import type { ReturnReimbursement, ReturnReimbursementDetail } from '@endora-commerce/contracts';
import { returnsClient } from '../api/returns-client.js';
import { localDateTimeValue } from '../lib/consent-date.js';

/** Past the due date it is urgent; near it, or with money still to be sent, it needs attention. */
export function reimbursementTone({ state, pastDue }: Pick<ReturnReimbursement, 'state' | 'pastDue'>): 'destructive' | 'warning' | 'default' {
  if (state === 'awaiting_goods') return pastDue ? 'warning' : 'default';
  if (pastDue) return 'destructive';
  return state === 'on_track' || state === 'reimbursed' ? 'default' : 'warning';
}

/** What the state asks for beyond the date. */
const NOTED: ReadonlySet<string> = new Set(['awaiting_goods', 'payout_pending', 'settlement_unfinished']);

/** The states in which the refund is still to be made. */
const UNPAID: ReadonlySet<string> = new Set(['on_track', 'due_soon', 'overdue']);

/**
 * The deadline to reimburse a consumer's withdrawal (issue #905, design D2), at
 * the top of the case until it is met: the date, what it waits for, and what an
 * operator can state about it.
 */
export function ReimbursementCard(props: {
  caseId: string;
  submittedAt: string;
  /** An operator marked the case (issue #3722): the day it was received is shown, and changed, with the mark. */
  marked: boolean;
  reimbursement: ReturnReimbursementDetail;
  canWrite: boolean;
  /** Reads the case again. */
  onChanged: () => Promise<void>;
}): ReactNode {
  const { caseId, submittedAt, marked, reimbursement, canWrite, onChanged } = props;
  const { state, dueAt, pastDue, receivedAt, receivedNote, goodsNotExpected, excluded } = reimbursement;
  const tr = useTranslation('returns');
  const tc = useTranslation('core');
  const { language } = useTranslationContext();
  const [dialog, setDialog] = useState<'received' | 'exclude' | null>(null);
  const [busy, setBusy] = useState(false);
  const status = useInlineStatus();
  if (!excluded && (state === null || state === 'reimbursed')) return null;

  const saved = async (message: string): Promise<void> => {
    setDialog(null);
    await onChanged();
    status.show(tr(message));
  };
  const putBack = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    status.clear();
    try {
      await returnsClient.setReimbursementExclusion(caseId, null);
      await saved('reimbursement.putBackInfo');
    } catch (err) {
      status.show(err instanceof ApiError ? err.envelope.error.message : tc('returns.detail.actionFailed'), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card data-reimbursement-card="">
      <CardHeader>
        <CardTitle>{tr('reimbursement.title')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {excluded ? (
          <>
            <p>
              {tr(excluded.by ? 'reimbursement.excludedBy' : 'reimbursement.excluded', {
                at: formatDateTime(excluded.at, language),
                by: excluded.by ?? '',
              })}
            </p>
            {excluded.reason && <p className="whitespace-pre-line break-words text-muted-foreground">{excluded.reason}</p>}
          </>
        ) : (
          state && (
            <>
              <Alert variant={reimbursementTone({ state, pastDue })}>
                <AlertDescription>
                  {tr(pastDue ? 'reimbursement.wasDue' : 'reimbursement.due', { due: formatDateTime(dueAt, language) })}
                  {NOTED.has(state) ? ` ${tr(`reimbursement.note.${state}`)}` : ''}
                </AlertDescription>
              </Alert>
              {goodsNotExpected && UNPAID.has(state) && <p>{tr('reimbursement.note.goodsNotExpected')}</p>}
              {!marked && receivedAt && (
                <p className="text-muted-foreground">{tr('reimbursement.received', { at: formatDateTime(receivedAt, language) })}</p>
              )}
              {receivedNote && <p className="whitespace-pre-line break-words text-muted-foreground">{receivedNote}</p>}
            </>
          )
        )}
        {canWrite && (
          <div className="flex flex-wrap items-center gap-2">
            {excluded ? (
              <Button size="sm" variant="outline" disabled={busy} aria-busy={busy} onClick={() => void putBack()}>
                {tr('reimbursement.putBack')}
              </Button>
            ) : (
              <>
                {!marked && (
                  <Button size="sm" variant="outline" onClick={() => setDialog('received')}>
                    {tr('reimbursement.setReceived')}
                  </Button>
                )}
                <Button size="sm" variant="ghost" onClick={() => setDialog('exclude')}>
                  {tr('reimbursement.exclude')}
                </Button>
              </>
            )}
          </div>
        )}
        <InlineStatus {...status.props} />
        {dialog === 'received' && (
          <StatementDialog
            text="received"
            date={{ initial: receivedAt ?? submittedAt, latest: submittedAt }}
            onClose={() => setDialog(null)}
            onSave={async (note, at) => {
              await returnsClient.setWithdrawalReceivedAt(caseId, { receivedAt: at, note });
              await saved('reimbursement.receivedInfo');
            }}
          />
        )}
        {dialog === 'exclude' && (
          <StatementDialog
            text="exclude"
            onClose={() => setDialog(null)}
            onSave={async (reason) => {
              await returnsClient.setReimbursementExclusion(caseId, reason);
              await saved('reimbursement.excludedInfo');
            }}
          />
        )}
      </CardContent>
    </Card>
  );
}

/** What the operator states, with the reason, and with a date no later than the filing when it is about one. */
function StatementDialog(props: {
  /** `reimbursement.dialog.<text>.*` */
  text: 'received' | 'exclude';
  date?: { initial: string; latest: string };
  onClose: () => void;
  onSave: (note: string, at: string) => Promise<void>;
}): ReactNode {
  const { text, date, onClose, onSave } = props;
  const tr = useTranslation('returns');
  const tc = useTranslation('core');
  const latest = date ? localDateTimeValue(new Date(date.latest)) : '';
  const [at, setAt] = useState(date ? localDateTimeValue(new Date(date.initial)) : '');
  const [note, setNote] = useState('');
  const [invalid, setInvalid] = useState<'date' | 'note' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const dateRef = useRef<HTMLInputElement>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const t = (key: string): string => tr(`reimbursement.dialog.${text}.${key}`);

  const save = async (): Promise<void> => {
    if (busy) return;
    const wrong = date && (!at || at > latest) ? 'date' : note.trim() === '' ? 'note' : null;
    setInvalid(wrong);
    if (wrong) {
      (wrong === 'date' ? dateRef : noteRef).current?.focus();
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await onSave(note.trim(), date ? new Date(at).toISOString() : '');
    } catch (err) {
      setError(err instanceof ApiError ? err.envelope.error.message : tc('returns.detail.actionFailed'));
      setBusy(false);
    }
  };
  const problem = (field: 'date' | 'note'): ReactNode =>
    invalid === field && (
      <p id={`${id}-${field}-error`} className="text-xs text-destructive">
        {t(`${field}Error`)}
      </p>
    );
  const describedBy = (field: 'date' | 'note') =>
    invalid === field ? { 'aria-invalid': true, 'aria-describedby': `${id}-${field}-error` } : {};

  return (
    <ModalDialog
      title={t('title')}
      onClose={onClose}
      busy={busy}
      dismissOnScrim={false}
      initialFocusRef={date ? dateRef : noteRef}
      aria-describedby={`${id}-intro`}
      footer={
        <>
          <Button variant="outline" size="sm" onClick={onClose} disabled={busy}>
            {tr('reimbursement.cancel')}
          </Button>
          <Button size="sm" onClick={() => void save()} disabled={busy} aria-busy={busy}>
            {t('save')}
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
          {t('intro')}
        </p>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {date && (
          <div className="space-y-1">
            <Label htmlFor={`${id}-date`}>{t('date')}</Label>
            <Input
              id={`${id}-date`}
              ref={dateRef}
              type="datetime-local"
              required
              max={latest}
              value={at}
              onChange={(e) => {
                setAt(e.target.value);
                setInvalid(null);
              }}
              {...describedBy('date')}
            />
            {problem('date')}
          </div>
        )}
        <div className="space-y-1">
          <Label htmlFor={`${id}-note`}>{t('note')}</Label>
          <Textarea
            id={`${id}-note`}
            ref={noteRef}
            required
            maxLength={2000}
            value={note}
            onChange={(e) => {
              setNote(e.target.value);
              setInvalid(null);
            }}
            {...describedBy('note')}
          />
          {problem('note')}
        </div>
      </form>
    </ModalDialog>
  );
}
