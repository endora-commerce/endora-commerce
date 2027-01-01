import type { ReactNode } from 'react';
import { statusBadgeStyle, useAuth } from '@endora-commerce/admin-kit/lib';
import { Badge, Button, EditorSection } from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { moneyLabel } from '../lib/labels.js';
import { useQuoteOpportunity } from '../zones/use-quote-opportunity.js';
import { AssigneeName } from './AssigneeName.js';
import { OpportunityCustomFields } from './OpportunityCustomFields.js';
import { TagsSection } from './TagsSection.js';
import { QuoteLedNotice, useQuoteLedNoticeReason } from './QuoteLedNotice.js';

/**
 * `specs/209-quote-led-crm/` T063, FR-023, FR-024 — the quote's own Opportunity in the quote
 * page's sidebar, in quote-led mode. The quote *is* the record here, so the panel names no
 * Opportunity to open and offers nothing to link or create (FR-030): it says where the sale
 * stands — stage, owner, value, payer — and lets a holder of `crm:write` keep its tags and
 * custom fields, the two things the quote does not set. The owner follows the quote's assigned
 * operator and the value is computed from the quote and its order, so both are read only.
 *
 * Without an Opportunity (the pairing is pending, failed, skipped or detached, or the quote
 * predates the mode) it says so in one line — never why a pairing failed (FR-014).
 */
export function QuoteLedOpportunityPanel(props: {
  quoteRequestId: string;
  /** The quote's version on screen: a new one reads the stage, owner and value again. */
  quoteRequestVersion?: number | undefined;
  /**
   * The panel as it is outside the mode, for a quote the mode does not manage: a pre-mode 1:1
   * link (research R-14 A-8 — classic, beside the tabs), or a server that answers the mode off.
   */
  classic: ReactNode;
}): ReactNode {
  const { quoteRequestId, quoteRequestVersion, classic } = props;
  const { language } = useTranslationContext();
  const t = useTranslation('crm');
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('crm:write');
  const { state, reload, accept } = useQuoteOpportunity(quoteRequestId, quoteRequestVersion);
  const noticeReason = useQuoteLedNoticeReason();

  const unmanaged =
    (state.phase === 'ready' && state.pairing.legacy === true) ||
    (state.phase === 'none' && state.pairing?.state === 'off');
  if (unmanaged) return classic;

  return (
    <EditorSection title={t('quotePanel.title')} className="mt-4" contentClassName="space-y-3">
      {/* Checkpoint B — led here from the Opportunity's own address: say so, once. */}
      {noticeReason === 'opportunity' ? <QuoteLedNotice text={t('quoteLed.opportunityNotice')} /> : null}
      {state.phase === 'loading' ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t('quotePanel.loading')}
        </p>
      ) : null}
      {state.phase === 'failed' ? (
        <div className="space-y-2">
          <p role="alert" className="text-sm text-destructive">
            {t('quoteTabs.error')}
          </p>
          <Button type="button" variant="outline" className="min-h-11 sm:min-h-9" onClick={(): void => void reload()}>
            {t('quoteTabs.retry')}
          </Button>
        </div>
      ) : null}
      {state.phase === 'none' ? <p className="text-sm text-muted-foreground">{t('quoteTabs.none')}</p> : null}
      {state.phase === 'ready' ? (
        <div className="space-y-4 text-sm">
          {/* One fact under another: the panel is a section of a 20rem sidebar (#1452). */}
          <dl className="grid gap-y-3">
            <div>
              <dt className="text-muted-foreground">{t('quotePanel.field.stage')}</dt>
              <dd>
                <Badge className="font-medium" style={statusBadgeStyle(state.opportunity.status.color)}>
                  {state.opportunity.status.name}
                </Badge>
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">{t('quotePanel.field.owner')}</dt>
              <dd>
                <AssigneeName assignee={state.opportunity.assignee} />
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">{t('orderPanel.field.value')}</dt>
              <dd className="tabular-nums">{moneyLabel(state.opportunity.value, state.opportunity.currency, language)}</dd>
            </div>
            {state.opportunity.payerOrganization ? (
              <div>
                <dt className="text-muted-foreground">{t('opportunity.field.payer')}</dt>
                <dd className="[overflow-wrap:anywhere]">{state.opportunity.payerOrganization.name}</dd>
              </div>
            ) : null}
          </dl>
          <TagsSection opportunity={state.opportunity} canWrite={canWrite} onChange={accept} />
          <OpportunityCustomFields opportunity={state.opportunity} canWrite={canWrite} onChange={accept} />
        </div>
      ) : null}
    </EditorSection>
  );
}
