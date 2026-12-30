import { useId, useRef, useState, type ReactNode } from 'react';
import { ApiError, formatDateTime, useAuth } from '@endora-commerce/admin-kit/lib';
import { ModalDialog } from '@endora-commerce/admin-kit/components';
import {
  Alert,
  AlertDescription,
  Button,
  Checkbox,
  InlineStatus,
  Input,
  Label,
  Textarea,
  useInlineStatus,
} from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import {
  BANK_ACCOUNT_NUMBER_INPUT_MAX,
  normalizeBankAccountNumber,
  type RefundAccountView,
  type ReturnCaseDetail,
} from '@endora-commerce/contracts';
import { returnsClient } from '../api/returns-client.js';
import { browserTimeZone, consentDateError, localDateTimeValue, withdrawalStatedAt, type ConsentDateError } from '../lib/consent-date.js';

const NOTE_MAX = 2000;

/** An IBAN in groups of four, as it is printed and typed. */
const grouped = (iban: string): string => iban.replace(/(.{4})(?=.)/g, '$1 ');

/**
 * Where a consumer's refund goes when their payment cannot be returned the way it came, and their
 * consent to a transfer (issue #905): shows both, reads the whole number on request, and records,
 * replaces and clears them. It needs nothing but the case, so the settlement form can hold it too.
 *
 * The number is masked until somebody who settles asks for it; the server records each such read.
 */
export function RefundAccountField(props: {
  rc: Pick<
    ReturnCaseDetail,
    'id' | 'submittedAt' | 'refundAccount' | 'resolutionType' | 'reimbursement' | 'withdrawalMark' | 'personalDataErasedAt' | 'refundPayout' | 'refundAccountWritable' | 'timeZone'
  >;
  /** The case's status is terminal in the configured graph. */
  closed: boolean;
  /** Reloads the case. */
  onChanged: () => Promise<void>;
}): ReactNode {
  const { rc, closed, onChanged } = props;
  const { language } = useTranslationContext();
  const t = useTranslation('returns');
  const tc = useTranslation('core');
  const { hasPermission } = useAuth();
  const status = useInlineStatus();
  const [dialog, setDialog] = useState<'record' | 'clear' | null>(null);
  const [whole, setWhole] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const account = rc.refundAccount ?? null;
  const canSettle = hasPermission('returns:write');
  // A settled refund may still wait for its transfer; a case that ended without one takes no number.
  // Issue #905 — nor does the case of a customer who deleted their account: the number kept for a payout stays as given.
  const erased = Boolean(rc.personalDataErasedAt);
  const editable = canSettle && (!closed || rc.resolutionType === 'refund');
  // Issue #905 — a number only while a refund is owed or can still be, by the server's rule; deleting one stays.
  const recordable = !erased && rc.refundAccountWritable === true;

  const reveal = async (): Promise<void> => {
    setError(null);
    setBusy(true);
    try {
      setWhole((await returnsClient.refundAccount(rc.id)).accountNumber);
    } catch (err) {
      setError(messageOf(err, tc('returns.detail.actionFailed')));
    } finally {
      setBusy(false);
    }
  };
  const saved = async (message: string): Promise<void> => {
    setDialog(null);
    setWhole(null);
    await onChanged();
    status.show(message);
  };

  return (
    <div className="space-y-3">
      <h3 className="font-medium">{t('refundAccount.title')}</h3>
      {account?.accountNumberRejected && (
        <Alert>
          <AlertDescription>{t('refundAccount.rejected')}</AlertDescription>
        </Alert>
      )}
      <KeptAfterErasure account={account} language={language} timeZone={rc.timeZone} />
      {account?.accountNumberMasked ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono">{whole ? grouped(whole) : account.accountNumberMasked}</span>
          {canSettle &&
            (whole ? (
              <Button type="button" size="sm" variant="ghost" onClick={() => setWhole(null)}>
                {t('refundAccount.hide')}
              </Button>
            ) : (
              <Button type="button" size="sm" variant="ghost" onClick={() => void reveal()} disabled={busy} aria-busy={busy}>
                {t('refundAccount.show')}
              </Button>
            ))}
        </div>
      ) : (
        <p>{t('refundAccount.none')}</p>
      )}
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <ConsentFacts consent={account?.consent ?? null} language={language} />
      {editable && (
        <div className="flex flex-wrap items-center gap-2">
          {recordable && (
            <Button type="button" size="sm" variant="outline" onClick={() => setDialog('record')}>
              {account?.accountNumberMasked ? t('refundAccount.change') : t('refundAccount.record')}
            </Button>
          )}
          {(account?.accountNumberMasked || account?.consent) && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="ml-auto text-destructive hover:text-destructive"
              onClick={() => setDialog('clear')}
            >
              {t('refundAccount.clear')}
            </Button>
          )}
        </div>
      )}
      <InlineStatus {...status.props} />
      {dialog === 'record' && (
        <RecordAccountDialog
          caseId={rc.id}
          submittedAt={withdrawalStatedAt(rc)}
          hasConsent={Boolean(account?.consent)}
          onClose={() => setDialog(null)}
          onSaved={() => saved(t('refundAccount.recordedInfo'))}
        />
      )}
      {dialog === 'clear' && (
        <ClearAccountDialog caseId={rc.id} onClose={() => setDialog(null)} onCleared={() => saved(t('refundAccount.clearedInfo'))} />
      )}
    </div>
  );
}

/**
 * Issue #905 (owner decision of 2026-12-29: the refund account number of an erased account is kept
 * until 30 days after payout) — that the customer deleted their account, and until when the number is kept.
 */
function KeptAfterErasure(props: { account: RefundAccountView | null; language: string; timeZone: string | undefined }): ReactNode {
  const t = useTranslation('returns');
  const kept = props.account?.keptAfterErasure;
  if (!kept) return null;
  return (
    <Alert>
      <AlertDescription>
        <p>
          {kept.until
            ? t('refundAccount.keptAfterErasure', { date: formatDateTime(kept.until, props.language, props.timeZone) })
            : t('refundAccount.keptAfterErasureUntilPayout')}
        </p>
        {/* Issue #905 — the name goes with the erasure; the order keeps its address snapshots. */}
        <p>{t('refundAccount.keptAfterErasureName')}</p>
      </AlertDescription>
    </Alert>
  );
}

function ConsentFacts(props: { consent: RefundAccountView['consent']; language: string }): ReactNode {
  const { consent, language } = props;
  const t = useTranslation('returns');
  if (!consent) return <p className="text-muted-foreground">{t('refundAccount.noConsent')}</p>;
  return (
    <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
      <dt className="text-muted-foreground">{t('refundAccount.consent')}</dt>
      <dd>{t(`refundAccount.source.${consent.source}`)}</dd>
      <dt className="text-muted-foreground">{t('consent.givenAt')}</dt>
      <dd>{`${formatDateTime(consent.at, language)} (${browserTimeZone()})`}</dd>
      {consent.note ? (
        <>
          <dt className="text-muted-foreground">{t('consent.evidence')}</dt>
          <dd className="whitespace-pre-line break-words">{consent.note}</dd>
        </>
      ) : null}
    </dl>
  );
}

type FieldErrors = { accountNumber?: true; givenAt?: ConsentDateError; note?: true };

function RecordAccountDialog(props: {
  caseId: string;
  submittedAt: string;
  hasConsent: boolean;
  onClose: () => void;
  onSaved: () => Promise<void>;
}): ReactNode {
  const { caseId, submittedAt, hasConsent, onClose, onSaved } = props;
  const t = useTranslation('returns');
  const tc = useTranslation('core');
  const [accountNumber, setAccountNumber] = useState('');
  const [consented, setConsented] = useState(false);
  const [givenAt, setGivenAt] = useState(() => localDateTimeValue(new Date()));
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errors, setErrors] = useState<FieldErrors>({});
  const id = useId();
  const numberRef = useRef<HTMLInputElement>(null);
  const givenAtRef = useRef<HTMLInputElement>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);

  const save = async (): Promise<void> => {
    const dateError = consented ? consentDateError({ givenAt, submittedAt, now: new Date() }) : null;
    const found: FieldErrors = {
      ...(normalizeBankAccountNumber(accountNumber) === null ? { accountNumber: true } : {}),
      ...(dateError ? { givenAt: dateError } : {}),
      ...(consented && note.trim() === '' ? { note: true } : {}),
    };
    setErrors(found);
    const first = found.accountNumber ? numberRef : found.givenAt ? givenAtRef : found.note ? noteRef : null;
    if (first) {
      first.current?.focus();
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await returnsClient.recordRefundAccount(caseId, {
        accountNumber: accountNumber.trim(),
        ...(consented ? { consent: { givenAt: new Date(givenAt).toISOString(), note: note.trim() } } : {}),
      });
      await onSaved();
    } catch (err) {
      setError(messageOf(err, tc('returns.detail.actionFailed')));
      setBusy(false);
    }
  };
  const drop = (field: keyof FieldErrors): void => setErrors(({ [field]: _dropped, ...rest }) => rest);

  return (
    <ModalDialog
      title={t('refundAccount.dialogTitle')}
      onClose={onClose}
      busy={busy}
      dismissOnScrim={false}
      initialFocusRef={numberRef}
      footer={
        <>
          <Button type="button" variant="outline" size="sm" onClick={onClose} disabled={busy}>
            {t('consent.cancel')}
          </Button>
          <Button type="button" size="sm" onClick={() => void save()} disabled={busy} aria-busy={busy}>
            {t('refundAccount.save')}
          </Button>
        </>
      }
    >
      <form
        noValidate
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          // The dialog may stand in another form, and a submit bubbles through its portal.
          e.stopPropagation();
          void save();
        }}
      >
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <div className="space-y-1">
          <Label htmlFor={`${id}-number`}>{t('refundAccount.number')}</Label>
          <Input
            id={`${id}-number`}
            ref={numberRef}
            autoComplete="off"
            required
            maxLength={BANK_ACCOUNT_NUMBER_INPUT_MAX}
            aria-invalid={errors.accountNumber}
            aria-describedby={`${id}-number-hint${errors.accountNumber ? ` ${id}-number-error` : ''}`}
            value={accountNumber}
            onChange={(e) => {
              setAccountNumber(e.target.value);
              drop('accountNumber');
            }}
          />
          <p id={`${id}-number-hint`} className="text-xs text-muted-foreground">
            {t('refundAccount.numberHint')}
          </p>
          {errors.accountNumber && (
            <p id={`${id}-number-error`} className="text-xs text-destructive">
              {t('refundAccount.error.number')}
            </p>
          )}
        </div>
        <div className="space-y-1">
          <Label className="flex items-start gap-2 font-normal">
            <Checkbox
              checked={consented}
              onChange={(e) => setConsented(e.target.checked)}
              aria-describedby={hasConsent ? `${id}-consent-hint` : undefined}
            />
            {t('refundAccount.consented')}
          </Label>
          {hasConsent && (
            <p id={`${id}-consent-hint`} className="text-xs text-muted-foreground">
              {t('refundAccount.consentHint')}
            </p>
          )}
        </div>
        {consented && (
          <>
            <div className="space-y-1">
              <Label htmlFor={`${id}-given-at`}>{t('consent.givenAt')}</Label>
              <Input
                id={`${id}-given-at`}
                ref={givenAtRef}
                type="datetime-local"
                required
                min={localDateTimeValue(new Date(submittedAt))}
                max={localDateTimeValue(new Date())}
                aria-invalid={errors.givenAt ? true : undefined}
                aria-describedby={`${id}-given-at-hint${errors.givenAt ? ` ${id}-given-at-error` : ''}`}
                value={givenAt}
                onChange={(e) => {
                  setGivenAt(e.target.value);
                  drop('givenAt');
                }}
              />
              <p id={`${id}-given-at-hint`} className="text-xs text-muted-foreground">
                {t('consent.givenAtHint', { zone: browserTimeZone() })}
              </p>
              {errors.givenAt && (
                <p id={`${id}-given-at-error`} className="text-xs text-destructive">
                  {t(`consent.error.${errors.givenAt}`)}
                </p>
              )}
            </div>
            <div className="space-y-1">
              <Label htmlFor={`${id}-note`}>{t('consent.note')}</Label>
              <Textarea
                id={`${id}-note`}
                ref={noteRef}
                required
                maxLength={NOTE_MAX}
                aria-invalid={errors.note}
                aria-describedby={`${id}-note-hint${errors.note ? ` ${id}-note-error` : ''}`}
                value={note}
                onChange={(e) => {
                  setNote(e.target.value);
                  drop('note');
                }}
              />
              <p id={`${id}-note-hint`} className="text-xs text-muted-foreground">
                {t('consent.noteHint')}
              </p>
              {errors.note && (
                <p id={`${id}-note-error`} className="text-xs text-destructive">
                  {t('consent.error.note')}
                </p>
              )}
            </div>
          </>
        )}
      </form>
    </ModalDialog>
  );
}

/** Clearing cannot be undone, and the audit entry does not hold the number, so it asks first. */
function ClearAccountDialog(props: { caseId: string; onClose: () => void; onCleared: () => Promise<void> }): ReactNode {
  const { caseId, onClose, onCleared } = props;
  const t = useTranslation('returns');
  const tc = useTranslation('core');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const explanationId = useId();

  const clear = async (): Promise<void> => {
    setError(null);
    setBusy(true);
    try {
      await returnsClient.clearRefundAccount(caseId);
      await onCleared();
    } catch (err) {
      setError(messageOf(err, tc('returns.detail.actionFailed')));
      setBusy(false);
    }
  };

  return (
    <ModalDialog
      title={t('refundAccount.clearTitle')}
      onClose={onClose}
      busy={busy}
      initialFocusRef={cancelRef}
      aria-describedby={explanationId}
      footer={
        <>
          <Button type="button" ref={cancelRef} variant="outline" size="sm" onClick={onClose} disabled={busy}>
            {t('consent.cancel')}
          </Button>
          <Button type="button" variant="destructive" size="sm" onClick={() => void clear()} disabled={busy} aria-busy={busy}>
            {t('refundAccount.clear')}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-sm">
        <p id={explanationId}>{t('refundAccount.clearExplanation')}</p>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
      </div>
    </ModalDialog>
  );
}

function messageOf(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.envelope.error.message : fallback;
}
