import { useEffect, useState, type ReactNode } from 'react';
import { PencilLine } from 'lucide-react';
import { Badge, Button, Section } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import type { QuoteRequestParties, RfqStatus } from '@endora-commerce/contracts';
import { addressLine, contactName, partiesChangeScope } from '../parties.js';
import { ChangePartiesDialog } from './ChangePartiesDialog.js';
import { contactRoleLabels, contactStatusLabels, payerKindLabels } from '../lib/labels.js';

/**
 * `specs/199-quote-request-parties/` T045 — the quote's payer, branch and contact on the detail's
 * Overview (FR-002, FR-005, FR-010, FR-015).
 *
 * Sections of the tab's one card, not a card of their own (Common Region: a frame inside a card is
 * a defect); the file keeps the task's name.
 *
 * - The payer is shown once with the branch when they are the same Organization (FR-002).
 * - States in words and an icon-free badge, never colour alone: *payer not set*, *fixed*,
 *   *deleted*, a head-office contact, an inactive / blocked contact or one that left (FR-010).
 * - No party links to an Organization's card: a scoped representative may see a payer or a head
 *   office they cannot open (PQ-3), and the reply does not say which ones they can.
 * - *Change quote parties* is offered only where something may still change (Hick); the server judges.
 */
export interface PartiesCardQuote {
  id: string;
  version: number;
  status: RfqStatus;
  salesChannelId?: string | null | undefined;
  sharedWithCustomer?: boolean | undefined;
  parties: QuoteRequestParties;
  /** The branch's VAT status line, when the detail resolved the Organization. */
  vatLine?: ReactNode;
  /** The branch's legal name, shown when it differs from its name (checkpoint B CR-3). */
  legalName?: string | null | undefined;
  /** The branch is a personal Organization: said as "individual customer" (checkpoint B CR-3). */
  isPersonal?: boolean | undefined;
}

function Lines({ children }: { children: ReactNode }): ReactNode {
  return <div className="space-y-1 text-sm">{children}</div>;
}

export function PartiesCard(props: {
  quote: PartiesCardQuote;
  /** Re-reads the quote after a change (and on a stale version). */
  onChanged: () => Promise<void>;
  /** Says the change was saved, beside the control that caused it. */
  onSavedMessage?: (message: string) => void;
  /** Issue #3238 — a reader without `rfqs:handle`: the parties are shown, *Change* is not offered. */
  readOnly?: boolean;
}): ReactNode {
  const t = useTranslation('quote_requests');
  const tCore = useTranslation('core');
  const { quote } = props;
  const { branch, payer, contact } = quote.parties;
  const [open, setOpen] = useState(false);
  /** Checkpoint B D-1: the refusal that made the card re-read the quote, until it is said. */
  const [stale, setStale] = useState<string | null>(null);
  const scope = partiesChangeScope({
    status: quote.status,
    sharedWithCustomer: quote.sharedWithCustomer,
    parties: quote.parties,
  });
  const scopeClosed = scope === null;
  const { onSavedMessage } = props;
  // The fresh quote no longer lets the parties change: the dialog goes, and the refusal is said on
  // the page rather than vanishing with it.
  useEffect(() => {
    if (stale === null || !scopeClosed) return;
    setOpen(false);
    setStale(null);
    onSavedMessage?.(t('parties.dialog.closedAfterReread', { message: stale }));
  }, [stale, scopeClosed, onSavedMessage, t]);
  const payerIsBranch = payer != null && payer.organizationId === branch.organizationId;
  const branchAddress = addressLine(branch.address);

  const changeButton =
    scope !== null && props.readOnly !== true ? (
      <Button variant="outline" size="sm" className="min-h-11 sm:min-h-8" onClick={(): void => setOpen(true)}>
        <PencilLine aria-hidden="true" />
        {t('parties.change')}
      </Button>
    ) : null;

  return (
    <>
      <div className="grid gap-6 md:grid-cols-2">
        <Section title={payerIsBranch ? t('parties.branchAndPayer') : t('parties.branch')} action={changeButton}>
          <Lines>
            <p className="font-medium">
              {branch.name}
              {branch.deleted ? (
                <Badge variant="destructive" className="ml-2">
                  {t('parties.deleted')}
                </Badge>
              ) : null}
              {payerIsBranch && quote.parties.payerFixedAt !== null ? (
                <Badge variant="outline" className="ml-2">
                  {t('parties.payer.fixed')}
                </Badge>
              ) : null}
            </p>
            {quote.legalName && quote.legalName !== branch.name ? <p className="text-muted-foreground">{quote.legalName}</p> : null}
            {quote.isPersonal ? <p className="text-muted-foreground">{tCore('rfq.detail.org.individualCustomer')}</p> : null}
            {branch.taxId ? <p className="text-muted-foreground">{t('parties.taxIdValue', { taxId: branch.taxId })}</p> : null}
            {branchAddress !== null ? <p className="text-muted-foreground">{branchAddress}</p> : null}
            {quote.vatLine ?? null}
          </Lines>
        </Section>

        {!payerIsBranch ? (
          <Section title={t('parties.payer')}>
            {payer ? (
              <Lines>
                <p className="font-medium">
                  {payer.name}
                  {payer.deleted ? (
                    <Badge variant="destructive" className="ml-2">
                      {t('parties.deleted')}
                    </Badge>
                  ) : null}
                  {quote.parties.payerFixedAt !== null ? (
                    <Badge variant="outline" className="ml-2">
                      {t('parties.payer.fixed')}
                    </Badge>
                  ) : null}
                </p>
                <p className="text-muted-foreground">{payerKindLabels.label(t, payer.kind)}</p>
                {payer.taxId ? <p className="text-muted-foreground">{t('parties.taxIdValue', { taxId: payer.taxId })}</p> : null}
                <p className="text-muted-foreground">{addressLine(payer.address) ?? t('parties.noAddress')}</p>
              </Lines>
            ) : (
              <Lines>
                <p>
                  <Badge variant="warning">{t('parties.payer.notSet')}</Badge>
                </p>
                <p className="text-muted-foreground">{t('parties.payer.notSetHint')}</p>
              </Lines>
            )}
          </Section>
        ) : null}

        <Section title={t('parties.contact')}>
          <Lines>
            <p className="font-medium">
              {contactName(contact)}
              {contact.role === 'head_office' ? (
                <Badge variant="secondary" className="ml-2">
                  {contactRoleLabels.label(t, contact.role)}
                </Badge>
              ) : null}
              {contact.status !== 'active' ? (
                <Badge variant="warning" className="ml-2">
                  {contactStatusLabels.label(t, contact.status)}
                </Badge>
              ) : null}
            </p>
            {contact.name !== null && contact.name.trim() !== '' ? (
              <p className="text-muted-foreground">
                <a className="underline underline-offset-2" href={`mailto:${contact.email}`}>
                  {contact.email}
                </a>
              </p>
            ) : null}
          </Lines>
        </Section>
      </div>

      {open && scope !== null ? (
        // Keyed by the version: a re-read quote starts the dialog again from what it now holds.
        <ChangePartiesDialog
          key={quote.version}
          quote={quote}
          scope={scope}
          staleNotice={stale}
          onClose={(): void => {
            setOpen(false);
            setStale(null);
          }}
          onStale={async (message): Promise<void> => {
            await props.onChanged();
            setStale(message);
          }}
          onSaved={async (): Promise<void> => {
            setOpen(false);
            setStale(null);
            props.onSavedMessage?.(t('parties.dialog.saved'));
            await props.onChanged();
          }}
        />
      ) : null}
    </>
  );
}
