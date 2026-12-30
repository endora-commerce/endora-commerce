import { useId, useState, type ReactNode } from 'react';
import { ApiError, formatDateTime, useAuth } from '@endora-commerce/admin-kit/lib';
import { Button, Card, CardContent, CardHeader, CardTitle, InlineStatus, Label, Textarea, useInlineStatus } from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import type { WithdrawalAcknowledgementFailure, WithdrawalAcknowledgementText, WithdrawalStatement } from '@endora-commerce/contracts';
import { returnsClient } from '../api/returns-client.js';

/**
 * The acknowledgement of a consumer's withdrawal (issue #905): whether
 * it went out, and when it did not, why as far as the platform knows — how often it was tried, the
 * last answer, an address erased. With `returns:write` the operator sends it again, through the same
 * send as the hourly retry. When it cannot go out, the card offers the text the shop has to send,
 * in the customer's language, to copy or print.
 */
export function WithdrawalAcknowledgementCard({
  caseId,
  statement,
  timeZone,
  onChanged,
}: {
  caseId: string;
  statement: WithdrawalStatement;
  /** The zone the case's times are shown in, as the line that says when the withdrawal was received. */
  timeZone?: string | undefined;
  /** Reads the case again. */
  onChanged: () => Promise<void>;
}): ReactNode {
  const t = useTranslation('core');
  const tr = useTranslation('returns');
  const { language, tPlural } = useTranslationContext();
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('returns:write');
  const textId = useId();
  const status = useInlineStatus();
  const copyStatus = useInlineStatus();
  const [busy, setBusy] = useState(false);
  const [triedNow, setTriedNow] = useState(false);
  const [letter, setLetter] = useState<WithdrawalAcknowledgementText | null>(null);
  const [loadingText, setLoadingText] = useState(false);

  const delivery = statement.acknowledgementDelivery;
  const sentAt = statement.acknowledgementSentAt;
  const hasAddress = delivery ? delivery.hasAddress : statement.confirmationEmail !== null;
  const failure = (reason: WithdrawalAcknowledgementFailure): string => tr(`detail.acknowledgement.failure.${reason}`);

  const send = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    status.clear();
    try {
      const result = await returnsClient.sendWithdrawalAcknowledgement(caseId);
      setTriedNow(true);
      await onChanged();
      if (result.sent) status.show(tr('detail.acknowledgement.sentNow'));
      else status.show(tr('detail.acknowledgement.notSentNow', { reason: result.reason ? failure(result.reason) : '' }), 'error');
    } catch (err) {
      status.show(err instanceof ApiError ? err.envelope.error.message : t('returns.detail.actionFailed'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const showText = async (): Promise<void> => {
    if (loadingText) return;
    setLoadingText(true);
    copyStatus.clear();
    try {
      setLetter(await returnsClient.withdrawalAcknowledgementText(caseId));
    } catch {
      copyStatus.show(tr('detail.acknowledgement.textFailed'), 'error');
    } finally {
      setLoadingText(false);
    }
  };

  const whole = letter ? `${letter.subject}\n\n${letter.text}` : '';

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(whole);
      copyStatus.show(tr('detail.acknowledgement.copied'));
    } catch {
      copyStatus.show(tr('detail.acknowledgement.copyFailed'), 'error');
    }
  };

  const print = (): void => {
    const view = window.open('', '_blank');
    if (!view) return;
    // Text nodes only: nothing the customer wrote is read as markup.
    view.document.title = letter?.subject ?? '';
    const pre = view.document.createElement('pre');
    pre.style.whiteSpace = 'pre-wrap';
    pre.style.font = '12pt serif';
    pre.lang = letter?.language ?? '';
    pre.textContent = whole;
    view.document.body.appendChild(pre);
    view.print();
  };

  // The text is offered whenever it is not out and cannot be sent from here, or did not go when tried.
  const offerText = sentAt === null && (!hasAddress || !canWrite || triedNow || (delivery?.attempts ?? 0) > 0);

  return (
    <Card data-withdrawal-acknowledgement-card="">
      <CardHeader>
        <CardTitle>{tr('detail.acknowledgement.title')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        {sentAt !== null ? (
          <p>{tr('detail.acknowledgement.sent', { at: formatDateTime(sentAt, language, timeZone) })}</p>
        ) : (
          <>
            <p className="font-medium">{tr('detail.acknowledgement.notSent')}</p>
            {delivery?.addressErased ? (
              <p>{tr('detail.acknowledgement.addressErased')}</p>
            ) : !hasAddress ? (
              <p>{tr('detail.acknowledgement.noAddress')}</p>
            ) : null}
            {delivery && delivery.attempts > 0 && delivery.lastAttemptAt && (
              <p>
                {tPlural('returns', 'detail.acknowledgement.tried', delivery.attempts, {
                  at: formatDateTime(delivery.lastAttemptAt, language, timeZone),
                })}
              </p>
            )}
            {delivery?.lastFailure && <p>{failure(delivery.lastFailure)}</p>}
            {hasAddress && <p className="text-muted-foreground">{tr('detail.acknowledgement.retrying')}</p>}
            <div className="flex flex-wrap gap-2">
              {canWrite && hasAddress && (
                <Button size="sm" disabled={busy} aria-busy={busy} onClick={() => void send()}>
                  {tr('detail.acknowledgement.send')}
                </Button>
              )}
              {offerText && letter === null && (
                <Button size="sm" variant="outline" disabled={loadingText} aria-busy={loadingText} onClick={() => void showText()}>
                  {tr('detail.acknowledgement.showText')}
                </Button>
              )}
            </div>
          </>
        )}
        <InlineStatus {...status.props} />
        {letter !== null && sentAt === null && (
          <div className="space-y-2">
            <p className="text-muted-foreground">{tr('detail.acknowledgement.textHint')}</p>
            <Label htmlFor={textId}>{tr('detail.acknowledgement.textLabel')}</Label>
            <Textarea id={textId} readOnly lang={letter.language} rows={14} value={whole} className="font-mono text-xs" />
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => void copy()}>
                {tr('detail.acknowledgement.copy')}
              </Button>
              <Button size="sm" variant="outline" onClick={print}>
                {tr('detail.acknowledgement.print')}
              </Button>
            </div>
          </div>
        )}
        <InlineStatus {...copyStatus.props} />
      </CardContent>
    </Card>
  );
}
