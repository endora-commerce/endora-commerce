import { useId, useRef, useState, type ReactNode } from 'react';
import { ApiError, formatDateTime, useAuth } from '@endora-commerce/admin-kit/lib';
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
import type { AlternativeResolution, ReturnCaseDetail } from '@endora-commerce/contracts';
import { returnsClient } from '../api/returns-client.js';
import { RefundAccountField } from '../components/RefundAccountField.js';
import { lateWithdrawal } from '../lib/late-withdrawal.js';
import { browserTimeZone, consentDateError, localDateTimeValue, withdrawalStatedAt, type ConsentDateError } from '../lib/consent-date.js';
import { ResolutionRadioGroup } from '../components/ResolutionRadioGroup.js';

/** The id of the panel, which the settlement form's hint moves focus to. */
export const CONSUMER_WITHDRAWAL_PANEL_ID = 'consumer-withdrawal';

const RESOLUTIONS: readonly AlternativeResolution[] = ['credit', 'replacement', 'repair'];
const NOTE_MAX = 2000;

export type ConsentField = 'resolution' | 'givenAt' | 'note';
export type ConsentFieldError = 'resolution' | ConsentDateError | 'note';
export type ConsentFormErrors = Partial<Record<ConsentField, ConsentFieldError>>;

/**
 * What stops the consent dialog from saving, field by field. Checked on submit,
 * rather than through a Save button that stays disabled without saying why.
 */
export function consentFormErrors(input: {
  resolution: AlternativeResolution | null;
  givenAt: string;
  note: string;
  submittedAt: string;
  now: Date;
}): ConsentFormErrors {
  const errors: ConsentFormErrors = {};
  if (input.resolution === null) errors.resolution = 'resolution';
  const dateError = consentDateError(input);
  if (dateError) errors.givenAt = dateError;
  if (input.note.trim().length === 0) errors.note = 'note';
  return errors;
}

function withoutError(errors: ConsentFormErrors, field: ConsentField): ConsentFormErrors {
  const next = { ...errors };
  delete next[field];
  return next;
}

function joinIds(...ids: Array<string | false>): string | undefined {
  const list = ids.filter((id): id is string => typeof id === 'string');
  return list.length > 0 ? list.join(' ') : undefined;
}

/**
 * The consumer-withdrawal panel of a case (issue #905, design D1, §6): says
 * that the case settles as a refund, shows the consumer's consent to another
 * resolution when one is on record, and records, changes or revokes it.
 * Rendered only for a case classified as a consumer withdrawal. A settled
 * case's consent is frozen, and a case in a terminal status is closed (PO
 * ruling on #945): either way the actions go and the consent on record stays
 * readable, as it does for an operator without `returns:write` (#3338).
 */
export function ConsumerWithdrawalPanel(props: {
  rc: ReturnCaseDetail;
  /** The case's status is terminal in the configured graph. */
  closed: boolean;
  /** Reloads the case. The result is said beside the panel's own buttons (#1472, #1499). */
  onChanged: () => Promise<void>;
}): ReactNode {
  const { language } = useTranslationContext();
  const { rc, closed, onChanged } = props;
  const t = useTranslation('returns');
  const tc = useTranslation('core');
  const [dialog, setDialog] = useState<'record' | 'revoke' | null>(null);
  const status = useInlineStatus();
  const { hasPermission } = useAuth();
  const consent = rc.alternativeResolutionConsent;
  const settled = rc.resolutionType !== null;
  // What to check before refusing, so only while the case can still be refused.
  const late = settled || closed ? null : lateWithdrawal(rc);
  const resolutionLabel = (resolution: string): string => tc(`returns.detail.resolution.${resolution}`);

  return (
    <Card id={CONSUMER_WITHDRAWAL_PANEL_ID} tabIndex={-1} className="scroll-mt-4 focus:outline-none">
      <CardHeader>
        <CardTitle>{t('consent.panelTitle')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">{t('consent.explanation')}</p>
        {late ? (
          <Alert variant={late.inShopPeriod ? 'default' : 'warning'}>
            <AlertDescription>
              {t(late.inShopPeriod ? 'consent.lateInShopPeriod' : 'consent.late', { date: formatDateTime(late.endedAt, language, rc.timeZone) })}
            </AlertDescription>
          </Alert>
        ) : null}
        {/* The sentence is about a personal account; whoever marked the case has judged the purchase (issue #3722). */}
        {rc.buyerTaxId && !rc.withdrawalMark ? <p>{t('consent.buyerTaxId', { taxId: rc.buyerTaxId })}</p> : null}
        {consent ? (
          <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
            <dt className="text-muted-foreground">{t('consent.resolution')}</dt>
            <dd>{resolutionLabel(consent.resolution)}</dd>
            <dt className="text-muted-foreground">{t('consent.givenAt')}</dt>
            {/* Shown in the browser's zone, which is named beside it (PO ruling on #945, Q2). */}
            <dd>{`${formatDateTime(consent.at, language)} (${browserTimeZone()})`}</dd>
            {consent.note ? (
              <>
                <dt className="text-muted-foreground">{t('consent.evidence')}</dt>
                <dd className="whitespace-pre-line break-words">{consent.note}</dd>
              </>
            ) : null}
          </dl>
        ) : (
          <p>{t('consent.none')}</p>
        )}
        {settled ? (
          <p className="text-muted-foreground">{t('consent.frozen')}</p>
        ) : closed ? (
          <p className="text-muted-foreground">{t('consent.closed')}</p>
        ) : !hasPermission('returns:write') ? null : (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => setDialog('record')}>
              {consent ? t('consent.change') : t('consent.record')}
            </Button>
            {consent && (
              <Button
                size="sm"
                variant="ghost"
                className="ml-auto text-destructive hover:text-destructive"
                onClick={() => setDialog('revoke')}
              >
                {t('consent.revoke')}
              </Button>
            )}
          </div>
        )}
        <InlineStatus {...status.props} />
        <div className="border-t pt-3">
          <RefundAccountField rc={rc} closed={closed} onChanged={onChanged} />
        </div>
        {dialog === 'record' && (
          <RecordConsentDialog
            caseId={rc.id}
            submittedAt={withdrawalStatedAt(rc)}
            replacing={consent !== null}
            initialResolution={consent?.resolution ?? null}
            resolutionLabel={resolutionLabel}
            onClose={() => setDialog(null)}
            onSaved={async () => {
              setDialog(null);
              await onChanged();
              status.show(t('consent.recordedInfo'));
            }}
          />
        )}
        {dialog === 'revoke' && (
          <RevokeConsentDialog
            caseId={rc.id}
            onClose={() => setDialog(null)}
            onRevoked={async () => {
              setDialog(null);
              await onChanged();
              status.show(t('consent.revokedInfo'));
            }}
          />
        )}
      </CardContent>
    </Card>
  );
}

/**
 * Revoking deletes the consent and its evidence note, and the audit entry does
 * not keep the note, so it asks first; the safe answer has the focus.
 */
function RevokeConsentDialog(props: {
  caseId: string;
  onClose: () => void;
  onRevoked: () => Promise<void>;
}): ReactNode {
  const { caseId, onClose, onRevoked } = props;
  const t = useTranslation('returns');
  const tc = useTranslation('core');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const explanationId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);

  const revoke = async (): Promise<void> => {
    setError(null);
    setBusy(true);
    try {
      await returnsClient.revokeAlternativeConsent(caseId);
      await onRevoked();
    } catch (err) {
      setError(err instanceof ApiError ? err.envelope.error.message : tc('returns.detail.actionFailed'));
      setBusy(false);
    }
  };

  return (
    <ModalDialog
      title={t('consent.revokeTitle')}
      onClose={onClose}
      busy={busy}
      initialFocusRef={cancelRef}
      aria-describedby={explanationId}
      footer={
        <>
          <Button ref={cancelRef} variant="outline" size="sm" onClick={onClose} disabled={busy}>
            {t('consent.cancel')}
          </Button>
          <Button variant="destructive" size="sm" onClick={() => void revoke()} disabled={busy} aria-busy={busy}>
            {t('consent.revoke')}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-sm">
        <p id={explanationId}>{t('consent.revokeExplanation')}</p>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
      </div>
    </ModalDialog>
  );
}

function RecordConsentDialog(props: {
  caseId: string;
  submittedAt: string;
  replacing: boolean;
  initialResolution: AlternativeResolution | null;
  resolutionLabel: (resolution: string) => string;
  onClose: () => void;
  onSaved: () => Promise<void>;
}): ReactNode {
  const { caseId, submittedAt, replacing, initialResolution, resolutionLabel, onClose, onSaved } = props;
  const t = useTranslation('returns');
  const tc = useTranslation('core');
  // A new consent has no resolution preselected: what the consumer agreed to
  // is a fact the operator states, not a default the form offers.
  const [resolution, setResolution] = useState<AlternativeResolution | null>(initialResolution);
  const [givenAt, setGivenAt] = useState(() => localDateTimeValue(new Date()));
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<ConsentFormErrors>({});
  const introId = useId();
  const errorId = useId();
  const resolutionErrorId = useId();
  const givenAtHintId = useId();
  const givenAtErrorId = useId();
  const noteHintId = useId();
  const noteErrorId = useId();
  const resolutionRef = useRef<HTMLInputElement>(null);
  const givenAtRef = useRef<HTMLInputElement>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);

  const save = async (): Promise<void> => {
    const errors = consentFormErrors({ resolution, givenAt, note, submittedAt, now: new Date() });
    setFieldErrors(errors);
    if (errors.resolution || resolution === null) {
      resolutionRef.current?.focus();
      return;
    }
    if (errors.givenAt) {
      givenAtRef.current?.focus();
      return;
    }
    if (errors.note) {
      noteRef.current?.focus();
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await returnsClient.recordAlternativeConsent(caseId, {
        resolution,
        consentGivenAt: new Date(givenAt).toISOString(),
        note: note.trim(),
      });
      await onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.envelope.error.message : tc('returns.detail.actionFailed'));
      setBusy(false);
    }
  };

  const dialogDescription = joinIds(introId, !!error && errorId);
  const resolutionDescription = fieldErrors.resolution ? resolutionErrorId : undefined;
  const givenAtDescription = joinIds(givenAtHintId, !!fieldErrors.givenAt && givenAtErrorId);
  const noteDescription = joinIds(noteHintId, !!fieldErrors.note && noteErrorId);

  return (
    <ModalDialog
      title={replacing ? t('consent.changeDialogTitle') : t('consent.dialogTitle')}
      onClose={onClose}
      busy={busy}
      dismissOnScrim={false}
      initialFocusRef={resolutionRef}
      {...(dialogDescription ? { 'aria-describedby': dialogDescription } : {})}
      footer={
        <>
          <Button variant="outline" size="sm" onClick={onClose} disabled={busy}>
            {t('consent.cancel')}
          </Button>
          <Button size="sm" onClick={() => void save()} disabled={busy} aria-busy={busy}>
            {t('consent.save')}
          </Button>
        </>
      }
    >
      <form
        noValidate
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <p id={introId} className="text-sm text-muted-foreground">
          {replacing ? t('consent.replaceIntro') : t('consent.allRequired')}
        </p>
        {error && (
          <Alert variant="destructive" id={errorId}>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <div className="space-y-1">
          <ResolutionRadioGroup
            name="consent-resolution"
            legend={t('consent.resolution')}
            options={RESOLUTIONS}
            value={resolution}
            onChange={(next) => {
              setResolution(next);
              setFieldErrors((prev) => withoutError(prev, 'resolution'));
            }}
            label={resolutionLabel}
            required
            invalid={!!fieldErrors.resolution}
            focusRef={resolutionRef}
            {...(resolutionDescription ? { describedBy: resolutionDescription } : {})}
          />
          {fieldErrors.resolution && (
            <p id={resolutionErrorId} className="text-xs text-destructive">
              {t('consent.error.resolution')}
            </p>
          )}
        </div>
        <div className="space-y-1">
          <Label htmlFor="consent-given-at">{t('consent.givenAt')}</Label>
          <Input
            id="consent-given-at"
            ref={givenAtRef}
            type="datetime-local"
            required
            aria-invalid={fieldErrors.givenAt ? true : undefined}
            aria-describedby={givenAtDescription}
            value={givenAt}
            min={localDateTimeValue(new Date(submittedAt))}
            max={localDateTimeValue(new Date())}
            onChange={(e) => {
              setGivenAt(e.target.value);
              setFieldErrors((prev) => withoutError(prev, 'givenAt'));
            }}
          />
          <p id={givenAtHintId} className="text-xs text-muted-foreground">
            {t('consent.givenAtHint', { zone: browserTimeZone() })}
          </p>
          {fieldErrors.givenAt && (
            <p id={givenAtErrorId} className="text-xs text-destructive">
              {t(`consent.error.${fieldErrors.givenAt}`)}
            </p>
          )}
        </div>
        <div className="space-y-1">
          <Label htmlFor="consent-note">{t('consent.note')}</Label>
          <Textarea
            id="consent-note"
            ref={noteRef}
            required
            maxLength={NOTE_MAX}
            aria-invalid={fieldErrors.note ? true : undefined}
            aria-describedby={noteDescription}
            value={note}
            onChange={(e) => {
              setNote(e.target.value);
              if (e.target.value.trim()) setFieldErrors((prev) => withoutError(prev, 'note'));
            }}
          />
          <p id={noteHintId} className="text-xs text-muted-foreground">
            {t('consent.noteHint')}
          </p>
          {fieldErrors.note && (
            <p id={noteErrorId} className="text-xs text-destructive">
              {t('consent.error.note')}
            </p>
          )}
        </div>
      </form>
    </ModalDialog>
  );
}
