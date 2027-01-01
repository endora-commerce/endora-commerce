import { Fragment, useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AlertTriangle, ExternalLink, FileText, Mail, ShieldOff, Store, UserRound } from 'lucide-react';
import { ApiError, apiBaseUrl, formatDate, formatDateTime, formatMoney, formatNumber, useAuth, useModulePresence } from '@endora-commerce/admin-kit/lib';
import { ConfirmDialog, RowActionMenu, RowActionMenuItem, RowActionMenuSeparator } from '@endora-commerce/admin-kit/components';
import { Alert, AlertDescription, Badge, Button, Card, CardContent, CardHeader, CardTitle, Checkbox, InlineStatus, Input, Label, Select, PageHeader, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Textarea, useInlineStatus, type InlineStatusState, DecimalInput, focusInvalidDecimal } from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { returnsClient, type RefundPaymentMethodOption, type ReturnShipmentRow, type SettlementBody } from '../api/returns-client.js';
import { localizedText, returnStatusName } from '../labels.js';
import { ResolutionRadioGroup } from '../components/ResolutionRadioGroup.js';
import { NO_REFUND_MADE, NotMadeRefused, OtherPaymentsReported, OtherStatedMadeWarning, RefundMadeFields, completeRefundMade, type RefundMade } from '../components/RefundStatements.js';
import { ClosedCaseRefundCard } from '../components/ClosedCaseRefundCard.js';
import { RefundAccountField } from '../components/RefundAccountField.js';
import { RefundPayoutCard } from '../components/RefundPayoutCard.js';
import { HeldByUnconfirmedRefunds, heldByReturns } from '../components/HeldByUnconfirmedRefunds.js';
import { OrderToCancelNote } from '../components/OrderToCancelNote.js';
import { PaymentNotRecorded } from '../components/PaymentNotRecorded.js';
import { ReimbursementCard } from '../components/ReimbursementCard.js';
import { UNFINISHED_SETTLEMENT_CARD_ID, UnfinishedSettlementCard } from '../components/UnfinishedSettlementCard.js';
import { useFocusOnceRendered } from '../components/useFocusOnceRendered.js';
import { useSettlementPreview } from '../components/useSettlementPreview.js';
import { SettlementSum } from '../components/SettlementSum.js';
import { ReplaceCorrectionForm } from '../components/CorrectionReplacement.js';
import { RejectReturnDialog } from '../components/RejectReturnDialog.js';
import { RecordInboundShipmentDialog } from '../components/RecordInboundShipmentDialog.js';
import { ConsumerWithdrawalMark } from '../components/ConsumerWithdrawalMark.js';
import { WithdrawalAcknowledgementCard } from '../components/WithdrawalAcknowledgementCard.js';
import { DeliveryRefusedField, withheldOnRefusedParcel } from '../components/DeliveryRefusedField.js';
import {
  DeductionKindField,
  declaredWithOnlyKind,
  deductionRefusal,
  deductionRefusalTarget,
  type DeclaredDeduction,
} from '../components/DeductionKindField.js';
import { CONSUMER_WITHDRAWAL_PANEL_ID, ConsumerWithdrawalPanel } from './ConsumerWithdrawalPanel.js';

import type {
  CorrectionReplacement,
  PaymentNotRecordedChoice,
  ReturnCaseDetail,
  ReturnReasonDto,
  ReturnStatusDto,
  ReturnTransitionDto,
  SettlementPrefill,
  SettlementResult,
} from '@endora-commerce/contracts';
import { pickMethodName } from '@endora-commerce/contracts';

type Resolution = SettlementPrefill['defaultResolution'];
const RESOLUTIONS: readonly Resolution[] = ['refund', 'credit', 'replacement', 'repair'];

export interface RefundMethodChoice {
  id: string;
  label: string;
}

/** Refusals of the sum that say the form was read before the order's payment became known (issue #3765). */
const OUTDATED_FORM: ReadonlySet<string> = new Set(['RETURN_PAYMENT_RECORDED', 'RETURN_PAYMENT_STATED_RECEIVED']);

/** What the form says of the method chosen for a consumer's refund (issue #905), or `null`. */
export function refundMethodNoteOf(input: {
  consumerWithdrawal: boolean;
  chosenId: string;
  orderMethodId: string | null;
  /** The methods that need no consent; left out: none is needed. */
  withoutConsent: readonly string[] | undefined;
  orderMethodKind: string | undefined;
}): 'refundMethodNeedsConsent' | 'refundMethodConsented' | 'refundInCash' | null {
  if (!input.consumerWithdrawal || input.chosenId === '') return null;
  // Cash cannot be sent back: the order's own method then means handing it over.
  if (input.chosenId === input.orderMethodId) return input.orderMethodKind === 'pickup' ? 'refundInCash' : null;
  if (!input.withoutConsent) return 'refundMethodConsented';
  return input.withoutConsent.includes(input.chosenId) ? null : 'refundMethodNeedsConsent';
}

/**
 * The refund payment methods the settlement form offers, by name (issue #905):
 * the order's own method first and marked as such, then the rest by name. The
 * order's method stays on the list when the payment-method list does not hold
 * it, and so does a chosen id the list does not know, so the form never loses
 * the value it is about to send.
 */
export function refundMethodChoices(input: {
  methods: readonly RefundPaymentMethodOption[];
  orderMethodId: string | null;
  chosenId: string;
  language: string;
  orderMethodLabel: (name: string) => string;
  orderMethodUnnamedLabel: string;
  /** Issue #3395 — the order was bought on a credit limit, which pays nothing out: its method is not offered. */
  withoutOrderMethod?: boolean;
  /** Issue #905 — a consumer withdrawal from an order not paid by a credit limit: no credit limit is offered. */
  withoutCreditLimit?: boolean;
}): RefundMethodChoice[] {
  // Issue #905 — the names are kept by locale (`pl-PL`) and the admin's language is `pl`: one language.
  const nameOf = (m: RefundPaymentMethodOption): string => pickMethodName(m.name, input.language) || m.code;
  const others = input.methods
    .filter((m) => m.id !== input.orderMethodId && !(input.withoutCreditLimit && m.kind === 'credit_limit'))
    .map((m) => ({ id: m.id, label: nameOf(m) }))
    .sort((a, b) => a.label.localeCompare(b.label, input.language));
  const choices: RefundMethodChoice[] = [];
  if (input.orderMethodId && !input.withoutOrderMethod) {
    const own = input.methods.find((m) => m.id === input.orderMethodId);
    choices.push({
      id: input.orderMethodId,
      label: own ? input.orderMethodLabel(nameOf(own)) : input.orderMethodUnnamedLabel,
    });
  }
  choices.push(...others);
  if (input.chosenId && !choices.some((c) => c.id === input.chosenId)) {
    choices.push({ id: input.chosenId, label: input.chosenId });
  }
  return choices;
}

/**
 * Who authorized the case and when (`specs/180-off-platform-complaints/` FR-A41 –
 * FR-A43): "{at} by {name}", "{at} by former administrator" for an id that resolves
 * to no administrator, "{at}, authorizer unknown" when none was recorded, or "Not
 * yet".
 */
export function authorizedText(
  rc: Pick<ReturnCaseDetail, 'authorizedAt' | 'authorizedBy' | 'timeZone'>,
  tr: (key: string, params?: Record<string, string | number>) => string,
  language: string,
): string {
  if (!rc.authorizedAt) return tr('detail.notAuthorized');
  const at = formatDateTime(rc.authorizedAt, language, rc.timeZone);
  if (!rc.authorizedBy?.adminUserId) return tr('detail.authorizedUnknown', { at });
  if (rc.authorizedBy.name === null) return tr('detail.authorizedByFormer', { at });
  return tr('detail.authorizedBy', { at, name: rc.authorizedBy.name });
}

/**
 * Whether the page offers the settlement form: for goods received, for a
 * consumer's withdrawal no goods are expected for once it is authorized
 * (issue #3824), and for an off-platform case from its authorization until it
 * is closed, whether or not goods were received (180 D-5).
 */
function isSettledHere(
  rc: Pick<ReturnCaseDetail, 'statusCode' | 'offPlatform' | 'authorizedAt' | 'resolutionType' | 'settlesWithoutGoods'>,
  terminal: boolean,
): boolean {
  return (
    rc.statusCode === 'received' ||
    rc.settlesWithoutGoods === true ||
    (rc.offPlatform === true && rc.authorizedAt != null && rc.resolutionType == null && !terminal)
  );
}

/** Returns / RMA case detail (feature 046, US2/US4/US5/US6). */
export function ReturnDetail(): ReactNode {
  const t = useTranslation('core');
  const tr = useTranslation('returns');
  const { language } = useTranslationContext();
  // Issue #3338 — every write of this screen answers to `returns:write`, and a link is
  // offered only to an operator who may open what it leads to.
  const { hasPermission } = useAuth();
  const { isPresent } = useModulePresence();
  const canWrite = hasPermission('returns:write');
  const canOpenOrder = hasPermission('orders:read');
  const canOpenCustomer = hasPermission('customers:read') && isPresent('customers');
  const canOpenOrganization = hasPermission('customers:read') && isPresent('organizations');
  const canOpenInvoice = hasPermission('invoices:read') && isPresent('invoices');
  const consentHintId = useId();
  const correctionRequiredHintId = useId();
  const refundWarningId = useId();
  const debitNoteWarningId = useId();
  const paymentMethodHintId = useId();
  const commentBoxId = useId();
  const commentVisibleId = useId();
  const commentNotifyId = useId();
  const commentNotifyHintId = useId();
  const { id = '' } = useParams<{ id: string }>();
  const [rc, setRc] = useState<ReturnCaseDetail | null>(null);
  const [transitions, setTransitions] = useState<ReturnTransitionDto[]>([]);
  // PO ruling on #945 (Q3): a terminal status of the configured graph closes the consent.
  const [statusIsTerminal, setStatusIsTerminal] = useState(false);
  const [shipments, setShipments] = useState<ReturnShipmentRow[]>([]);
  // Issue #1472 — transitions are named by their target status, in the operator's language.
  const [statuses, setStatuses] = useState<ReturnStatusDto[]>([]);
  // Issue #3791 — every reason, a switched-off one included, to name the one of each line.
  const [reasons, setReasons] = useState<ReturnReasonDto[]>([]);
  // `undefined` while loading or for a case without an order; `null` when the order cannot be read.
  const [orderNumber, setOrderNumber] = useState<string | null | undefined>(undefined);
  const [prefill, setPrefill] = useState<SettlementPrefill | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The returns whose unconfirmed refunds left no room for this one (issue #3419). */
  const [heldBy, setHeldBy] = useState<string[]>([]);
  // The case could not be loaded and the API said nothing: the message is the screen's own,
  // translated at render so `refresh` does not depend on the bundle.
  const [loadFailed, setLoadFailed] = useState(false);
  // Issue #1472 (README rule from #1499): an action's result is an InlineStatus beside the
  // control that produced it; errors stay a banner. The settlement card and the reject dialog
  // go away with their result, so theirs is said beside the case's actions.
  const actionsStatus = useInlineStatus();
  const shipmentsStatus = useInlineStatus();
  const commentsStatus = useInlineStatus();
  const correctiveInvoiceStatus = useInlineStatus();
  // Issue #311 — the rejection reason is asked for in a dialog, not `window.prompt()`.
  const [rejecting, setRejecting] = useState(false);
  // Issue #905 — *Record inbound shipment* asks for the tracking number first.
  const [recordingShipment, setRecordingShipment] = useState(false);
  const recordShipmentRef = useRef<HTMLButtonElement>(null);
  const rejectButtonRef = useRef<HTMLButtonElement>(null);
  const actionsCardRef = useRef<HTMLDivElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const focusOnceRendered = useFocusOnceRendered();
  // The card and the form take each other's place, with the button that was pressed.
  const settleAnew = (): void => {
    setSettlingAnew(true);
    focusOnceRendered(() => document.querySelector<HTMLElement>('input[name="resolution"]:checked'));
  };
  const backToStarted = (): void => {
    setSettlingAnew(false);
    focusOnceRendered(() => document.getElementById(UNFINISHED_SETTLEMENT_CARD_ID));
  };
  // A rejected case is not rejected again: once its button has gone, the card takes the focus.
  const focusCardOnceRejected = useRef(false);
  useEffect(() => {
    if (!focusCardOnceRejected.current || rejectButtonRef.current !== null) return;
    focusCardOnceRejected.current = false;
    actionsCardRef.current?.focus();
  });

  const [commentBody, setCommentBody] = useState('');
  // `specs/180-off-platform-complaints/` D-16 — a new comment is internal until the
  // operator says otherwise: since FR-A20 a visible comment with *notify* is e-mailed.
  const [commentVisible, setCommentVisible] = useState(false);
  const [commentNotify, setCommentNotify] = useState(false);

  const [resolution, setResolution] = useState<Resolution>('refund');
  const [paymentMethodId, setPaymentMethodId] = useState('');
  // `undefined` while loading, `null` when the list cannot be read (module off,
  // no permission): the field then falls back to the method's id.
  const [paymentMethods, setPaymentMethods] = useState<RefundPaymentMethodOption[] | null | undefined>(undefined);
  // Issue #3757 — what became of the money of an order with no recorded payment.
  const [paymentChoice, setPaymentChoice] = useState<PaymentNotRecordedChoice | null>(null);
  const [paymentChoiceMissing, setPaymentChoiceMissing] = useState(false);
  const paymentChoiceRef = useRef<HTMLInputElement>(null);
  // `NaN` while a field holds text that is no number: neither settled nor asked about.
  const [approved, setApproved] = useState<Record<string, number>>({});
  // Issue #876 — the delivery and surcharge a consumer's completing withdrawal
  // refunds. Only an amount the operator edited is sent (ruling Q2 on PR #965):
  // an omitted one settles at the default recomputed under the order's lock,
  // a sent one exactly as typed, 0 included.
  const [approvedCharges, setApprovedCharges] = useState<{ delivery?: number; surcharge?: number }>({});
  // Issue #150 — a correction is asked for by default, as the screen always
  // did; the control exists because "not requested" is one of the three
  // outcomes below and an operator has to be able to reach it deliberately.
  const [createCorrectiveInvoice, setCreateCorrectiveInvoice] = useState(true);
  // Issue #2903 — the operator's word that no earlier attempt paid or issued anything.
  const [nothingDoneEarlier, setNothingDoneEarlier] = useState(false);
  // Issue #2903 — the operator's word that an unconfirmed refund was not made; `settlingAnew`
  // shows the form in place of the started settlement, for them to give it.
  const [refundNotMade, setRefundNotMade] = useState(false);
  const [settlingAnew, setSettlingAnew] = useState(false);
  // Issue #3342 — or that it was made, for a case that stored no decision; `null` while not stated.
  const [refundMade, setRefundMade] = useState<RefundMade | null>(null);
  // Issue #2787 (PR 3) — what each reduced return line withheld, as declared
  // here, and which part the last attempt to settle found missing.
  const [declared, setDeclared] = useState<Record<string, DeclaredDeduction>>({});
  const [deductionMissing, setDeductionMissing] = useState<{ itemId: string; part: 'kind' | 'reason' } | null>(null);
  const deductionKindRef = useRef<HTMLInputElement>(null);
  const deductionReasonRef = useRef<HTMLInputElement>(null);
  const sumRef = useRef<HTMLElement>(null);
  const debitNoteStatus = useInlineStatus();
  const [debitNoteBusy, setDebitNoteBusy] = useState(false);
  const [settlement, setSettlement] = useState<SettlementResult | null>(null);
  // 180 FR-B33a — how an off-platform case was settled outside the platform.
  const [resolutionNote, setResolutionNote] = useState('');
  const [noteError, setNoteError] = useState(false);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const noteId = useId();
  const noteHintId = useId();
  const noteErrorId = useId();

  const refresh = useCallback(async (): Promise<void> => {
    setError(null);
    setHeldBy([]);
    setLoadFailed(false);
    try {
      const [detail, graph, ship, reasonList] = await Promise.all([
        returnsClient.get(id),
        returnsClient.statuses(),
        returnsClient.shipments(id).catch(() => []),
        returnsClient.reasons().catch(() => []),
      ]);
      setReasons(reasonList);
      setRc(detail);
      setTransitions(graph.transitions.filter((t) => t.fromStatusCode === detail.statusCode));
      setStatuses(graph.statuses);
      const terminal = graph.statuses.some((s) => s.code === detail.statusCode && s.isTerminal);
      setStatusIsTerminal(terminal);
      setShipments(ship);
      if (canWrite && isSettledHere(detail, terminal)) {
        const pf = await returnsClient.settlementPrefill(id);
        setPrefill(pf);
        // Feature 155 (owner ruling R1) — the stored approved amount, not the
        // amount paid: a complaint line that was not returnable at purchase is
        // stored at 0, so nothing is refunded for it unless the operator sets it.
        setApproved(Object.fromEntries(pf.items.map((it) => [it.returnCaseItemId, it.approvedRefundAmount])));
        setApprovedCharges({});
        setDeclared({});
        setPaymentChoice(null);
        setPaymentChoiceMissing(false);
        setDeductionMissing(null);
        setNothingDoneEarlier(false);
        setRefundNotMade(false);
        setSettlingAnew(false);
        setRefundMade(null);
        // Issue #905 (design D1) — a refund to the order's own payment method.
        setResolution(pf.defaultResolution ?? 'refund');
        // Not for an order on a credit limit: what is paid out goes another way (issue #3395).
        setPaymentMethodId(pf.creditDebt ? '' : (pf.defaultRefundPaymentMethodId ?? ''));
        // Issue #2754 — a complaint before the order's first VAT invoice has its correction.
        if (pf.correctiveInvoiceRequired === true) setCreateCorrectiveInvoice(true);
      } else {
        setPrefill(null);
      }
    } catch (err) {
      if (err instanceof ApiError) setError(err.envelope.error.message);
      else setLoadFailed(true);
    }
  }, [id, canWrite]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  /** The account and the consent were recorded from the settlement form, whose other choices stay. */
  const rereadRefundConsent = async (): Promise<void> => {
    const [detail, pf] = await Promise.all([returnsClient.get(id), returnsClient.settlementPrefill(id)]);
    setRc(detail);
    setPrefill((current) => {
      if (!current) return current;
      const { refundMethodsWithoutConsent: _before, ...rest } = current;
      return pf.refundMethodsWithoutConsent ? { ...rest, refundMethodsWithoutConsent: pf.refundMethodsWithoutConsent } : rest;
    });
  };

  // Issue #1472 — the order by its number. Best effort: the order belongs to `orders`.
  const orderId = canOpenOrder ? (rc?.orderId ?? null) : null;
  useEffect(() => {
    if (!orderId) return undefined;
    let live = true;
    returnsClient
      .orderBusinessId(orderId)
      .then((number) => {
        if (live) setOrderNumber(number || null);
      })
      .catch(() => {
        if (live) setOrderNumber(null);
      });
    return (): void => {
      live = false;
    };
  }, [orderId]);

  useEffect(() => {
    // Only the settlement form reads them.
    if (!canWrite) return undefined;
    let live = true;
    returnsClient
      .refundPaymentMethods()
      .then((list) => {
        if (live) setPaymentMethods(Array.isArray(list) && list.length > 0 ? list : null);
      })
      .catch(() => {
        if (live) setPaymentMethods(null);
      });
    return (): void => {
      live = false;
    };
  }, [canWrite]);

  const run = useCallback(
    async (fn: () => Promise<unknown>, ok: string, status: InlineStatusState): Promise<void> => {
      setError(null);
      status.clear();
      try {
        await fn();
        await refresh();
        status.show(ok);
      } catch (err) {
        setError(err instanceof ApiError ? err.envelope.error.message : t('returns.detail.actionFailed'));
      }
    },
    [refresh, t],
  );

  // Issue #2787 (PR 3) — the return lines approved below their default,
  // whose deduction the operator declares: a fee or damages, and why.
  const movesMoney = resolution === 'refund' || resolution === 'credit';
  // Issue #3757 — a refund starts from paying nothing out. A credit cannot lower what is left to pay, so the
  // operator has to say for it that the money did arrive.
  const paymentMissing = prefill?.paymentNotRecorded === true && movesMoney;
  const paymentSaid: PaymentNotRecordedChoice | null = !paymentMissing
    ? null
    : paymentChoice === 'payment_received' || prefill?.paymentStatedReceivedBy
      ? 'payment_received'
      : resolution === 'refund'
        ? 'amount_due_lowered'
        : null;
  const reducedLines = movesMoney
    ? (prefill?.items ?? []).filter(
        (it) =>
          it.allowedDeductionKinds !== undefined &&
          (approved[it.returnCaseItemId] ?? it.defaultRefundAmount) < it.defaultRefundAmount,
      )
    : [];
  const reducedIds = new Set(reducedLines.map((it) => it.returnCaseItemId));
  // What a line declares, with a refused parcel's one kind chosen already.
  const declaredOf = (it: (typeof reducedLines)[number]): DeclaredDeduction =>
    declaredWithOnlyKind(declared[it.returnCaseItemId] ?? {}, it.allowedDeductionKinds ?? []);
  // Issue #2754 — the settlement cannot opt this case out of its correction.
  const correctionRequired = prefill?.correctiveInvoiceRequired === true;
  // Back at a started settlement, nothing is settled anew before the operator says that the refund was not made.
  const settleClosed = settlingAnew && !refundNotMade && prefill?.decision?.lowersAmountDue !== true;
  // The operator's word on a refund that nothing confirms; one that is not complete yet is not sent.
  const statedMade = resolution === 'refund' && prefill?.refundUnconfirmed ? refundMade : null;
  const made = statedMade && completeRefundMade(statedMade);
  // Issue #3859 — what the form would settle: the sum on the page and the settlement come from the one request.
  const settlementBody: SettlementBody | null =
    !prefill || (prefill.decision && !settlingAnew) || rc?.offPlatform === true
      ? null
      : {
          resolutionType: resolution,
          lines: prefill.items.map((it) => {
            const said = reducedIds.has(it.returnCaseItemId) ? declaredOf(it) : undefined;
            return {
              returnCaseItemId: it.returnCaseItemId,
              approvedRefundAmount: approved[it.returnCaseItemId] ?? 0,
              ...(said?.kind ? { deductionKind: said.kind } : {}),
              ...(said?.reason?.trim() ? { deductionReason: said.reason.trim() } : {}),
            };
          }),
          ...(paymentSaid ? { paymentNotRecorded: paymentSaid } : {}),
          ...(resolution === 'refund' && paymentSaid !== 'amount_due_lowered' && paymentMethodId.trim()
            ? { refundPaymentMethodId: paymentMethodId.trim() }
            : {}),
          ...(approvedCharges.delivery !== undefined ? { deliveryRefundAmount: approvedCharges.delivery } : {}),
          ...(approvedCharges.surcharge !== undefined ? { surchargeRefundAmount: approvedCharges.surcharge } : {}),
          createCorrectiveInvoice: correctionRequired || createCorrectiveInvoice,
          ...(prefill.earlierAttemptUnknownTo && nothingDoneEarlier ? { nothingDoneEarlier: true as const } : {}),
          ...(prefill.refundUnconfirmed && refundNotMade ? { refundNotMade: true as const } : {}),
          ...(made ? { refundMade: made } : {}),
        };
  const preview = useSettlementPreview(id, movesMoney && !settleClosed ? settlementBody : null);
  // The order was paid, or another of its returns settled, since the form was opened: the choice it
  // offers is no longer the right one, and nothing can be settled until it is read again.
  const outdated = preview.error instanceof ApiError && OUTDATED_FORM.has(preview.error.envelope.error.code);
  useEffect(() => {
    if (!outdated) return undefined;
    let live = true;
    returnsClient.settlementPrefill(id).then(
      (fresh) => live && setPrefill(fresh),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [outdated, id]);
  // An order owed on a credit limit may leave nothing to pay out; that is known once the sum is.
  const nothingToPayOut =
    resolution === 'refund' &&
    (paymentSaid === 'amount_due_lowered' || (prefill?.creditDebt !== undefined && preview.lastRefund?.paidOut === 0));

  if (!rc) {
    return (
      <div className="space-y-4">
        <PageHeader title={t('returns.detail.title')} back={{ label: t('returns.title'), to: '/returns' }} />
        {(error || loadFailed) && (
          <Alert variant="destructive">
            <AlertDescription>{error ?? tr('detail.loadFailed')}</AlertDescription>
          </Alert>
        )}
      </div>
    );
  }

  // Issue #3338 — like *Move to …*, *Authorize* and *Reject* follow the configured graph.
  const mayMoveTo = (code: string): boolean => transitions.some((transition) => transition.toStatusCode === code);
  const canAuthorize = rc.statusCode === 'new' && mayMoveTo('authorized');
  const canReject = mayMoveTo('rejected');
  // A rejection is made with *Reject*, which asks for the reason, and a case the
  // settlement form is open for is resolved by settling it: a plain move to
  // `resolved` refunds nothing, tells the customer nothing and leaves no way back.
  const settledHere = isSettledHere(rc, statusIsTerminal);
  const plainMoves = transitions.filter(
    ({ toStatusCode }) => toStatusCode !== 'rejected' && !(toStatusCode === 'resolved' && settledHere),
  );
  const hasGuestActions =
    rc.guest && !rc.personalDataErasedAt && (canWrite || hasPermission('returns:erase_personal_data'));
  // Issue #1815 — the case's status in the admin's language; the read's `statusLabel`
  // is the default name, kept for a status the graph no longer holds.
  const currentStatus = statuses.find((s) => s.code === rc.statusCode);
  // Feature 155 (owner ruling R1) — complaint lines recorded not returnable at
  // purchase; they start with an approved refund of 0.
  const notReturnableItemIds = new Set(
    rc.items.filter((it) => it.returnableAtPurchase === false).map((it) => it.id),
  );
  // Issue #905 (design D1) — what a consumer withdrawal cannot settle as yet.
  const consentRequiredFor = new Set<string>(prefill?.consentRequiredFor ?? []);
  const orderMethodId = prefill?.defaultRefundPaymentMethodId ?? null;
  // Issue #905 — what is said of the method chosen for a consumer's refund, once one is chosen.
  const refundMethodNote = refundMethodNoteOf({
    consumerWithdrawal: rc.consumerWithdrawal === true,
    chosenId: paymentMethodId.trim(),
    orderMethodId,
    withoutConsent: prefill?.refundMethodsWithoutConsent,
    orderMethodKind: paymentMethods?.find((method) => method.id === orderMethodId)?.kind,
  });
  // The debit note cannot be issued now: said once damages are chosen.
  const debitNoteUnavailable =
    prefill?.debitNoteAvailable === false && reducedLines.some((it) => declaredOf(it).kind === 'damages');
  const declare = (itemId: string, next: DeclaredDeduction): void => {
    setDeclared((prev) => ({ ...prev, [itemId]: next }));
    if (deductionMissing?.itemId === itemId) setDeductionMissing(null);
  };
  // Issue #2787 (PR 3) — a debit note the settlement could not issue, issued from here.
  // Its outcome, and a refusal, are said in the card.
  const issueDebitNote = (): void => {
    if (debitNoteBusy) return;
    void (async () => {
      setDebitNoteBusy(true);
      debitNoteStatus.clear();
      try {
        const note = await returnsClient.issueDebitNote(id);
        await refresh();
        debitNoteStatus.show(tr('detail.debitNote.issuedInfo', { number: note.number ?? '' }));
      } catch (err) {
        debitNoteStatus.show(err instanceof ApiError ? err.envelope.error.message : t('returns.detail.actionFailed'), 'error');
      } finally {
        setDebitNoteBusy(false);
      }
    })();
  };
  const settlementRefusal = (err: unknown): string =>
    correctiveInvoiceRequiredRefusal(err, tr) ??
    withheldOnRefusedParcel(err, tr) ??
    deductionRefusal(err, tr) ??
    (err instanceof ApiError ? err.envelope.error.message : t('returns.detail.actionFailed'));
  // While the list loads the order's own method is offered unnamed; when it
  // cannot be read the field takes an id instead.
  const methodChoices =
    paymentMethods === null
      ? null
      : refundMethodChoices({
          methods: paymentMethods ?? [],
          orderMethodId,
          chosenId: paymentMethodId,
          language,
          orderMethodLabel: (name) => tr('settlement.orderMethod', { name }),
          orderMethodUnnamedLabel: tr('settlement.orderMethodUnnamed'),
          withoutOrderMethod: prefill?.creditDebt !== undefined,
          withoutCreditLimit:
            rc.consumerWithdrawal === true && paymentMethods?.find((method) => method.id === orderMethodId)?.kind !== 'credit_limit',
        });
  // Issue #2819 — why, or, when it may, where the correction is issued instead.
  const correctionBasis = prefill?.correctiveInvoiceBasis;
  // A refused parcel is required only after the platform's invoice (#2787).
  const correctionHint = correctionRequired
    ? rc.deliveryRefused === true
      ? tr('detail.settlement.correctiveInvoiceRequiredDeliveryRefused')
      : correctionBasis === 'platform_invoice'
        ? tr('detail.settlement.correctiveInvoiceRequiredIssued')
        : tr('detail.settlement.correctiveInvoiceRequired')
    : correctionBasis === 'issued_elsewhere'
      ? tr('detail.settlement.correctiveInvoiceIssuedElsewhere')
      : null;
  // A correction an operator may issue from here (issues #2754, #2787):
  // waiting for the order's first VAT invoice or failed after it, for a return
  // as for a complaint, or a complaint's left `not_due` by 0.115.0.
  const correctionOutcome = rc.correctiveInvoice?.outcome;
  const correctionIssuable =
    correctionOutcome === 'awaiting_invoice' ||
    correctionOutcome === 'failed' ||
    (rc.kind === 'complaint' && correctionOutcome === 'not_due');
  const replaceCorrectiveInvoice = async (document: CorrectionReplacement): Promise<void> => {
    await returnsClient.replaceCorrectiveInvoice(id, document);
    correctiveInvoiceStatus.clear();
    await refresh();
    correctiveInvoiceStatus.show(tr('detail.correctionReplacement.saved'));
  };
  const issueCorrectiveInvoice = (): void => {
    void (async () => {
      setError(null);
      correctiveInvoiceStatus.clear();
      try {
        const outcome = await returnsClient.issueCorrectiveInvoice(id);
        await refresh();
        correctiveInvoiceStatus.show(
          outcome.outcome === 'issued'
            ? tr('detail.correctiveInvoice.issuedInfo')
            : tr('detail.correctiveInvoice.stillAwaiting'),
        );
      } catch (err) {
        setError(err instanceof ApiError ? err.envelope.error.message : t('returns.detail.actionFailed'));
      }
    })();
  };
  // Issue #2787 — the mark takes effect at once; it can change whether the
  // settlement below may opt out of a correction, so that one fact is re-read
  // without resetting what the operator has typed into the form.
  const deliveryRefusedChanged = async (detail: ReturnCaseDetail): Promise<void> => {
    setRc(detail);
    await rereadCorrectionRule();
  };
  // Issues #2787, #2819 — whether the settlement may opt out of the correction,
  // and which deduction kinds each line allows (damages alone on a refused
  // parcel), re-read.
  const rereadCorrectionRule = async (): Promise<void> => {
    if (!prefill) return;
    const pf = await returnsClient.settlementPrefill(id).catch(() => null);
    if (!pf) return;
    const allowedById = new Map(pf.items.map((it) => [it.returnCaseItemId, it.allowedDeductionKinds]));
    setPrefill((current) =>
      current
        ? {
            ...current,
            correctiveInvoiceRequired: pf.correctiveInvoiceRequired,
            correctiveInvoiceBasis: pf.correctiveInvoiceBasis,
            items: current.items.map((it) => {
              if (!allowedById.has(it.returnCaseItemId)) return it;
              const { allowedDeductionKinds: _previous, ...rest } = it;
              const allowed = allowedById.get(it.returnCaseItemId);
              return allowed === undefined ? rest : { ...rest, allowedDeductionKinds: allowed };
            }),
          }
        : current,
    );
    if (pf.correctiveInvoiceRequired === true) setCreateCorrectiveInvoice(true);
  };
  const notReturnableBadge = (
    <Badge variant="warning" className="ml-2">
      {t('returns.detail.notReturnableAtPurchase')}
    </Badge>
  );

  return (
    <div className="space-y-4">
      <PageHeader
        back={{ label: t('returns.title'), to: '/returns' }}
        title={
          <span className="flex items-center gap-2">
            {/* 180 FR-A44 — the RMA number, else the derived reference. */}
            {rc.rmaNumber ?? rc.reference} <Badge variant="secondary">{currentStatus ? returnStatusName(currentStatus, language) : rc.statusLabel}</Badge>
            <Badge variant="outline">{t(`returns.kind.${rc.kind}`)}</Badge>
            {rc.consumerWithdrawal === true && <Badge variant="warning">{tr('consent.badge')}</Badge>}
            {rc.deliveryRefused === true && <Badge variant="warning">{tr('detail.deliveryRefused.badge')}</Badge>}
            {rc.guest && (
              // 181 FR-063 — filed by a guest without an account; text and an icon.
              <Badge variant="outline" className="gap-1">
                <UserRound className="size-3" aria-hidden="true" />
                {tr('list.guest')}
              </Badge>
            )}
          </span>
        }
        description={
          rc.offPlatform ? (
            <span className="flex items-center gap-2">
              <Badge variant="outline" className="gap-1">
                <Store className="size-3" aria-hidden="true" />
                {tr('list.offPlatform')}
              </Badge>
              {tr('detail.noOrder')}
            </span>
          ) : rc.orderId && canOpenOrder ? (
            <Link to={`/orders/${rc.orderId}`} className="underline underline-offset-2">
              {orderNumber ? tr('detail.order', { number: orderNumber }) : tr('detail.orderUnnamed')}
            </Link>
          ) : null
        }
      />

      {(error || loadFailed) && (
        <div ref={errorRef} tabIndex={-1} className="focus:outline-none">
          <Alert variant="destructive">
            <AlertDescription>{error ?? tr('detail.loadFailed')}</AlertDescription>
          </Alert>
        </div>
      )}
      <HeldByUnconfirmedRefunds caseIds={heldBy} />
      {rc.orderToCancel && <OrderToCancelNote orderHref={canOpenOrder && rc.orderId ? `/orders/${rc.orderId}` : null} />}
      {rc.reimbursement && (
        <ReimbursementCard
          caseId={id}
          submittedAt={rc.submittedAt}
          marked={rc.withdrawalMark !== undefined}
          reimbursement={rc.reimbursement}
          currency={rc.currency}
          timeZone={rc.timeZone}
          canWrite={canWrite}
          onChanged={refresh}
        />
      )}
      {/* Actions — none of them for an operator who may only read the case (#3338). */}
      {(canWrite || hasGuestActions) && (
      <Card data-actions-card="" ref={actionsCardRef} tabIndex={-1} className="focus:outline-none">
        <CardHeader>
          <CardTitle>{tr('detail.actions')}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center gap-2">
          {canWrite && canAuthorize && (
            <Button size="sm" onClick={() => void run(() => returnsClient.authorize(id), tr('detail.authorizedInfo'), actionsStatus)}>
              {tr('detail.authorize')}
            </Button>
          )}
          {canWrite && canReject && (
            <Button ref={rejectButtonRef} variant="destructive" size="sm" onClick={() => setRejecting(true)}>
              {tr('reject.action')}
            </Button>
          )}
          {canWrite && plainMoves.map((transition) => {
            const target = statuses.find((s) => s.code === transition.toStatusCode);
            const status = target ? returnStatusName(target, language) : transition.toStatusCode;
            return (
              <Button
                key={transition.toStatusCode}
                variant="outline"
                size="sm"
                onClick={() =>
                  void run(
                    () => returnsClient.transition(id, transition.toStatusCode),
                    tr('detail.movedTo', { status }),
                    actionsStatus,
                  )
                }
              >
                {tr('detail.moveTo', { status })}
              </Button>
            );
          })}
          {canWrite && transitions.length === 0 && !hasGuestActions && (
            <p className="text-sm text-muted-foreground">{tr('detail.noActions')}</p>
          )}
          {hasGuestActions && (
            <GuestCaseActions
              rc={rc}
              onDone={async (message) => {
                setError(null);
                await refresh();
                actionsStatus.show(message);
              }}
            />
          )}
          <InlineStatus {...actionsStatus.props} />
        </CardContent>
      </Card>
      )}

      {rejecting && (
        <RejectReturnDialog
          returnFocusRef={rejectButtonRef}
          onClose={() => setRejecting(false)}
          onReject={async (reason) => {
            await returnsClient.reject(id, reason);
            setRejecting(false);
            setError(null);
            focusCardOnceRejected.current = true;
            await refresh();
            actionsStatus.show(tr('reject.rejectedInfo'));
          }}
        />
      )}

      {rc.consumerWithdrawal === true && (
        <ConsumerWithdrawalPanel
          closed={statusIsTerminal}
          rc={rc}
          onChanged={refresh}
        />
      )}
      {rc.withdrawalStatement && <WithdrawalAcknowledgementCard caseId={id} statement={rc.withdrawalStatement} timeZone={rc.timeZone} onChanged={refresh} />}

      {/*
        The case (180 FR-A41, design review R-5.2): when it was filed and who
        authorized it, beside the time — "former administrator" for an id that no
        longer resolves (FR-A42), "unknown" when none was recorded (FR-A43).
      */}
      <Card>
        <CardHeader>
          <CardTitle>{tr('detail.caseCard')}</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[max-content_1fr] text-sm">
            {rc.customer && (
              <>
                <dt className="text-muted-foreground">{tr('detail.customer')}</dt>
                <dd className="min-w-0 [overflow-wrap:anywhere]">
                  <NameLink to={canOpenCustomer ? `/customers/${rc.customer.id}` : null}>{rc.customer.name}</NameLink>
                </dd>
              </>
            )}
            {rc.organization && (
              <>
                <dt className="text-muted-foreground">{tr('detail.organization')}</dt>
                <dd className="min-w-0 [overflow-wrap:anywhere]">
                  <NameLink to={canOpenOrganization && rc.organization.hasPage ? `/organizations/${rc.organization.id}` : null}>
                    {rc.organization.name}
                  </NameLink>
                </dd>
              </>
            )}
            <dt className="text-muted-foreground">{tr('detail.submitted')}</dt>
            <dd>{formatDateTime(rc.submittedAt, language, rc.timeZone)}</dd>
            <dt className="text-muted-foreground">{tr('detail.authorized')}</dt>
            <dd>{authorizedText(rc, tr, language)}</dd>
            {rc.creditDebt && (
              <>
                <dt className="text-muted-foreground">{tr('detail.creditDebt.label')}</dt>
                <dd>
                  {tr(`detail.creditDebt.done.${rc.creditDebt.restOutstanding ? (rc.creditDebt.lowered > 0 ? 'creditOutstanding' : 'creditWithoutLimit') : rc.resolutionType}`, {
                    lowered: formatMoney(rc.creditDebt.lowered, rc.currency, language),
                    rest: formatMoney(rc.creditDebt.rest, rc.currency, language),
                  })}
                </dd>
              </>
            )}
            {rc.amountDueLowered !== undefined && (
              <>
                <dt className="text-muted-foreground">{tr('detail.paymentMissing.label')}</dt>
                <dd>
                  <span className="tabular-nums">{formatMoney(rc.amountDueLowered, rc.currency, language)}</span>
                  <p className="text-xs text-muted-foreground">{tr('detail.paymentMissing.done')}</p>
                </dd>
              </>
            )}
            {rc.resolutionType === 'settled_outside' && (
              <>
                <dt className="text-muted-foreground">{tr('detail.settledOutsideNote')}</dt>
                <dd className="whitespace-pre-line">{rc.resolutionNote}</dd>
              </>
            )}
            {rc.kind === 'return' && rc.orderId && (
              <DeliveryRefusedField rc={rc} closed={statusIsTerminal} onChanged={deliveryRefusedChanged} onError={setError} />
            )}
            {rc.kind === 'return' && rc.orderId && (
              <ConsumerWithdrawalMark rc={rc} closed={statusIsTerminal} onChanged={refresh} />
            )}
          </dl>
        </CardContent>
      </Card>

      {rc.offPlatform && <PurchaseAndContact rc={rc} />}

      {/* Items */}
      <Card>
        <CardHeader>
          <CardTitle>{tr('detail.items')}</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('returns.detail.col.product')}</TableHead>
                <TableHead className="text-right">{tr('detail.col.qty')}</TableHead>
                <TableHead className="text-right">{tr('detail.col.defaultRefund')}</TableHead>
                <TableHead className="text-right">{t('returns.detail.col.approved')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rc.items.map((it) => (
                <TableRow key={it.id}>
                  <TableCell>
                    {it.productName}
                    {it.returnableAtPurchase === false ? notReturnableBadge : null}
                    <LineStatement item={it} reasons={reasons} />
                    {it.deduction && (
                      // Issue #2787 (PR 3) — what the settlement withheld on the line, and why.
                      <p className="text-xs text-muted-foreground">
                        {tr(`detail.deduction.${it.deduction.kind}`, {
                          amount: formatMoney(it.deduction.amount, rc.currency, language),
                          reason: it.deduction.reason ?? '—',
                        })}
                      </p>
                    )}
                    <LineAttachments rc={rc} itemId={it.id} productName={it.productName} />
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{it.quantity}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatMoney(it.defaultRefundAmount, rc.currency, language)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatMoney(it.approvedRefundAmount, rc.currency, language)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <AttachmentsCard rc={rc} />
      {(rc.acceptedClauses ?? []).length > 0 && <AcceptedClausesCard rc={rc} />}

      {rc.orderId && (
        <ClosedCaseRefundCard
          caseId={id}
          revision={rc}
          orderId={rc.orderId}
          canWrite={canWrite}
          settledAs={
            rc.resolutionType === 'settled_outside'
              ? tr('settlement.settledOutside')
              : rc.resolutionType
                ? t(`returns.detail.resolution.${rc.resolutionType}`)
                : returnStatusName(statuses.find((s) => s.code === rc.statusCode) ?? { code: rc.statusCode, name: {} }, language)
          }
        />
      )}

      {/* Settlement (when received); one that was started is only finished (issue #2903). */}
      {prefill?.decision && !settlingAnew && (
        <UnfinishedSettlementCard
          caseId={id}
          prefill={prefill}
          decision={prefill.decision}
          methodLabel={(methodId) =>
            refundMethodChoices({
              methods: paymentMethods ?? [],
              orderMethodId: null,
              chosenId: methodId,
              language,
              orderMethodLabel: (name) => name,
              orderMethodUnnamedLabel: '',
            }).find((choice) => choice.id === methodId)!.label
          }
          onFinished={async (settled) => {
            setError(null);
            setSettlement(settled);
            await refresh();
            actionsStatus.show(t('returns.detail.settlement.done'));
          }}
          onRefundNotMade={settleAnew}
          onSettleAnew={() => {
            // From the decided amounts: a corrective invoice may have been issued at them.
            const { items, deliveryRefundAmount, surchargeRefundAmount } = prefill.decision!;
            setApproved(Object.fromEntries(items.map((it) => [it.returnCaseItemId, it.approvedRefundAmount])));
            setApprovedCharges({
              ...(prefill.charges?.delivery ? { delivery: deliveryRefundAmount } : {}),
              ...(prefill.charges?.surcharge ? { surcharge: surchargeRefundAmount } : {}),
            });
            settleAnew();
          }}
          onTakenBack={async () => {
            setError(null);
            await refresh();
            actionsStatus.show(tr('detail.takeBack.done'));
            // The form that was sent is gone, so focus goes to what can be done now.
            requestAnimationFrame(() => actionsCardRef.current?.focus());
          }}
          onReread={async (message) => {
            const reread = await returnsClient.settlementPrefill(id).catch(() => null);
            // The form stays, and says why it was refused.
            if (!reread || (reread.decision && reread.refundUnconfirmed?.notMade === 'allowed')) {
              if (reread) setPrefill(reread);
              return;
            }
            // Finished or reported meanwhile: the form goes, so the page says why.
            await refresh();
            focusOnceRendered(() => errorRef.current);
            setError(message);
          }}
          onFailed={async (message, err) => {
            // Taken back: the case is settled anew, and the refusal says why.
            const reread = await returnsClient.settlementPrefill(id).catch(() => null);
            if (reread?.decision) setPrefill(reread);
            if (!reread || reread.decision) return;
            await refresh();
            setError(message);
            setHeldBy(heldByReturns(err));
          }}
        />
      )}
      {prefill && (!prefill.decision || settlingAnew) && (
        <Card>
          <CardHeader>
            <CardTitle>{t('returns.detail.settlement.title')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {rc.offPlatform && (
              // 180 FR-B33 — say why refunds are absent rather than hiding them silently.
              <p className="text-sm text-muted-foreground">{tr('settlement.offPlatformExplanation')}</p>
            )}
            <ResolutionRadioGroup
              name="resolution"
              legend={t('returns.detail.settlement.resolution')}
              options={rc.offPlatform ? prefill.resolutionOptions : RESOLUTIONS}
              value={resolution}
              onChange={(next) => {
                setResolution(next);
                setNoteError(false);
              }}
              label={(option) =>
                option === 'settled_outside' ? tr('settlement.settledOutside') : t(`returns.detail.resolution.${option}`)
              }
              closed={consentRequiredFor}
              closedReason={tr('consent.needsConsent')}
              {...(consentRequiredFor.size > 0 ? { describedBy: consentHintId } : {})}
            />
            {consentRequiredFor.size > 0 && (
              <p className="text-sm text-muted-foreground">
                <span id={consentHintId}>{tr('consent.requiredHint')}</span>{' '}
                <Button
                  type="button"
                  variant="link"
                  className="h-auto p-0 align-baseline"
                  onClick={() => document.getElementById(CONSUMER_WITHDRAWAL_PANEL_ID)?.focus()}
                >
                  {tr('consent.goToPanel')}
                </Button>
              </p>
            )}
            {rc.offPlatform && resolution === 'settled_outside' && (
              <div className="space-y-1">
                <Label htmlFor={noteId}>{tr('settlement.note')}</Label>
                <Textarea
                  id={noteId}
                  ref={noteRef}
                  required
                  maxLength={2000}
                  value={resolutionNote}
                  onChange={(e) => {
                    setResolutionNote(e.target.value);
                    if (e.target.value.trim()) setNoteError(false);
                  }}
                  aria-invalid={noteError}
                  aria-describedby={[noteHintId, noteError ? noteErrorId : ''].filter(Boolean).join(' ')}
                />
                <p id={noteHintId} className="text-xs text-muted-foreground">
                  {tr('settlement.noteHint')} {resolutionNote.length} / 2000
                </p>
                {noteError && (
                  <p id={noteErrorId} className="text-sm text-destructive">
                    {tr('settlement.noteRequired')}
                  </p>
                )}
              </div>
            )}
            {movesMoney && prefill.creditDebt && prefill.creditDebt.owed === null && (
              <Alert variant="warning">
                <AlertDescription>{tr('detail.creditDebt.unknown')}</AlertDescription>
              </Alert>
            )}
            {prefill.creditDebt && paymentSaid === null && nothingToPayOut && (
              <p className="text-sm">{tr('detail.creditDebt.nothingToPayOut')}</p>
            )}
            {paymentMissing && (
              <PaymentNotRecorded
                resolution={resolution as 'refund' | 'credit'}
                value={paymentSaid}
                onChange={(choice) => {
                  setPaymentChoice(choice);
                  setPaymentChoiceMissing(false);
                }}
                lowered={preview.figures ? formatMoney(preview.figures.amountDueLowered, rc.currency, language) : null}
                orderHref={orderId ? `/orders/${orderId}` : null}
                missing={paymentChoiceMissing}
                statedReceivedBy={prefill.paymentStatedReceivedBy ?? null}
                unmatched={prefill.unmatchedPayments ?? []}
                focusRef={paymentChoiceRef}
              />
            )}
            {!rc.offPlatform && resolution === 'refund' && !nothingToPayOut && (
              <div className="space-y-1">
                <Label htmlFor="pm">{t('returns.detail.settlement.paymentMethodId')}</Label>
                {methodChoices ? (
                  <Select
                    id="pm"
                    className="w-auto min-w-64"
                    value={paymentMethodId}
                    onChange={(e) => setPaymentMethodId(e.target.value)}
                    {...(refundMethodNote ? { 'aria-describedby': refundWarningId } : {})}
                  >
                    {paymentMethodId === '' && <option value="">{tr('settlement.chooseMethod')}</option>}
                    {methodChoices.map((choice) => (
                      <option key={choice.id} value={choice.id}>
                        {choice.label}
                      </option>
                    ))}
                  </Select>
                ) : (
                  <>
                    <Input
                      id="pm"
                      className="w-96 max-w-full font-mono"
                      spellCheck={false}
                      autoComplete="off"
                      value={paymentMethodId}
                      onChange={(e) => setPaymentMethodId(e.target.value)}
                      aria-describedby={[paymentMethodHintId, refundMethodNote ? refundWarningId : '']
                        .filter(Boolean)
                        .join(' ')}
                    />
                    <p id={paymentMethodHintId} className="text-xs text-muted-foreground">
                      {tr('settlement.paymentMethodIdHint')}
                    </p>
                  </>
                )}
              </div>
            )}
            {movesMoney && prefill.chargesNotReturned && (
              <Alert variant="warning">
                <AlertDescription>
                  {tr('detail.settlement.chargesNotReturned', {
                    amount: formatMoney(prefill.chargesNotReturned.delivery + prefill.chargesNotReturned.surcharge, rc.currency, language),
                  })}
                </AlertDescription>
              </Alert>
            )}
            {resolution === 'refund' && !nothingToPayOut && refundMethodNote && (
              <>
                <Alert variant="warning" live="polite" id={refundWarningId}>
                  <AlertDescription>{tr(`settlement.${refundMethodNote}`)}</AlertDescription>
                </Alert>
                {refundMethodNote !== 'refundInCash' && (
                  <RefundAccountField rc={rc} closed={false} onChanged={rereadRefundConsent} />
                )}
              </>
            )}
            {debitNoteUnavailable && (
              <Alert variant="warning" live="polite" id={debitNoteWarningId}>
                <AlertDescription>{tr('detail.settlement.debitNoteUnavailable')}</AlertDescription>
              </Alert>
            )}
            {!rc.offPlatform && (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('returns.detail.col.product')}</TableHead>
                  <TableHead>{prefill.paymentNotRecorded ? tr('detail.paymentMissing.max') : t('returns.detail.settlement.maxPaid')}</TableHead>
                  <TableHead>{t('returns.detail.col.approved')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {prefill.items.map((it) => (
                  <Fragment key={it.returnCaseItemId}>
                  <TableRow>
                    <TableCell>
                      {it.productName}
                      {notReturnableItemIds.has(it.returnCaseItemId) ? notReturnableBadge : null}
                      {it.earlierComplaints && (
                        <div
                          id={`earlier-complaints-${it.returnCaseItemId}`}
                          className="mt-1 flex gap-1.5 text-xs text-[var(--warn-soft-fg)]"
                        >
                          <AlertTriangle aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
                          <div className="space-y-1">
                            {it.earlierComplaints.map((c) => (
                              <p key={c.returnCaseId} className="font-medium">
                                {/* A new tab: this form keeps what was typed into it. */}
                                <Link to={`/returns/${c.returnCaseId}`} target="_blank" rel="noopener" className="underline underline-offset-2">
                                  {tr('detail.settlement.earlierComplaint', {
                                    reference: c.reference,
                                    amount: formatMoney(c.amount, rc.currency, language),
                                  })}
                                  <ExternalLink aria-hidden="true" className="ml-1 inline size-3 align-[-1px]" />
                                  <span className="sr-only"> {tr('detail.settlement.opensInNewTab')}</span>
                                </Link>
                              </p>
                            ))}
                            <p>
                              {rc.consumerWithdrawal === true
                                ? tr('detail.settlement.earlierComplaintTaken')
                                : tr('detail.settlement.earlierComplaintLower')}
                              {it.maxRefundAmount !== undefined &&
                                ` ${tr('detail.settlement.maxRefund', { amount: formatMoney(it.maxRefundAmount, rc.currency, language) })}`}
                            </p>
                          </div>
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="tabular-nums">{formatMoney(it.defaultRefundAmount, rc.currency, language)}</TableCell>
                    <TableCell>
                      <DecimalInput
                        places={2}
                        min={0}
                        aria-label={tr('settlement.approvedFor', { product: it.productName })}
                        aria-describedby={it.earlierComplaints ? `earlier-complaints-${it.returnCaseItemId}` : undefined}
                        className="h-8 w-28 px-2"
                        value={approved[it.returnCaseItemId] ?? 0}
                        onValueChange={(text, readable) =>
                          setApproved((prev) => ({ ...prev, [it.returnCaseItemId]: readable ? Number(text) : Number.NaN }))
                        }
                      />
                    </TableCell>
                  </TableRow>
                  {reducedIds.has(it.returnCaseItemId) && (
                    <TableRow>
                      <TableCell colSpan={3}>
                        <DeductionKindField
                          itemId={it.returnCaseItemId}
                          productName={it.productName}
                          withheldAmount={formatMoney(
                            Math.max(0, it.defaultRefundAmount - (approved[it.returnCaseItemId] ?? it.defaultRefundAmount)),
                            prefill.currency, language,
                          )}
                          allowed={it.allowedDeductionKinds ?? []}
                          value={declaredOf(it)}
                          onChange={(next) => declare(it.returnCaseItemId, next)}
                          missing={deductionMissing?.itemId === it.returnCaseItemId ? deductionMissing.part : null}
                          {...(deductionMissing?.itemId === it.returnCaseItemId
                            ? { kindRef: deductionKindRef, reasonRef: deductionReasonRef }
                            : {})}
                        />
                      </TableCell>
                    </TableRow>
                  )}
                  </Fragment>
                ))}
                {/*
                  Issue #876 — a consumer's withdrawal that completes the order
                  refunds the delivery and the payment surcharge (Directive
                  2011/83 art. 13(1)). Shown only when there is something to
                  refund; lower it for a premium delivery (art. 13(2)).
                */}
                {(['delivery', 'surcharge'] as const).map((key) => {
                  const charge = prefill.charges?.[key];
                  if (!charge || charge.cap <= 0) return null;
                  const label =
                    key === 'delivery'
                      ? t('returns.detail.settlement.charge.delivery')
                      : t('returns.detail.settlement.charge.surcharge');
                  return (
                    <TableRow key={key}>
                      <TableCell>{label}</TableCell>
                      <TableCell className="tabular-nums">{formatMoney(charge.cap, rc.currency, language)}</TableCell>
                      <TableCell>
                        <DecimalInput
                          places={2}
                          min={0}
                          max={charge.cap}
                          aria-label={label}
                          className="h-8 w-28 px-2"
                          value={approvedCharges[key] ?? charge.approved}
                          onValueChange={(text, readable) => setApprovedCharges((prev) => ({ ...prev, [key]: readable ? Number(text) : Number.NaN }))}
                        />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            )}
            {!rc.offPlatform && prefill.charges ? (
              <p className="text-xs text-muted-foreground">{t('returns.detail.settlement.charge.hint')}</p>
            ) : null}
            {!rc.offPlatform && (
              <div className="space-y-1">
                <label className="flex items-center gap-2 text-sm" htmlFor="createCorrectiveInvoice">
                  {/*
                    Issue #2754 — a complaint settled before the order's first VAT
                    invoice is a price reduction the correction after that invoice
                    documents: the option is fixed on, and the hint says why.
                    Issue #2819 — so is every settlement's after a VAT invoice the
                    platform issued, whose value it lowers; a refused parcel's
                    hint says it covers goods never delivered (#2787). After a
                    VAT invoice issued elsewhere the option stays, and the hint
                    says where the correction is issued.
                  */}
                  <Checkbox
                    id="createCorrectiveInvoice"
                    checked={correctionRequired || createCorrectiveInvoice}
                    disabled={correctionRequired}
                    aria-describedby={correctionHint ? correctionRequiredHintId : undefined}
                    onChange={(e) => setCreateCorrectiveInvoice(e.target.checked)}
                  />
                  {t('returns.detail.settlement.createCorrectiveInvoice')}
                </label>
                {correctionHint && (
                  <p id={correctionRequiredHintId} className="text-xs text-muted-foreground">
                    {correctionHint}
                  </p>
                )}
              </div>
            )}
            {prefill.earlierAttemptUnknownTo && (
              // Issue #2903 — nobody can say whether an earlier attempt paid; the operator does.
              <div className="space-y-2">
                <Alert variant="warning">
                  <AlertDescription>
                    {tr('detail.earlierAttempt.unknown', {
                      modules: prefill.earlierAttemptUnknownTo.map((m) => tr(`detail.earlierAttempt.module.${m}`)).join(', '),
                    })}
                  </AlertDescription>
                </Alert>
                {prefill.earlierCorrectionIssued ? (
                  <p className="text-sm">{tr('detail.earlierAttempt.correctionIssued')}</p>
                ) : (
                  <label className="flex items-center gap-2 text-sm" htmlFor="nothingDoneEarlier">
                    <Checkbox
                      id="nothingDoneEarlier"
                      checked={nothingDoneEarlier}
                      onChange={(e) => setNothingDoneEarlier(e.target.checked)}
                    />
                    {tr('detail.earlierAttempt.confirm')}
                  </label>
                )}
              </div>
            )}
            {prefill.refundUnconfirmed && (
              // Issue #2903 — only the provider knows whether the refund went out; the operator asks them.
              <div className="space-y-2">
                <Alert variant="warning">
                  <AlertDescription>{tr('detail.refundUnconfirmed.warning')}</AlertDescription>
                </Alert>
                <OtherPaymentsReported payments={prefill.refundUnconfirmed.reportedOnOtherPayments} />
                {!settlingAnew && resolution === 'refund' && (
                  <>
                    <label className="flex items-center gap-2 text-sm" htmlFor="refundMade">
                      <Checkbox
                        id="refundMade"
                        checked={refundMade !== null}
                        onChange={(e) => {
                          setRefundMade(e.target.checked ? NO_REFUND_MADE : null);
                          setRefundNotMade(false);
                        }}
                      />
                      {tr('detail.refundMade.checkbox')}
                    </label>
                    {refundMade && <RefundMadeFields value={refundMade} onChange={setRefundMade} />}
                  </>
                )}
                {prefill.refundUnconfirmed.notMade === 'allowed' && <OtherStatedMadeWarning prefill={prefill} />}
                {prefill.refundUnconfirmed.notMade === 'allowed' ? (
                  <label className="flex items-center gap-2 text-sm" htmlFor="refundNotMade">
                    <Checkbox
                      id="refundNotMade"
                      checked={refundNotMade}
                      onChange={(e) => {
                        setRefundNotMade(e.target.checked);
                        setRefundMade(null);
                      }}
                    />
                    {tr('detail.refundUnconfirmed.confirm')}
                  </label>
                ) : (
                  <NotMadeRefused prefill={prefill} />
                )}
              </div>
            )}
            <SettlementSum preview={preview} refusal={settlementRefusal} focusRef={sumRef} />
            {settlingAnew && (
              <Button size="sm" variant="outline" className="mr-2" onClick={backToStarted}>
                {tr('detail.refundUnconfirmed.back')}
              </Button>
            )}
            <Button
              size="sm"
              disabled={settleClosed}
              onClick={() =>
                void (async () => {
                  setError(null);
                  actionsStatus.clear();
                  if (rc.offPlatform) {
                    // 180 FR-B33a — the button stays enabled and says why on click.
                    if (resolution === 'settled_outside' && !resolutionNote.trim()) {
                      setNoteError(true);
                      noteRef.current?.focus();
                      return;
                    }
                    try {
                      await returnsClient.settle(id, {
                        resolutionType: resolution,
                        lines: [],
                        ...(resolution === 'settled_outside' ? { resolutionNote: resolutionNote.trim() } : {}),
                      });
                      setResolutionNote('');
                      await refresh();
                      actionsStatus.show(t('returns.detail.settlement.done'));
                    } catch (err) {
                      setError(err instanceof ApiError ? err.envelope.error.message : t('returns.detail.actionFailed'));
                    }
                    return;
                  }
                  if (focusInvalidDecimal(document)) return;
                  // Issue #2787 (PR 3) — every reduced line says what it withheld
                  // and why before anything is sent; the first that does not is
                  // pointed out, and focus goes to what it lacks.
                  for (const it of reducedLines) {
                    const said = declaredOf(it);
                    const part = !said.kind ? 'kind' : !said.reason?.trim() ? 'reason' : null;
                    if (part) {
                      focusOnceRendered(() => (part === 'kind' ? deductionKindRef : deductionReasonRef).current);
                      setDeductionMissing({ itemId: it.returnCaseItemId, part });
                      return;
                    }
                  }
                  setDeductionMissing(null);
                  // Issue #3859 — no money is settled without its sum on the page.
                  const { figures } = preview;
                  if (movesMoney && !figures) {
                    sumRef.current?.focus();
                    return;
                  }
                  const missing = new Set(figures?.missing.map(({ code }) => code));
                  if (missing.has('payment_not_recorded')) {
                    setPaymentChoiceMissing(true);
                    paymentChoiceRef.current?.focus();
                    return;
                  }
                  if (missing.has('payment_method')) {
                    setError(tr('detail.creditDebt.chooseMethod'));
                    document.getElementById('pm')?.focus();
                    return;
                  }
                  if (resolution === 'refund' && !nothingToPayOut && refundMethodNote === 'refundMethodNeedsConsent') {
                    setError(tr('errors.RETURN_REFUND_METHOD_CONSENT_REQUIRED'));
                    document.getElementById('pm')?.focus();
                    return;
                  }
                  if (statedMade && !made) {
                    setError(tr('detail.refundMade.missing'));
                    return;
                  }
                  try {
                    const { refundPaymentMethodId, ...rest } = settlementBody!;
                    const settled = await returnsClient.settle(id, {
                      ...rest,
                      ...(refundPaymentMethodId && !nothingToPayOut ? { refundPaymentMethodId } : {}),
                      // The settlement refuses the figure when it has changed since it was shown.
                      ...(figures && resolution === 'refund' && paymentSaid !== 'amount_due_lowered' ? { payoutAmount: figures.paidOut } : {}),
                    });
                    // Issue #150 — kept whatever the gateway said, because the
                    // corrective invoice is a separate answer: a settlement can
                    // succeed and still, correctly, produce no document.
                    setSettlement(settled);
                    if (settled.refund?.settlementState === 'failed') {
                      setError(
                        settled.refund.failureReason ?? t('returns.detail.settlement.gatewayRejected'),
                      );
                    } else {
                    }
                    await refresh();
                    if (settled.refund?.settlementState !== 'failed') actionsStatus.show(t('returns.detail.settlement.done'));
                  } catch (err) {
                    // Issue #2819 — the platform issued the order's VAT invoice
                    // after the form was opened: the option is re-read, and fixed on.
                    if (correctiveInvoiceRequiredRefusal(err, tr)) void rereadCorrectionRule();
                    setHeldBy(heldByReturns(err));
                    setError(settlementRefusal(err));
                    preview.ask();
                    // Issue #2903 — an attempt that got as far as the money is
                    // finished as it was decided, not settled anew.
                    const reread = await returnsClient.settlementPrefill(id).catch(() => null);
                    if (
                      reread?.decision ||
                      reread?.earlierAttemptUnknownTo ||
                      reread?.refundUnconfirmed ||
                      prefill.refundUnconfirmed ||
                      // The order was paid, or stopped being, since the form was opened (issue #3757).
                      reread?.paymentNotRecorded !== prefill.paymentNotRecorded ||
                      reread?.paymentStatedReceivedBy !== prefill.paymentStatedReceivedBy ||
                      // What is owed moved since the form was opened (issue #3395).
                      reread?.creditDebt?.owed !== prefill.creditDebt?.owed
                    ) {
                      if (reread) setPrefill(reread);
                      setSettlingAnew(false);
                      setRefundNotMade(false);
                      setRefundMade(null);
                    }
                    // A refusal that names a line marks that line's field.
                    const target = deductionRefusalTarget(err);
                    if (target && reducedIds.has(target.itemId)) setDeductionMissing(target);
                  }
                })()
              }
            >
              {t('returns.detail.settlement.settle')}
            </Button>
          </CardContent>
        </Card>
      )}

      {rc.owedAfterPayment && (
        <Alert variant="warning">
          <AlertDescription>
            {tr('detail.paymentMissing.owed')}{' '}
            <Link to={`/orders/${rc.orderId}`} className="font-medium underline underline-offset-2">
              {tr('detail.paymentMissing.owedLink')}
            </Link>
          </AlertDescription>
        </Alert>
      )}

      {rc.refundPayout && (
        <RefundPayoutCard
          caseId={id}
          payout={rc.refundPayout}
          currency={rc.currency}
          timeZone={rc.timeZone}
          canWrite={canWrite}
          accountGone={Boolean(rc.personalDataErasedAt) && !rc.refundAccount?.accountNumberMasked}
          onChanged={refresh}
        />
      )}

      {/*
        What became of the corrective invoice (issue #150, then #156 / D-92).

        Three outcomes, all three legible. "Not due" is the one the product
        owner ruled on: a settled return on an order that was never invoiced
        deliberately produces no document, and a screen that says nothing makes
        that indistinguishable from a document that failed to appear.

        Two sources, in this order. The settlement just performed is the richer
        one — it carries the document's number — and it is the moment the
        operator can act on the answer. After a reload there is no settlement in
        this session, and the case detail carries the persisted three-way
        outcome (D-92): the `Refund` row used to hold the invoice id alone, so
        `null` meant "not due", "not requested" and "asked for, and we do not
        know" at once. The number is deliberately not read back — resolving it
        would mean reading `invoices` from this screen's endpoint, which must
        keep answering while that module is off — so the persisted `issued` case
        links by id.
      */}
      {(settlement || rc.correctiveInvoice) && (
        <Card>
          <CardHeader>
            <CardTitle>{t('returns.detail.correctiveInvoice.title')}</CardTitle>
          </CardHeader>
          <CardContent className="text-sm">
            {settlement && settlement.correctiveInvoice === undefined ? (
              <p className="text-muted-foreground">
                {t('returns.detail.correctiveInvoice.notRequested')}
              </p>
            ) : settlement?.correctiveInvoice?.issued ? (
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="secondary">{t('returns.detail.correctiveInvoice.issued')}</Badge>
                {canOpenInvoice ? (
                  <Button asChild variant="outline" size="sm">
                    <Link to={`/invoices/${settlement.correctiveInvoice.invoiceId}`}>
                      {settlement.correctiveInvoice.number}
                    </Link>
                  </Button>
                ) : (
                  <span>{settlement.correctiveInvoice.number}</span>
                )}
              </div>
            ) : rc.correctiveInvoice?.outcome === 'issued' ? (
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="secondary">{t('returns.detail.correctiveInvoice.issued')}</Badge>
                {rc.correctiveInvoice.invoiceId && canOpenInvoice && (
                  <Button asChild variant="outline" size="sm">
                    <Link to={`/invoices/${rc.correctiveInvoice.invoiceId}`}>
                      {t('returns.detail.correctiveInvoice.open')}
                    </Link>
                  </Button>
                )}
              </div>
            ) : rc.correctiveInvoice?.outcome === 'replaced' && rc.correctiveInvoice.replacedBy ? (
              // Issue #3412 — another document stands in for it, on the operator's word.
              <div className="space-y-2">
                <p>
                  {tr('detail.correctionReplacement.replacedBy', {
                    number: rc.correctiveInvoice.replacedBy.number,
                    date: formatDate(rc.correctiveInvoice.replacedBy.date, language),
                  })}
                </p>
                {canWrite && (
                  <ReplaceCorrectionForm current={rc.correctiveInvoice.replacedBy} onSave={replaceCorrectiveInvoice} />
                )}
              </div>
            ) : correctionIssuable ? (
              // Issue #2754 — a complaint settled before the order's first VAT
              // invoice: its correction is issued straight after that invoice, or
              // here; one that failed after it is issued here again.
              <div className="space-y-2">
                <p className={correctionOutcome === 'failed' ? undefined : 'text-muted-foreground'}>
                  {correctionOutcome === 'failed'
                    ? tr('detail.correctiveInvoice.failed')
                    : correctionOutcome === 'not_due'
                      ? tr('detail.correctiveInvoice.legacyNotDue')
                      : tr('detail.correctiveInvoice.awaitingInvoice')}
                </p>
                <IssueCorrectiveInvoiceAction label={tr('detail.correctiveInvoice.issueAction')} onIssue={issueCorrectiveInvoice} />
                {correctionOutcome === 'failed' && canWrite && (
                  <>
                    <p>{tr('detail.correctionReplacement.hint')}</p>
                    <ReplaceCorrectionForm current={null} onSave={replaceCorrectiveInvoice} />
                  </>
                )}
              </div>
            ) : rc.deliveryRefused === true &&
              (correctionOutcome === 'not_due' || (settlement?.correctiveInvoice && !settlement.correctiveInvoice.issued)) ? (
              // Issue #2787 — refused goods were never delivered: no VAT invoice
              // carries them, so there is nothing to correct.
              <p className="text-muted-foreground">{tr('detail.correctiveInvoice.deliveryRefusedNotDue')}</p>
            ) : settlement?.correctiveInvoice && !settlement.correctiveInvoice.issued ? (
              <p className="text-muted-foreground">
                {t(`returns.detail.correctiveInvoice.notDue.${settlement.correctiveInvoice.reason}`)}
              </p>
            ) : rc.correctiveInvoice?.outcome === 'not_due' ? (
              <p className="text-muted-foreground">
                {t('returns.detail.correctiveInvoice.notDue.order_not_invoiced')}
              </p>
            ) : (
              <p className="text-muted-foreground">
                {t('returns.detail.correctiveInvoice.notRequested')}
              </p>
            )}
            <InlineStatus {...correctiveInvoiceStatus.props} />
          </CardContent>
        </Card>
      )}

      {rc.debitNote && (
        <DebitNoteCard note={rc.debitNote} onIssue={issueDebitNote} busy={debitNoteBusy} status={debitNoteStatus.props} />
      )}

      {/* Shipments */}
      <Card data-shipments-card="">
        <CardHeader>
          <CardTitle>{tr('shipments.title')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {shipments.length === 0 ? (
            <p className="text-sm text-muted-foreground">{tr('shipments.none')}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{tr('shipments.col.direction')}</TableHead>
                  <TableHead>{tr('shipments.col.status')}</TableHead>
                  <TableHead>{tr('shipments.col.tracking')}</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {shipments.map((s) => (
                  <TableRow key={s.id}>
                    <TableCell>{tr(`shipments.direction.${s.direction}`)}</TableCell>
                    <TableCell>{tr(`shipments.status.${s.status}`)}</TableCell>
                    <TableCell>{s.externalReference ?? '—'}</TableCell>
                    <TableCell className="text-right">
                      {canWrite && s.status === 'pending' && s.direction === 'inbound' && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => void run(() => returnsClient.receiveShipment(id, s.id), tr('shipments.received'), shipmentsStatus)}
                        >
                          {tr('shipments.markReceived')}
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {canWrite && (
          <div className="flex flex-wrap items-center gap-3">
            <Button ref={recordShipmentRef} variant="outline" size="sm" onClick={() => setRecordingShipment(true)}>
              {tr('shipments.recordInbound')}
            </Button>
            <InlineStatus {...shipmentsStatus.props} />
          </div>
          )}
          {recordingShipment && (
            <RecordInboundShipmentDialog
              returnFocusRef={recordShipmentRef}
              deadlineWaitsForGoods={rc.reimbursement?.state === 'awaiting_goods'}
              onClose={() => setRecordingShipment(false)}
              onRecord={async (externalReference) => {
                await returnsClient.createShipment(id, 'inbound', externalReference);
                setRecordingShipment(false);
                setError(null);
                shipmentsStatus.clear();
                await refresh();
                shipmentsStatus.show(tr('shipments.recorded'));
              }}
            />
          )}
        </CardContent>
      </Card>

      {/* Comments (180 FR-A20, FR-A21; D-16, D-17; design review R-5.8) */}
      <Card>
        <CardHeader>
          <CardTitle>{tr('comments.title')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {/* Issue #1437 (DS-03): rows divided by a rule, not a bordered box per comment. */}
          {rc.comments.length > 0 && (
            <ul className="divide-y">
              {rc.comments.map((c) => (
                <li key={c.id} className="space-y-1 py-2 text-sm first:pt-0">
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span>{tr(`comments.author.${c.authorKind}`)}</span>
                    <span>{formatDateTime(c.createdAt, language)}</span>
                    {!c.isCustomerVisible && <Badge variant="outline">{tr('comments.internalBadge')}</Badge>}
                    {/* "requested", not "sent": delivery is asynchronous and may fail (FR-A50). */}
                    {c.notifyCustomer === true && (
                      <span className="inline-flex items-center gap-1">
                        <Mail className="size-3" aria-hidden="true" />
                        {tr('comments.emailRequested')}
                      </span>
                    )}
                  </div>
                  <div className="whitespace-pre-line">{c.body}</div>
                </li>
              ))}
            </ul>
          )}
          {rc.comments.length === 0 && <p className="text-sm text-muted-foreground">{tr('comments.none')}</p>}
          {canWrite && (
          <>
          <div className="space-y-1">
            <Label htmlFor={commentBoxId}>{tr('comments.newComment')}</Label>
            <Textarea
              id={commentBoxId}
              className="min-h-[60px]"
              value={commentBody}
              onChange={(e) => setCommentBody(e.target.value)}
            />
          </div>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <label className="flex items-center gap-2" htmlFor={commentVisibleId}>
              <Checkbox
                id={commentVisibleId}
                checked={commentVisible}
                onChange={(e) => {
                  setCommentVisible(e.target.checked);
                  // An internal comment cannot be e-mailed (FR-A21); making it
                  // visible again does not ask for the e-mail again.
                  if (!e.target.checked) setCommentNotify(false);
                }}
              />
              {tr('comments.customerVisible')}
            </label>
            <label className="flex items-center gap-2" htmlFor={commentNotifyId}>
              <Checkbox
                id={commentNotifyId}
                checked={commentVisible && commentNotify}
                disabled={!commentVisible}
                onChange={(e) => setCommentNotify(e.target.checked)}
                {...(!commentVisible ? { 'aria-describedby': commentNotifyHintId } : {})}
              />
              {tr('comments.notifyCustomer')}
            </label>
            {!commentVisible && (
              <span id={commentNotifyHintId} className="text-xs text-muted-foreground">
                {tr('comments.notifyRequiresVisible')}
              </span>
            )}
            <Button
              size="sm"
              disabled={!commentBody.trim()}
              onClick={() => {
                const notify = commentVisible && commentNotify;
                void run(
                  async () => {
                    await returnsClient.addComment(id, commentBody.trim(), commentVisible, notify);
                    setCommentBody('');
                    setCommentNotify(false);
                  },
                  notify ? tr('comments.addedNotify') : tr('comments.added'),
                  commentsStatus,
                );
              }}
            >
              {tr('comments.add')}
            </Button>
            <InlineStatus {...commentsStatus.props} />
          </div>
          </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
/**
 * 180 FR-B16, FR-B17, D-8 (design review R-5.3) — what the customer stated about a
 * purchase made elsewhere, how to reach them and where the goods go back. After erasure
 * the personal part says when it was erased, so an empty card is not mistaken for none.
 */
function PurchaseAndContact({ rc }: { rc: ReturnCaseDetail }): ReactNode {
  const { language } = useTranslationContext();
  const tr = useTranslation('returns');
  const address = rc.returnAddress;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{tr('detail.purchaseCard')}</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4 md:grid-cols-2">
        <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-muted-foreground">{tr('detail.purchaseDate')}</dt>
          <dd>{rc.purchase?.date ?? '—'}</dd>
          <dt className="text-muted-foreground">{tr('detail.purchaseNumber')}</dt>
          <dd>{rc.purchase?.proofNumber ?? '—'}</dd>
        </dl>
        {rc.guest && <GuestLines rc={rc} />}
        {rc.personalDataErasedAt ? (
          <Alert>
            <ShieldOff className="size-4" aria-hidden="true" />
            <AlertDescription>{tr('detail.erased', { date: formatDateTime(rc.personalDataErasedAt, language) })}</AlertDescription>
          </Alert>
        ) : (
          <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted-foreground">{tr('detail.contact')}</dt>
            <dd>
              {rc.contact ? (
                <span className="flex flex-col">
                  <span>{rc.contact.name}</span>
                  <a className="underline underline-offset-2" href={`mailto:${rc.contact.email}`}>
                    {rc.contact.email}
                  </a>
                  {rc.contact.phone && (
                    <a className="underline underline-offset-2" href={`tel:${rc.contact.phone}`}>
                      {rc.contact.phone}
                    </a>
                  )}
                </span>
              ) : (
                '—'
              )}
            </dd>
            <dt className="text-muted-foreground">{tr('detail.returnAddress')}</dt>
            <dd className="whitespace-pre-line">
              {address
                ? [
                    address.name,
                    address.company,
                    address.street,
                    `${address.postalCode} ${address.city}`,
                    address.countryCode,
                    address.phone,
                  ]
                    .filter(Boolean)
                    .join('\n')
                : '—'}
            </dd>
          </dl>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * `specs/181-guest-complaints/` FR-063 (admin-api.md A6) — that the guest's address was
 * verified and when, how long the tracking link works, and when the personal data falls
 * due for erasure. The two dates are the backend's: `null` while the case is open.
 */
function GuestLines({ rc }: { rc: ReturnCaseDetail }): ReactNode {
  const { language } = useTranslationContext();
  const tr = useTranslation('returns');
  return (
    <ul className="space-y-1 text-sm md:col-span-2">
      {rc.contactVerifiedAt && <li>{tr('detail.guest.verifiedEmail', { date: formatDateTime(rc.contactVerifiedAt, language) })}</li>}
      {!rc.personalDataErasedAt && (
        <>
          <li>
            {rc.trackingLinkValidUntil
              ? tr('detail.guest.linkValidUntil', { date: formatDateTime(rc.trackingLinkValidUntil, language) })
              : tr('detail.guest.linkWhileOpen')}
          </li>
          <li>
            {rc.guestDataErasureDueAt
              ? tr('detail.guest.erasureDue', { date: formatDateTime(rc.guestDataErasureDueAt, language) })
              : tr('detail.guest.erasureAfterClose')}
          </li>
        </>
      )}
    </ul>
  );
}

/**
 * `specs/181-guest-complaints/` (admin-api.md A3, A5, A6) — the guest case's two actions,
 * each behind a confirmation: *Send a new tracking link* (`returns:write`) and *Erase
 * personal data* (`returns:erase_personal_data`, irreversible, so the dialog opens on
 * *Cancel*). Shown only while the case still holds the guest's data.
 */
/**
 * Issue #2754 — *Issue corrective invoice*, for a holder of `returns:write`.
 * Its own component so the session is read only where the action can appear.
 */
function IssueCorrectiveInvoiceAction({ label, onIssue }: { label: string; onIssue: () => void }): ReactNode {
  const { hasPermission } = useAuth();
  if (!hasPermission('returns:write')) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" onClick={onIssue}>
        {label}
      </Button>
    </div>
  );
}

/**
 * Issue #2787 (PR 3) — the debit note the case's damages are documented by,
 * as the case recorded it: issued, with its PDF for a reader of invoices; or
 * not issued — it failed, or invoices was off — with *Issue debit note* for a
 * holder of `returns:write`. Both actions are the `invoices` module's: while
 * it is off neither is offered, and a sentence says why (Principle XVII).
 * The outcome of *Issue debit note*, or its refusal, is said here; a note
 * issued is announced, not shown twice, since the card then names it.
 */
function DebitNoteCard({
  note,
  onIssue,
  busy,
  status,
}: {
  note: NonNullable<ReturnCaseDetail['debitNote']>;
  onIssue: () => void;
  busy: boolean;
  status: Parameters<typeof InlineStatus>[0];
}): ReactNode {
  const tr = useTranslation('returns');
  const { hasPermission } = useAuth();
  const { isPresent } = useModulePresence();
  const invoicesOn = isPresent('invoices');
  return (
    <Card data-debit-note-card="">
      <CardHeader>
        <CardTitle>{tr('detail.debitNote.title')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        {note.outcome === 'issued' ? (
          <div className="flex flex-wrap items-center gap-2">
            <span>{tr('detail.debitNote.issued', { number: note.number ?? '' })}</span>
            {note.id && hasPermission('invoices:read') && invoicesOn && (
              <Button asChild variant="outline" size="sm">
                <a href={`${apiBaseUrl}/api/v1/admin/debit-notes/${note.id}/pdf`} target="_blank" rel="noreferrer">
                  <FileText className="size-4" aria-hidden="true" />
                  {tr('detail.debitNote.download')}
                </a>
              </Button>
            )}
            {note.id && hasPermission('invoices:read') && !invoicesOn && (
              <span className="text-muted-foreground">{tr('detail.debitNote.invoicesOffDownload')}</span>
            )}
          </div>
        ) : (
          <>
            <p>{note.outcome === 'failed' ? tr('detail.debitNote.failed') : tr('detail.debitNote.unavailable')}</p>
            {hasPermission('returns:write') &&
              (invoicesOn ? (
                <Button size="sm" onClick={onIssue} disabled={busy} aria-busy={busy}>
                  {tr('detail.debitNote.issue')}
                </Button>
              ) : (
                <p className="text-muted-foreground">{tr('detail.debitNote.invoicesOffIssue')}</p>
              ))}
          </>
        )}
        <InlineStatus {...status} visuallyHidden={status.tone === 'success'} />
      </CardContent>
    </Card>
  );
}

function GuestCaseActions({ rc, onDone }: { rc: ReturnCaseDetail; onDone: (message: string) => Promise<void> }): ReactNode {
  const tr = useTranslation('returns');
  const { hasPermission } = useAuth();
  const [asking, setAsking] = useState<'reissue' | 'erase' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canReissue = hasPermission('returns:write');
  const canErase = hasPermission('returns:erase_personal_data');
  if (!canReissue && !canErase) return null;

  const close = (): void => {
    setAsking(null);
    setError(null);
  };
  const confirm = async (): Promise<void> => {
    if (asking === null) return;
    setBusy(true);
    setError(null);
    try {
      if (asking === 'reissue') await returnsClient.reissueTrackingLink(rc.id);
      else await returnsClient.eraseGuestData(rc.id);
      const message = asking === 'reissue' ? tr('detail.guest.reissued') : tr('detail.guest.erasedInfo');
      setAsking(null);
      await onDone(message);
    } catch (err) {
      setError(err instanceof ApiError ? err.envelope.error.message : tr('detail.guest.actionFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {/* A labelled trigger: on a detail page an icon alone hides the only two guest actions
          (181 design review F-21); the irreversible item is set apart (F-20). */}
      <RowActionMenu label={tr('detail.guest.actions')} showLabel>
        {canReissue && <RowActionMenuItem onSelect={() => setAsking('reissue')}>{tr('detail.guest.reissue')}</RowActionMenuItem>}
        {canReissue && canErase && <RowActionMenuSeparator />}
        {canErase && (
          <RowActionMenuItem destructive onSelect={() => setAsking('erase')}>
            {tr('detail.guest.erase')}
          </RowActionMenuItem>
        )}
      </RowActionMenu>
      {asking === 'reissue' && (
        <ConfirmDialog
          title={tr('detail.guest.reissueConfirmTitle')}
          message={tr('detail.guest.reissueConfirm', { email: rc.contact?.email ?? '' })}
          confirmLabel={tr('detail.guest.reissueConfirmAction')}
          onConfirm={() => void confirm()}
          onCancel={close}
          busy={busy}
          error={error}
        />
      )}
      {asking === 'erase' && (
        <ConfirmDialog
          destructive
          title={tr('detail.guest.eraseConfirmTitle')}
          message={tr('detail.guest.eraseConfirm')}
          confirmLabel={tr('detail.guest.eraseConfirmAction')}
          onConfirm={() => void confirm()}
          onCancel={close}
          busy={busy}
          error={error}
        />
      )}
    </>
  );
}

const ATTACHMENT_GROUPS = ['proof_of_purchase', 'photo', 'other'] as const;

type CaseAttachment = ReturnCaseDetail['attachments'][number];

/** The files of the whole case: those tied to no line (`returnCaseItemId` null). */
function caseLevelAttachments(rc: ReturnCaseDetail): CaseAttachment[] {
  return (rc.attachments ?? []).filter((a) => a.returnCaseItemId == null);
}

/** One file, opened from the case's own guarded route. */
function AttachmentLink({ rc, attachment }: { rc: ReturnCaseDetail; attachment: CaseAttachment }): ReactNode {
  const tr = useTranslation('returns');
  return (
    <a
      className="underline underline-offset-2"
      href={`${apiBaseUrl}/api/v1/admin/returns/${rc.id}/attachments/${attachment.id}/file`}
      target="_blank"
      rel="noopener"
    >
      {tr('attachments.open', { filename: attachment.filename })}
    </a>
  );
}

/** A name that leads to its own page, or plain text when `to` is `null`. */
function NameLink({ to, children }: { to: string | null; children: string }): ReactNode {
  if (to === null) return children;
  return (
    <Link to={to} className="underline underline-offset-2">
      {children}
    </Link>
  );
}

/** What the customer said about a line (issue #3791): the reason, the description as typed, the serial number. */
function LineStatement({ item, reasons }: { item: ReturnCaseDetail['items'][number]; reasons: readonly ReturnReasonDto[] }): ReactNode {
  const { language } = useTranslationContext();
  const tr = useTranslation('returns');
  const reason = localizedText(reasons.find((r) => r.id === item.reasonId)?.label, language, '');
  const facts = [
    { key: 'reason', value: reason },
    { key: 'description', value: item.description?.trim() ?? '' },
    { key: 'serialNumber', value: item.serialNumber?.trim() ?? '' },
  ].filter((fact) => fact.value !== '');
  if (facts.length === 0) return null;
  return (
    // The minimum keeps the text readable on a phone, where the table scrolls sideways.
    <dl className="mt-1 min-w-48 max-w-prose space-y-1 text-sm">
      {facts.map((fact) => (
        <div key={fact.key}>
          <dt className="inline text-muted-foreground">{tr(`detail.line.${fact.key}`)}:</dt>{' '}
          <dd className="inline whitespace-pre-wrap [overflow-wrap:anywhere]">{fact.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A line's own files — the defect photos of that product — under its name in the items table. */
function LineAttachments({ rc, itemId, productName }: { rc: ReturnCaseDetail; itemId: string; productName: string }): ReactNode {
  const tr = useTranslation('returns');
  const files = (rc.attachments ?? []).filter((a) => a.returnCaseItemId === itemId);
  if (files.length === 0) return null;
  return (
    <ul className="mt-1 space-y-1 text-sm" aria-label={tr('attachments.ofLine', { product: productName })}>
      {files.map((a) => (
        <li key={a.id} className="flex flex-wrap items-center gap-2">
          <FileText className="size-4 text-muted-foreground" aria-hidden="true" />
          <AttachmentLink rc={rc} attachment={a} />
          <span className="text-xs text-muted-foreground">{tr(`attachments.kind.${a.type}`)}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * 180 FR-B23, D-8 (design review R-5.5) — the case's files, by type, each opened from the
 * case's own route. A file tied to a line is shown with that line instead.
 */
function AttachmentsCard({ rc }: { rc: ReturnCaseDetail }): ReactNode {
  const { language } = useTranslationContext();
  const tr = useTranslation('returns');
  const caseFiles = caseLevelAttachments(rc);
  const hasLineFiles = (rc.attachments ?? []).length > caseFiles.length;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{tr('attachments.title')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {caseFiles.length === 0 ? (
          <p className="text-muted-foreground">
            {rc.personalDataErasedAt
              ? tr('attachments.erased', { date: formatDateTime(rc.personalDataErasedAt, language) })
              : hasLineFiles
                ? tr('attachments.allOnLines')
                : tr('attachments.none')}
          </p>
        ) : (
          ATTACHMENT_GROUPS.map((type) => {
            const files = caseFiles.filter((a) => a.type === type);
            if (files.length === 0) return null;
            return (
              <div key={type} className="space-y-1">
                <p className="font-medium">
                  {tr(`attachments.type.${type}`)} ({files.length})
                </p>
                <ul className="space-y-1">
                  {files.map((a) => (
                    <li key={a.id} className="flex items-center gap-2">
                      <FileText className="size-4 text-muted-foreground" aria-hidden="true" />
                      <AttachmentLink rc={rc} attachment={a} />
                      <span className="text-xs text-muted-foreground">
                        {tr('attachments.size', { size: formatNumber(a.sizeBytes / 1024, language, 0) })} · {formatDateTime(a.createdAt, language)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })
        )}
      </CardContent>
    </Card>
  );
}

/** 180 FR-B31 (design review R-5.6) — every clause shown, as the customer saw it. */
function AcceptedClausesCard({ rc }: { rc: ReturnCaseDetail }): ReactNode {
  const tr = useTranslation('returns');
  const { language } = useTranslationContext();
  const clauseLanguage = rc.acceptedClauses[0]?.language ?? '';
  return (
    <Card>
      <CardHeader>
        <CardTitle>{tr('clauses.acceptedTitle')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        {rc.clausesAcceptedAt && (
          <p className="text-muted-foreground">
            {tr('clauses.acceptedAt', { at: formatDateTime(rc.clausesAcceptedAt, language), language: clauseLanguage })}
          </p>
        )}
        {/* Issue #1437 (DS-03): one disclosure row per clause, divided by a rule, not a box each. */}
        <div className="divide-y">
          {rc.acceptedClauses.map((c) => (
            <details key={`${c.clauseId}@${c.revision}`} className="py-2">
              <summary className="cursor-pointer">
                {tr('clauses.revisionOf', { label: c.label, revision: c.revision })}{' '}
                <Badge variant="outline">{tr(`clauses.mode.${c.mode}`)}</Badge>
              </summary>
              <div className="mt-2 max-h-64 overflow-y-auto whitespace-pre-line" tabIndex={0}>
                {c.text}
              </div>
              {c.linkUrl && (
                <a className="underline underline-offset-2" href={c.linkUrl} target="_blank" rel="noopener noreferrer">
                  {tr('clauses.fullTerms')}
                </a>
              )}
            </details>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

export default ReturnDetail;

/**
 * Issue #2819 — the backend refuses an opt-out of the correction after a VAT
 * invoice the platform issued with `VALIDATION_FAILED` and `details.code`
 * `corrective_invoice_required`; the envelope never translates that code, so
 * the operator's sentence is this module's. `null` for any other error.
 */
function correctiveInvoiceRequiredRefusal(
  err: unknown,
  tr: (key: string, params?: Record<string, string | number>) => string,
): string | null {
  if (!(err instanceof ApiError)) return null;
  const details = err.envelope.error.details as { code?: unknown } | undefined;
  return details?.code === 'corrective_invoice_required' ? tr('detail.settlement.correctiveInvoiceRequiredRefused') : null;
}
