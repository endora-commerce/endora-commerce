import type { ReactNode } from 'react';
import type { CommunicationConsentRecord } from '@endora-commerce/contracts';
import { formatDateTime } from '@endora-commerce/admin-kit/lib';
import { Badge, EditorSection } from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { consentSourceLabels, consentWithdrawalLabels } from '../lib/labels.js';
import { languageName } from '../lib/language-name.js';
import { usePanelData } from './HistoryPanels.js';

/**
 * The customer's consents to e-mails (issue #2986), read only: only the customer agrees. The withdrawn
 * ones are listed too, because they are the proof an operator is asked for. A consent whose module is off
 * has no label and is headed by its code.
 */
export function ConsentsPanel({ customerId }: { customerId: string }): ReactNode {
  const t = useTranslation('customers');
  const { rows, loading, error } = usePanelData<CommunicationConsentRecord>(
    `/api/v1/admin/customers/${customerId}/communication-consents`,
    true,
  );
  return (
    <EditorSection title={t('detail.consents.title')} description={t('detail.consents.description')}>
      {loading ? (
        <p className="text-sm text-muted-foreground">{t('detail.panel.loading')}</p>
      ) : error ? (
        <p className="text-sm text-destructive">{error}</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('detail.consents.empty')}</p>
      ) : (
        <ul className="divide-y divide-border">
          {rows.map((consent) => (
            <Consent key={consent.id} consent={consent} />
          ))}
        </ul>
      )}
    </EditorSection>
  );
}

function Consent({ consent }: { consent: CommunicationConsentRecord }): ReactNode {
  const t = useTranslation('customers');
  const { language } = useTranslationContext();
  const facts: [string, ReactNode][] = [
    [t('detail.consents.given'), `${formatDateTime(consent.grantedAt, language)}, ${consentSourceLabels.label(t, consent.source)}`],
    [t('detail.consents.shop'), consent.shopName ?? t('detail.consents.shopGone')],
    [t('detail.consents.language'), languageName(consent.language, language) ?? consent.language],
  ];
  if (consent.senderName) facts.push([t('detail.consents.sender'), consent.senderName]);
  if (consent.withdrawnAt) {
    const how = consent.withdrawalSource ? `, ${consentWithdrawalLabels.label(t, consent.withdrawalSource)}` : '';
    facts.push([t('detail.consents.withdrawn'), `${formatDateTime(consent.withdrawnAt, language)}${how}`]);
  }
  facts.push([
    t('detail.consents.lastEmail'),
    consent.lastEmailAt ? formatDateTime(consent.lastEmailAt, language) : t('detail.consents.noEmail'),
  ]);
  return (
    <li className="space-y-3 py-4 text-sm first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-medium">{consent.label ?? consent.purposeCode}</h3>
        <Badge variant={consent.withdrawnAt ? 'secondary' : 'success'}>
          {t(consent.withdrawnAt ? 'detail.consents.status.withdrawn' : 'detail.consents.status.notWithdrawn')}
        </Badge>
      </div>
      <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[max-content_1fr]">
        {facts.map(([name, value]) => (
          <div key={name} className="contents">
            <dt className="text-muted-foreground">{name}</dt>
            <dd className="break-words">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="space-y-1">
        <p className="text-muted-foreground">{t('detail.consents.text')}</p>
        <p lang={consent.language} className="whitespace-pre-line break-words">
          {consent.text}
        </p>
      </div>
      {consent.notice || consent.privacyPolicyUrl ? (
        <div className="space-y-1">
          <p className="text-muted-foreground">{t('detail.consents.notice')}</p>
          {consent.notice ? (
            <p lang={consent.language} className="whitespace-pre-line break-words">
              {consent.notice}
            </p>
          ) : null}
          {consent.privacyPolicyUrl ? <p className="break-all">{consent.privacyPolicyUrl}</p> : null}
        </div>
      ) : null}
    </li>
  );
}
