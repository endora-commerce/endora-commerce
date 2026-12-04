import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import { apiClient } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription, Button, Label } from '@endora-commerce/admin-kit/ui';
import { ModalDialog } from '@endora-commerce/admin-kit/components';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { ERROR_CODES, type AdminChangeQuoteRequestParties, type QuoteRequestParties } from '@endora-commerce/contracts';
import {
  contactChoosable,
  contactName,
  contactOptionsFor,
  partiesRefusalOf,
  partiesRefusalShownVerbatim,
  type PartiesChangeScope,
} from '../parties.js';
import { contactRoleLabels, contactStatusLabels, currentContactNoteLabels } from '../lib/labels.js';
import { usePartyCandidates } from '../party-candidates.js';
import { BranchPicker, ContactSelect, PayerSelect, PayerSummary, type ChosenBranch } from './PartyFields.js';

/**
 * `specs/196-quote-request-parties/` T045 — *Change quote parties*: the contact, the branch and the
 * payer of a quote, as far as {@link PartiesChangeScope} lets them change (contracts/admin-api.md §3).
 *
 * - Only what the operator changed is sent, with `If-Match`.
 * - The route's own refusals ({@link partiesRefusalShownVerbatim}) are said inside the dialog, in
 *   the server's words (already in the operator's language), in a live region mounted empty
 *   (WCAG 4.1.3); any other failure gets a generic sentence and is logged. A stale version hands
 *   the server's sentence to the caller, which re-reads the quote and either starts the dialog
 *   again from the fresh quote or closes it when the parties can no longer change (D-1).
 * - In P7 mode (an `Approved` quote whose contact is not a branch member) only the branch's
 *   eligible accounts are offered, and the dialog says why (Tesler: the rule is the system's to
 *   carry, not the operator's to discover by a refusal).
 */
export interface ChangePartiesQuote {
  id: string;
  version: number;
  salesChannelId?: string | null | undefined;
  sharedWithCustomer?: boolean | undefined;
  parties: QuoteRequestParties;
}

export function ChangePartiesDialog(props: {
  quote: ChangePartiesQuote;
  scope: PartiesChangeScope;
  onClose: () => void;
  /** The quote was written: the caller re-reads it and says so. */
  onSaved: () => void | Promise<void>;
  /**
   * The quote moved on meanwhile (`VERSION_CONFLICT`, in the server's words): the caller re-reads
   * it and says so — on the page when the fresh quote no longer lets the parties change, else in
   * the dialog started again from the fresh quote (`staleNotice`).
   */
  onStale: (message: string) => void | Promise<void>;
  /** The refusal that made the caller re-read the quote; said until the operator acts again. */
  staleNotice?: string | null;
}): ReactNode {
  const t = useTranslation('quote_requests');
  const { quote, scope } = props;
  const stored = quote.parties;
  const formId = useId();
  const refusalId = `${formId}-refusal`;
  const introId = `${formId}-intro`;
  const consequenceId = `${formId}-consequence`;
  const [branch, setBranch] = useState<ChosenBranch>({
    organizationId: stored.branch.organizationId,
    name: stored.branch.name,
    taxId: stored.branch.taxId,
    rootName: null,
  });
  const [contactId, setContactId] = useState(stored.contact.customerAccountId);
  const [payerId, setPayerId] = useState(stored.payer?.organizationId ?? '');
  const [busy, setBusy] = useState(false);
  /** The operator left the contact select: only then is a blank contact said as an error (item 4). */
  const [contactTouched, setContactTouched] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const shared = quote.sharedWithCustomer !== false;
  const branchChanged = branch.organizationId !== stored.branch.organizationId;

  const candidates = usePartyCandidates({
    organizationId: branch.organizationId,
    salesChannelId: quote.salesChannelId,
    quoteRequestId: quote.id,
  });
  const ready = candidates.status === 'ready' && candidates.organizationId === branch.organizationId ? candidates.data : null;
  // The stored branch arrives without its head office; the candidates name it, so the field reads
  // as the search names a branch ("branch — head office", owner manual test 2026-12-04, item 2).
  const shownBranch: ChosenBranch =
    branch.rootName === null && ready?.root != null ? { ...branch, rootName: ready.root.name } : branch;
  // When the buyer search is the first field, focus starts on Cancel instead: the search opens its
  // list on focus, which hid the current buyer behind an empty query (item 2). Without it the
  // kit's default, the first field, stands.
  const cancelRef = useRef<HTMLButtonElement>(null);
  // CR-1 (checkpoint B): a native select whose value is none of its options shows its first enabled
  // option as if chosen, a choice the operator never made and, with one option, cannot make again.
  // What the selects show, what is sent and what Save waits for are therefore read from the options
  // actually offered: a stored party that is not among them starts from the placeholder and is
  // named in words beside it instead.
  const contactOptions = ready !== null ? contactOptionsFor(ready.contacts, scope.contact) : [];
  const shownContactId = contactOptions.some((c) => c.customerAccountId === contactId) ? contactId : '';
  const shownPayerId = ready?.candidates.some((c) => c.organizationId === payerId) === true ? payerId : '';

  // A new branch keeps the contact only while it is still one the new branch offers (R3-R3); the
  // operator otherwise picks again before the change can be saved.
  useEffect(() => {
    if (ready === null || !branchChanged) return;
    setContactId((current) =>
      ready.contacts.some((c) => c.customerAccountId === current && contactChoosable(c.eligibility, shared)) ? current : '',
    );
  }, [ready, branchChanged, shared]);

  const payerPickable =
    scope.payer === 'pick' || (scope.payer === 'draftRepick' && !branchChanged && ready?.storedPayerIsCandidate === false);
  // FR-009: a branch change keeps the stored payer; a branch that payer does not pay for is a
  // different customer (the route's `different_customer`), said before the operator saves.
  const payerLeavesBranch =
    branchChanged && ready !== null && stored.payer != null && !ready.candidates.some((c) => c.organizationId === stored.payer?.organizationId);

  const body: AdminChangeQuoteRequestParties = {
    ...(scope.contact !== 'none' && shownContactId !== '' && shownContactId !== stored.contact.customerAccountId
      ? { customerAccountId: shownContactId }
      : {}),
    ...(scope.branch && branchChanged ? { organizationId: branch.organizationId } : {}),
    ...(payerPickable && shownPayerId !== '' && shownPayerId !== (stored.payer?.organizationId ?? '')
      ? { payerOrganizationId: shownPayerId }
      : {}),
  };
  const changed = Object.keys(body).length > 0;
  // Save waits on what the select shows (CR-1): a stored contact that is not offered shows the
  // placeholder, so the operator picks one before anything is saved.
  const contactMissing = scope.contact !== 'none' && shownContactId === '';
  const canSave = ready !== null && changed && !contactMissing && !payerLeavesBranch && !busy;

  const save = async (): Promise<void> => {
    if (!canSave) return;
    setBusy(true);
    setRefusal(null);
    try {
      await apiClient.patch(`/api/v1/admin/quote-requests/${quote.id}/parties`, body, {
        headers: { 'If-Match': `"${quote.version}"` },
      });
      await props.onSaved();
    } catch (err) {
      const refused = partiesRefusalOf(err);
      if (refused !== null && refused.code === ERROR_CODES.VERSION_CONFLICT && partiesRefusalShownVerbatim(refused)) {
        // The caller re-reads the quote and says so; this dialog may be started again meanwhile.
        setBusy(false);
        await props.onStale(refused.message);
        return;
      }
      if (refused !== null && partiesRefusalShownVerbatim(refused)) {
        setRefusal(refused.message);
      } else {
        console.error('[quote_requests] change parties failed with an error the contract does not list for this route', {
          quoteRequestId: quote.id,
          body,
          error: err,
        });
        setRefusal(t('parties.dialog.error'));
      }
    } finally {
      setBusy(false);
    }
  };

  // The stored contact is not among the offered accounts: it left the tree (FR-010), or P7 offers
  // only the branch's accounts. Named, so a blank select does not read as "no contact".
  const currentUnlisted =
    ready !== null && !branchChanged && !contactOptions.some((c) => c.customerAccountId === stored.contact.customerAccountId);
  // Owner manual test 2026-12-04, item 4: on open the note only names the current contact and its
  // standing; why it cannot stay is said, as an error, once the operator left the select blank —
  // the aria-invalid-after-touch rule of the create screen.
  const contactInvalid = contactTouched && contactMissing;
  const storedStanding =
    stored.contact.status !== 'active'
      ? contactStatusLabels.label(t, stored.contact.status)
      : stored.contact.role !== null
        ? contactRoleLabels.label(t, stored.contact.role)
        : null;
  const currentContactNote = contactInvalid
    ? currentContactNoteLabels.label((key) => t(key, { name: contactName(stored.contact) }), stored.contact.status)
    : t('parties.dialog.currentContact.current', {
        name:
          storedStanding === null
            ? contactName(stored.contact)
            : t('parties.option.withNote', { option: contactName(stored.contact), note: storedStanding }),
      });
  const contactNoteId = currentUnlisted ? `${formId}-current` : contactInvalid ? `${formId}-contact-required` : undefined;
  const storedPayerUnlisted =
    ready !== null && stored.payer != null && !ready.candidates.some((c) => c.organizationId === stored.payer?.organizationId);
  const selectedPayer = ready?.candidates.find((c) => c.organizationId === shownPayerId) ?? null;
  // Checkpoint B D-2 (US1-11, FR-009a as built): on a quote the customer sees, a new contact is
  // e-mailed the quote and the previous one loses it unless an administrator of the Organization.
  // Said before Save, which it describes (Tesler: an outbound e-mail and an access loss in one click).
  const newContact =
    shared && body.customerAccountId !== undefined
      ? (contactOptions.find((c) => c.customerAccountId === body.customerAccountId) ?? null)
      : null;
  const contactChangeNote = newContact !== null ? t('parties.dialog.contactChangeShared', { name: contactName(newContact) }) : null;
  const intro =
    scope.contact === 'branchOnly' ? t('parties.dialog.branchOnly') : scope.contact === 'none' ? t('parties.dialog.payerOnly') : null;

  return (
    <ModalDialog
      title={t('parties.dialog.title')}
      onClose={props.onClose}
      busy={busy}
      dismissOnScrim={false}
      widthClassName="max-w-xl"
      {...(scope.branch ? { initialFocusRef: cancelRef } : {})}
      {...(intro !== null ? { 'aria-describedby': introId } : {})}
      footer={
        <>
          <Button ref={cancelRef} variant="outline" onClick={props.onClose} disabled={busy}>
            {t('parties.dialog.cancel')}
          </Button>
          <Button
            onClick={(): void => void save()}
            disabled={!canSave}
            aria-busy={busy || undefined}
            aria-describedby={contactChangeNote !== null ? consequenceId : undefined}
          >
            {busy ? <Loader2 aria-hidden="true" className="motion-safe:animate-spin" /> : null}
            {busy ? t('parties.dialog.saving') : t('parties.dialog.save')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {intro !== null ? (
          <p id={introId} className="text-sm text-muted-foreground">
            {intro}
          </p>
        ) : null}

        {scope.branch ? (
          <div className="space-y-1">
            <Label htmlFor={`${formId}-branch`}>{t('parties.branch')}</Label>
            <BranchPicker
              id={`${formId}-branch`}
              value={shownBranch}
              onChange={(next): void => {
                if (next === null) return;
                setBranch(next);
                // A new buyer starts its contact afresh, untouched, as the create screen does.
                setContactTouched(false);
              }}
              disabled={busy}
            />
            <p className="text-xs text-muted-foreground">{t('parties.dialog.branchHint')}</p>
          </div>
        ) : null}

        {/* Mounted before it has text, so the read and its outcome are announced. */}
        <p role="status" className="text-sm text-muted-foreground empty:hidden">
          {candidates.status === 'loading' ? t('parties.candidates.loading') : null}
        </p>
        {candidates.status === 'failed' ? (
          <Alert variant="destructive">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
              <span>{t('parties.candidates.error')}</span>
              <Button size="sm" variant="outline" className="min-h-11 sm:min-h-8" onClick={candidates.retry}>
                {t('parties.retry')}
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}

        {ready !== null && scope.contact !== 'none' ? (
          <div className="space-y-1">
            <Label htmlFor={`${formId}-contact`}>{t('parties.contact')}</Label>
            {currentUnlisted ? (
              <p id={`${formId}-current`} className={contactInvalid ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
                {currentContactNote}
              </p>
            ) : null}
            <ContactSelect
              ariaDescribedBy={contactNoteId}
              invalid={contactInvalid}
              onBlur={(): void => setContactTouched(true)}
              id={`${formId}-contact`}
              candidates={ready}
              value={shownContactId}
              onChange={setContactId}
              mode={scope.contact}
              shared={shared}
              currentContactId={scope.contact === 'branchOnly' || branchChanged ? undefined : stored.contact.customerAccountId}
              disabled={busy}
            />
            {contactInvalid && !currentUnlisted ? (
              <p id={`${formId}-contact-required`} className="text-xs text-destructive">
                {t('parties.contact.required')}
              </p>
            ) : null}
            {scope.contact === 'branchOnly' && ready.contacts.every((c) => !(c.role === 'branch' && c.eligibility === 'eligible')) ? (
              <p className="text-xs text-destructive">{t('parties.dialog.noBranchAccount')}</p>
            ) : null}
          </div>
        ) : null}

        {ready !== null ? (
          <div className="space-y-1">
            {payerPickable ? (
              <>
                <Label htmlFor={`${formId}-payer`}>{t('parties.payer')}</Label>
                {storedPayerUnlisted && stored.payer != null ? (
                  <p id={`${formId}-payer-current`} className="text-xs text-muted-foreground">
                    {t('parties.dialog.currentPayerGone', { name: stored.payer.name })}
                  </p>
                ) : null}
                <PayerSelect
                  id={`${formId}-payer`}
                  candidates={ready}
                  value={shownPayerId}
                  onChange={setPayerId}
                  ariaDescribedBy={
                    storedPayerUnlisted ? `${formId}-payer-current ${formId}-payer-summary` : `${formId}-payer-summary`
                  }
                  disabled={busy}
                />
                <PayerSummary id={`${formId}-payer-summary`} payer={selectedPayer} />
              </>
            ) : (
              <>
                <p className="text-sm font-medium">{t('parties.payer')}</p>
                <p className="text-sm">{stored.payer ? stored.payer.name : t('parties.payer.notSet')}</p>
                {/* A buyer this payer does not pay for is refused below; saying the payer stays too contradicts it (item 3). */}
                {payerLeavesBranch ? null : (
                  <p className="text-xs text-muted-foreground">
                    {scope.payer === 'fixed' ? t('parties.dialog.payerFixed') : t('parties.dialog.payerStays')}
                  </p>
                )}
              </>
            )}
            {payerLeavesBranch ? (
              <p className="text-xs text-destructive">{t('parties.dialog.payerLeavesBranch')}</p>
            ) : null}
          </div>
        ) : null}

        {ready !== null && scope.contact === 'none' ? (
          <p className="text-xs text-muted-foreground">
            {t('parties.dialog.contactKept', { name: contactName(stored.contact) })}
          </p>
        ) : null}

        {contactChangeNote !== null ? (
          <p id={consequenceId} className="text-sm text-muted-foreground">
            {contactChangeNote}
          </p>
        ) : null}

        <p id={refusalId} role="alert" className="text-sm text-destructive empty:hidden">
          {refusal ?? (props.staleNotice ? t('parties.dialog.reread', { message: props.staleNotice }) : null)}
        </p>
      </div>
    </ModalDialog>
  );
}
