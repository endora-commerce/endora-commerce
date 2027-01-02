import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom';
import {
  ClipboardList,
  Copy,
  CreditCard,
  FileDown,
  FileText,
  Loader2,
  MessageSquare,
  RotateCcw,
  Truck,
} from 'lucide-react';
import { ApiError, apiBaseUrl, apiClient, cn, formatDateTime, formatMoney, invoiceEmailNotSentReason, issueInvoiceNotice, readReturnTo, statusBadgeStyle, useAuth, useDetailResource, useModulePresence, useUnsavedChangesPrompt, formatPercent } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription, Badge, Button, Card, CardContent, DetailSkeleton, FormField, PageHeader, RecordTabs, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Section, Textarea, useInlineStatus } from '@endora-commerce/admin-kit/ui';
import { CustomFieldValuesPanel, DetailHeaderActions, DetailSidebarLayout, RowActionMenuItem, StatusChangeControl, resolveCustomFieldLabel, useConfirmDialog, useViewportTier } from '@endora-commerce/admin-kit/components';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { AdminZone, useAdminZone, useRecordTabZone } from '@endora-commerce/admin-kit/zones';
import { DeferredInvoiceNotice } from '../components/DeferredInvoiceNotice.js';
import { ProformaOnOrderNotice } from '../components/ProformaOnOrderNotice.js';
import { OrderExternalReferences } from '../components/OrderExternalReferences.js';
import { AmountDueBeforePaid, AmountDueRows, Overpayment, UnmatchedPayments } from '../components/AmountDue.js';
import { RefundMarkFigures, RefundMarkWithdrawal } from '../components/RefundMark.js';
import { CancelSentStockNote } from '../components/CancelSentStockNote.js';
import { OrderPendingEffectsNotice } from '../components/OrderPendingEffectsNotice.js';
import { OrderShipmentsTab } from '../components/OrderShipmentsTab.js';
import { DEFAULT_ORDER_TAB, orderTabOf } from '../lib/order-detail-tabs.js';
import { orderStatusName } from '@endora-commerce/contracts';
import { paymentStatusConsequenceKey, paymentStatusLabelKey, paymentStatusTargets } from '../lib/paymentStatus.js';
import {
  arrangeLineGroups,
  customFieldCarrySkipReasonSchema,
  lineAmountHalfUp,
  orderCommentAutomaticStatusNoteSchema,
  orderCommentCarrySkipNoteSchema,
  type AdminOrderExternalReference,
  type IssueInvoiceEmailOutcome,
  type LineGroup,
  type OrderCommentAutomaticStatusNote,
  type OrderCommentCarrySkipNote,
  type OrderCommentSystemNote,
  type OrderPendingEffect,
  type OrderAmountDue,
  type OrderSecondPayment,
  type OrderStockOnCancel,
  type UnmatchedPayment,
} from '@endora-commerce/contracts';
import { OrderSectionSummary, orderSectionTotals, useOrderSectionSummaryText } from '../line-groups.js';
import { orderTotalRows, type OrderAmounts } from '../order-total-rows.js';

/** The header actions that send a request (issue #1497). */
type HeaderAction = 'reorder' | 'cloneToQuote' | 'issueInvoice' | 'issueProforma';

interface OrderItem {
  id: string;
  productId: string;
  productSnapshot: { sku: string; name: string; primaryAssetUrl: string | null };
  variantSnapshot: { sku: string; label: string } | null;
  /** Issue #3558 — the variant as it is now, on a line that recorded none; `null` when it was deleted. */
  variantCurrent?: { sku: string; label: string } | null;
  quantity: number;
  unitPrice: number;
  taxRate: number;
  lineTotal: number;
  /** Feature 159 — the line's group (`itemGroups[].id`), `null` = ungrouped. */
  groupId?: string | null;
  position?: number;
}

interface OrderAddress {
  recipientName?: string;
  street: string;
  city: string;
  postalCode: string;
  country: string;
  phone?: string | null;
  /** Billing snapshot only — company name + tax-id captured at placement. */
  companyName?: string | null;
  taxId?: string | null;
}
interface OrderOrganization {
  id: string;
  name: string;
  legalName: string | null;
  /** `null` for a personal Organization, whose tax id is a placeholder (#767). */
  taxId: string | null;
  isPersonal?: boolean;
  vatStatus: string;
}
/** A private person is charged VAT but is no VAT payer, so their status has a label of its own. */
function orderVatStatusKey(organization: OrderOrganization): string {
  const personal = organization.isPersonal && organization.vatStatus === 'vat_payer';
  return `orderDetail.vatStatus.${organization.vatStatus}${personal ? '_personal' : ''}`;
}
interface OrderCustomer {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
}

interface OrderDetail extends OrderAmounts {
  id: string;
  businessId: string;
  organizationId: string;
  placedByCustomerAccountId: string;
  organization: OrderOrganization | null;
  customer: OrderCustomer | null;
  status: string;
  paymentStatus: string;
  customFieldValues?: Record<string, unknown>;
  deliveryAddress: OrderAddress;
  billingAddress: OrderAddress;
  /** `specs/182-related-payers/` — who pays for and is invoiced for the order, when not the buyer. */
  payer?: { organizationId: string; name: string; taxId: string; terms: 'buyer' | 'payer' } | null;
  /**
   * The method as the buyer saw it at placement. `name` is the snapshot's
   * string; an older shape carried a per-language map, read by `methodName`.
   */
  deliveryMethod: { code: string; name: string | Record<string, string>; cost: number };
  paymentMethod: { code: string; name: string | Record<string, string>; kind: string };
  /** Feature 159 — the order's groups, by position; absent from an older server. */
  itemGroups?: LineGroup[];
  /** In display order. */
  items: OrderItem[];
  appliedPromotions?: Array<{ promotionId: string; couponId: string | null; amount: number; currency: string }>;
  currency: string;
  /** Issue #3757 — what settled returns left to pay; absent when none lowered it. */
  amountDue?: OrderAmountDue;
  /** Issue #3807 — more than one payment paid the order. */
  secondPayment?: OrderSecondPayment;
  /** Issue #3765 — money a provider reported for an unpaid order that matched no amount due. */
  unmatchedPayments?: UnmatchedPayment[];
  customerNote: string | null;
  placedAt: string;
  /**
   * Releases this order still owes (`specs/142-order-transition-atomicity/`).
   * Present only when something is outstanding.
   */
  pendingEffects?: OrderPendingEffect[];
  /** Issue #3841 — what to add back by hand if this sent order is cancelled; absent otherwise. */
  stockOnCancel?: OrderStockOnCancel;
  /** Issue #1030 — what each external system reported; absent from an older server. */
  externalReferences?: AdminOrderExternalReference[];
}

interface StatusDef {
  code: string;
  name: Record<string, string>;
  isTerminal: boolean;
  color?: string;
}
interface StatusGraph {
  statuses: StatusDef[];
  transitions: Array<{ fromStatusCode: string; toStatusCode: string }>;
}

function statusName(graph: StatusGraph | null, code: string, language = 'en'): string {
  return orderStatusName(graph?.statuses.find((x) => x.code === code), language, code);
}

function statusColor(graph: StatusGraph | null, code: string): string {
  return graph?.statuses.find((x) => x.code === code)?.color ?? 'neutral';
}

/**
 * The statuses reachable from `current` — the configured transition graph's
 * outgoing edges, deduplicated, never `current` itself (issue #1470). The
 * server enforces the same graph on `POST …/status`; this only decides what the
 * "Change…" dialog offers. No graph loaded: nothing is offered.
 */
function orderStatusTargets(graph: StatusGraph | null, current: string): string[] {
  if (!graph) return [];
  const targets = graph.transitions
    .filter((tr) => tr.fromStatusCode === current && tr.toStatusCode !== current)
    .map((tr) => tr.toStatusCode);
  return targets.filter((c, i) => targets.indexOf(c) === i);
}

// The displayable/selectable split this screen introduced (feature 085 Phase C,
// FR-024) moved to `./paymentStatus` when the orders **list** needed the
// displayable half for its filter. Same two derivations, one file, so the third
// screen that prints a payment status finds them instead of writing a list.

interface OrderCommentRow {
  id: string;
  body: string;
  isCustomerVisible: boolean;
  notifyCustomer: boolean;
  authorAdminUserId: string | null;
  authorCustomerAccountId: string | null;
  /** Feature 162 — present on a note the platform wrote (both authors `null`). */
  systemNote?: OrderCommentSystemNote | null;
  createdAt: string;
}

/** A field name shown to an operator is cut here. */
const SHOWN_KEY_LIMIT = 64;
/** The payment statuses in which the customer still has something to pay. */
const OWES: ReadonlySet<string> = new Set(['awaiting_payment', 'failed']);
const SKIP_REASONS: ReadonlySet<string> = new Set(customFieldCarrySkipReasonSchema.options);
// The note's own schema names the sources, so this host page names no contributor module.
const NOTE_SOURCES: ReadonlySet<string> = new Set(orderCommentCarrySkipNoteSchema.shape.source.shape.entityType.options);
// Issue #3976 — the sources and refusals the automatic-status note has a sentence for.
const AUTOMATIC_NOTE_SOURCES: ReadonlySet<string> = new Set(orderCommentAutomaticStatusNoteSchema.shape.source.options);
const AUTOMATIC_NOTE_REFUSALS: ReadonlySet<string> = new Set(orderCommentAutomaticStatusNoteSchema.shape.refusal.options);

type Translate = (key: string, params?: Record<string, string | number>) => string;

/**
 * A delivery or payment method's name as the order recorded it (issue #1477),
 * never its code unless no name was recorded. A per-language map is read in
 * the admin's language, then its regional variant, then any entry.
 */
function methodName(method: { code: string; name: string | Record<string, string> }, language: string): string {
  if (typeof method.name === 'string') return method.name.trim() || method.code;
  const regional = Object.keys(method.name).find((key) => key.startsWith(`${language}-`));
  return (
    method.name[language] ||
    (regional ? method.name[regional] : undefined) ||
    Object.values(method.name).find((name) => name.trim() !== '') ||
    method.code
  );
}

/**
 * The name a skip line gives its field (owner ruling V3, 2026-10-21): the
 * source field's label as stored with the skip, in the reader's language,
 * then its default label, then — for a note written before the label was
 * stored — the key; cut at {@link SHOWN_KEY_LIMIT}. Needs no definition read,
 * so whoever may read the Order reads the name.
 */
function skippedFieldName(skip: OrderCommentCarrySkipNote['skipped'][number], language: string): string {
  const name = skip.label ? resolveCustomFieldLabel(skip.label.labels, skip.label.labelDefault, language) : '';
  const shown = name === '' ? skip.key : name;
  return shown.length > SHOWN_KEY_LIMIT ? `${shown.slice(0, SHOWN_KEY_LIMIT)}…` : shown;
}

/**
 * A system note as the operator reads it, in their language (feature 162,
 * `specs/162-custom-fields-value-carry/contracts/admin-surfaces.md` §2): which
 * record the values came from, then a line per value not carried — the
 * field's stored label, else its key — with the reason. A source or a reason
 * this screen has no sentence for falls back to the stored English `body`,
 * never to a code.
 */
function SystemNoteBody({
  note,
  body,
  language,
  t,
  statusLabel,
}: {
  note: OrderCommentSystemNote;
  body: string;
  language: string;
  t: Translate;
  /** An order status by the name the shop gives it in `language`, else its code. */
  statusLabel: (code: string) => string;
}): ReactNode {
  if (note.kind === 'automatic_status_not_applied') {
    return <AutomaticStatusNoteBody note={note} body={body} language={language} t={t} statusLabel={statusLabel} />;
  }
  const readable =
    note.kind === 'custom_field_carry_skipped' &&
    NOTE_SOURCES.has(note.source.entityType) &&
    note.skipped.every((skip) => SKIP_REASONS.has(skip.reason));
  if (!readable) return <p className="whitespace-pre-wrap break-words">{body}</p>;
  return (
    <div className="space-y-1">
      <p className="break-words">
        {t(`orderDetail.comments.systemNote.customFieldCarrySkipped.${note.source.entityType}`, {
          reference: note.source.reference,
        })}
      </p>
      <ul className="list-disc space-y-0.5 pl-5">
        {note.skipped.map((skip) => (
          <li key={skip.key} className="break-words">
            {t('orderDetail.comments.carryLine', {
              field: skippedFieldName(skip, language),
              reason: t(`orderDetail.comments.carryReason.${skip.reason}`),
            })}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Issue #3976 — a payment or a shipment asked for the status its method names
 * and the order could not be moved there. One sentence in the reader's
 * language: the statuses by the shop's names for them (a status that no longer
 * exists by its code), the method by the name the order recorded in that
 * language. A source or refusal this screen has no sentence for — or a note
 * with no method — falls back to the stored English `body`.
 */
function AutomaticStatusNoteBody({
  note,
  body,
  language,
  t,
  statusLabel,
}: {
  note: OrderCommentAutomaticStatusNote;
  body: string;
  language: string;
  t: Translate;
  statusLabel: (code: string) => string;
}): ReactNode {
  if (!note.method || !AUTOMATIC_NOTE_SOURCES.has(note.source) || !AUTOMATIC_NOTE_REFUSALS.has(note.refusal)) {
    return <p className="whitespace-pre-wrap break-words">{body}</p>;
  }
  const method = methodName(
    { code: note.method.code, name: note.method.names && Object.keys(note.method.names).length > 0 ? note.method.names : note.method.name },
    language,
  );
  return (
    <p className="break-words">
      {t(`orderDetail.comments.systemNote.automaticStatusNotApplied.${note.source}.${note.refusal}`, {
        to: statusLabel(note.to),
        from: statusLabel(note.from),
        method,
      })}
    </p>
  );
}

/** Invoice row for this order, from the admin invoices list endpoint. */
interface OrderInvoiceRow {
  id: string;
  kind: string;
  number: string;
  status: string;
  pdfReady: boolean;
  issuedAt: string;
}

export function OrderDetail(): ReactNode {
  const t = useTranslation('core');
  const tOrders = useTranslation('orders');
  const sectionSummaryText = useOrderSectionSummaryText();
  // On a phone the columns beside the product stand under it as a list, so that
  // the line's amount is on the screen (issue #3882).
  const compactLines = useViewportTier() === 'mobile';
  const lineLabelSpan = compactLines ? 1 : 4;
  // Feature 162 — the system note's sentences are this module's own.
  const { language } = useTranslationContext();
  const { hasPermission } = useAuth();
  // Both status writes are gated on `orders:write` server-side (`routes.ts`).
  const canWrite = hasPermission('orders:write');
  // What of this page another module serves goes with that module (#3845).
  const { isPresent } = useModulePresence();
  const invoicesPresent = isPresent('invoices');
  const deliveryShown = isPresent('shipments');
  const { id = '' } = useParams<{ id: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const returnTo = readReturnTo(searchParams);
  const [invoices, setInvoices] = useState<OrderInvoiceRow[]>([]);
  // Issue #1497 — the header's primary depends on whether the order has an
  // invoice, so it is not drawn until the first read of the list has answered.
  const [invoicesLoaded, setInvoicesLoaded] = useState(false);
  // `false` until the list answers, and with invoicing off.
  const [invoicesAnswered, setInvoicesAnswered] = useState(false);
  const { confirm, confirmDialog } = useConfirmDialog();
  const [graph, setGraph] = useState<StatusGraph | null>(null);
  const [comments, setComments] = useState<OrderCommentRow[]>([]);
  const [commentBody, setCommentBody] = useState('');
  const [commentVisible, setCommentVisible] = useState(true);
  const [commentNotify, setCommentNotify] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /**
   * Issue #1499 (SALES-17, DEC-12 a) — a header action's result, the copied number's
   * included, is said beside the header's buttons, in a region mounted empty from the
   * first render, rather than as a success banner above the tabs.
   */
  const actionStatus = useInlineStatus();
  /**
   * Issue #1497 (SALES-12) — the header action whose request is in flight. Every
   * header action waits for it, so a second press cannot send it twice
   * (Doherty), and the control that started it shows the spinner.
   */
  const [pendingAction, setPendingAction] = useState<HeaderAction | null>(null);

  /**
   * Feature 091 / P7d, Z15 — the Payment tab's button is a count of its own
   * body.
   *
   * This screen used to name the owning module itself, in a
   * `useSurfaceVisibility` call carrying that module's id and its read code —
   * the `visibility-gate` key `backend/scripts/ledgers/foreign-module-ids.ts`
   * recorded against this file, whose id is deliberately not quoted here
   * either. `useAdminZone` has already applied both
   * presence axes and each contributor's permission, so its length is the
   * honest answer to "is there anything behind this tab" — and the refusal is
   * still an **absent tab**, never a disabled one and never a 403 inside the
   * panel.
   *
   * What this file keeps knowing is that it has a tab called Payment (Z14);
   * what it stops knowing is which module fills it.
   */
  const paymentContributions = useAdminZone('order.detail.payment', { orderId: id });
  /**
   * Issue #1452 (UX audit DS-20) — the sidebar column is drawn only while
   * something fills it: with every contributor off, or refused, the screen is
   * the single column it was, byte for byte (the empty-zone rule).
   */
  const sidebarShown = useAdminZone('order.detail.sidebar', { orderId: id }).length > 0;
  /**
   * `specs/197-universal-record-tabs/` WP-4 (RT10 – RT12): the tabs other modules add, after
   * Comments. The kit has already applied both presence axes, the permission and `match`, and
   * reserves the screen's own ids from the zone's declaration. The screen has no Save, so a panel
   * writes on its own (RT13). Called before the loading and error returns below, so the hook order
   * never changes.
   */
  const tabZoneProps = useMemo(() => ({ orderId: id }), [id]);
  const contributed = useRecordTabZone('order.detail.tabs', tabZoneProps, {
    fallback: (
      <p role="status" className="text-sm text-muted-foreground">
        {t('common.state.loading')}
      </p>
    ),
  });
  const contributedIds = useMemo(() => contributed.tabs.map((item) => item.id), [contributed.tabs]);
  // The tab is the address (RT12, FR-013): one of the screen's own or a contributed one the reader
  // can see now; anything else — no `?tab=`, a hidden or unknown id, Payment while nothing fills
  // it, Delivery without `shipments` — opens Overview and the address is left as it is.
  const tab = orderTabOf(searchParams.get('tab'), { payment: paymentContributions.length > 0, delivery: deliveryShown }, contributedIds);
  const navigationState: unknown = location.state;
  // Selecting a tab replaces the history entry, keeps every other parameter (`returnTo`) and the
  // navigation state; Overview is the bare address.
  const selectTab = useCallback(
    (next: string): void => {
      setSearchParams(
        (params) => {
          const updated = new URLSearchParams(params);
          if (next === DEFAULT_ORDER_TAB) updated.delete('tab');
          else updated.set('tab', next);
          return updated;
        },
        { replace: true, state: navigationState },
      );
    },
    [setSearchParams, navigationState],
  );

  // Warn before leaving with an unsent comment draft.
  useUnsavedChangesPrompt(commentBody.trim() !== '');

  // Issue #1447 (DS-14, SALES-06) — the first load is the only one that shows a
  // skeleton; every re-read after an action keeps the page, its open tab, the
  // scroll position and the focus, and marks the content `aria-busy`.
  const resource = useDetailResource<OrderDetail>(id, async () => {
    try {
      const res = await apiClient.get<{ data: OrderDetail }>(`/api/v1/admin/orders/${id}`);
      return res.data;
    } catch (err) {
      if (err instanceof ApiError && err.envelope.error.code === 'ORDER_NOT_FOUND') return null;
      throw err;
    }
  });
  const order = resource.data;
  const reread = resource.refresh;
  // A re-read clears the previous action's error, as the old full reload did.
  const refresh = useCallback(async (): Promise<void> => {
    setError(null);
    await reread();
  }, [reread]);
  const loadError =
    resource.error === null
      ? null
      : resource.error instanceof ApiError
        ? resource.error.envelope.error.message
        : t('orderDetail.errors.load');

  // Load the configurable status graph so the selector offers only valid
  // next transitions (feature 038 US1).
  useEffect(() => {
    void apiClient
      .get<{ data: StatusGraph }>('/api/v1/admin/orders/statuses')
      .then((res) => setGraph(res.data))
      .catch(() => setGraph(null));
  }, []);

  const loadComments = useCallback(async (): Promise<void> => {
    try {
      const res = await apiClient.get<{ data: OrderCommentRow[] }>(`/api/v1/admin/orders/${id}/comments`);
      setComments(res.data);
    } catch {
      setComments([]);
    }
  }, [id]);

  useEffect(() => {
    void loadComments();
  }, [loadComments]);

  // Invoices issued for this order, newest first; drives the "Invoice PDF"
  // download link (the PDF endpoint is keyed by invoice id, not order id).
  const loadInvoices = useCallback(async (): Promise<void> => {
    if (!invoicesPresent) return;
    try {
      const res = await apiClient.get<{ data: OrderInvoiceRow[] }>(
        `/api/v1/admin/invoices?filter[orderId]=${id}`,
      );
      setInvoices(res.data);
      setInvoicesAnswered(true);
    } catch {
      setInvoices([]);
      setInvoicesAnswered(false);
    } finally {
      setInvoicesLoaded(true);
    }
  }, [id, invoicesPresent]);

  useEffect(() => {
    void loadInvoices();
  }, [loadInvoices]);

  const handleAddComment = useCallback(async (): Promise<void> => {
    if (!commentBody.trim()) return;
    try {
      await apiClient.post(`/api/v1/admin/orders/${id}/comments`, {
        body: commentBody.trim(),
        isCustomerVisible: commentVisible,
        notifyCustomer: commentNotify,
      });
      setCommentBody('');
      await loadComments();
    } catch (err) {
      setError(err instanceof ApiError ? err.envelope.error.message : t('orderDetail.comments.error'));
    }
  }, [id, commentBody, commentVisible, commentNotify, loadComments, t]);

  const copyBusinessId = useCallback(async (): Promise<void> => {
    if (!order) return;
    try {
      await navigator.clipboard.writeText(order.businessId);
      actionStatus.show(t('orderDetail.copied', { id: order.businessId }), 'info');
    } catch {
      actionStatus.show(t('orderDetail.copyError'), 'error');
    }
  }, [order, t, actionStatus]);

  const handleReorder = useCallback(async (): Promise<void> => {
    setPendingAction('reorder');
    actionStatus.clear();
    try {
      const res = await apiClient.post<{ data: { unavailableItems: unknown[] } }>(
        `/api/v1/admin/orders/${id}/reorder`,
        {},
      );
      const unavailable = res.data.unavailableItems.length;
      if (unavailable > 0) actionStatus.show(t('orderDetail.reorder.doneWithSkips', { count: unavailable }), 'warning');
      else actionStatus.show(t('orderDetail.reorder.done'));
    } catch (err) {
      setError(err instanceof ApiError ? err.envelope.error.message : t('orderDetail.reorder.error'));
    } finally {
      setPendingAction(null);
    }
  }, [id, t, actionStatus]);

  const handleCloneToQuote = useCallback(async (): Promise<void> => {
    setPendingAction('cloneToQuote');
    actionStatus.clear();
    try {
      await apiClient.post(`/api/v1/admin/orders/${id}/clone-to-quote`, {});
      actionStatus.show(t('orderDetail.cloneToQuote.done'));
    } catch (err) {
      setError(err instanceof ApiError ? err.envelope.error.message : t('orderDetail.cloneToQuote.error'));
    } finally {
      setPendingAction(null);
    }
  }, [id, t, actionStatus]);

  const handleIssueInvoice = useCallback(async (): Promise<void> => {
    setPendingAction('issueInvoice');
    actionStatus.clear();
    try {
      const res = await apiClient.post<{ email?: IssueInvoiceEmailOutcome }>(
        `/api/v1/admin/orders/${id}/invoices`,
        { kind: 'invoice' },
      );
      // Issue #149 — the invoice was issued either way, so this is never an
      // error; the notification is the part that varies, and it is said out
      // loud instead of being reported as an unqualified success.
      // Issued without its e-mail is a result that went through only in part.
      actionStatus.show(issueInvoiceNotice(res.email, t), res.email?.status === 'not_sent' ? 'warning' : 'success');
      await loadInvoices();
    } catch (err) {
      setError(err instanceof ApiError ? err.envelope.error.message : t('orderDetail.issueInvoice.error'));
    } finally {
      setPendingAction(null);
    }
  }, [id, loadInvoices, t, actionStatus]);

  // Issue #3448 — a proforma takes a number that cannot be given back, so the question says so, and
  // says whether the customer gets an e-mail.
  const handleIssueProforma = useCallback(async (): Promise<void> => {
    setPendingAction('issueProforma');
    actionStatus.clear();
    setError(null);
    try {
      const { data } = await apiClient.get<{ data: { enabled: boolean } }>(
        `/api/v1/admin/orders/${id}/invoices/email-on-issue`,
      );
      let email: IssueInvoiceEmailOutcome | undefined;
      const issued = await confirm({
        title: tOrders('detail.issueProforma.title'),
        message: tOrders(data.enabled ? 'detail.issueProforma.confirmEmail' : 'detail.issueProforma.confirmNoEmail'),
        confirmLabel: tOrders('detail.issueProforma.action'),
        action: async () => {
          const res = await apiClient.post<{ email?: IssueInvoiceEmailOutcome }>(
            `/api/v1/admin/orders/${id}/invoices`,
            { kind: 'proforma' },
          );
          email = res.email;
        },
        describeError: (err) => (err instanceof ApiError ? err.envelope.error.message : tOrders('detail.issueProforma.error')),
      });
      if (!issued) return;
      actionStatus.show(
        email?.status === 'sent'
          ? tOrders('detail.issueProforma.doneEmailSent')
          : email?.status === 'not_sent'
            ? tOrders('detail.issueProforma.doneEmailNotSent', { reason: invoiceEmailNotSentReason(email.reason, t) })
            : tOrders('detail.issueProforma.done'),
        email?.status === 'not_sent' ? 'warning' : 'success',
      );
      await loadInvoices();
    } catch (err) {
      setError(err instanceof ApiError ? err.envelope.error.message : tOrders('detail.issueProforma.error'));
    } finally {
      setPendingAction(null);
    }
  }, [id, loadInvoices, t, tOrders, actionStatus, confirm]);

  // Both run from the confirm step of a `StatusChangeControl` dialog (issue
  // #1470, DS-18) and let a refusal propagate, so the dialog stays open and
  // shows it. The control announces the committed change itself and its badge
  // shows the new value, so the page adds no banner of its own (#1499, SALES-17).
  const handleStatus = useCallback(
    async (to: string): Promise<void> => {
      await apiClient.post<{ data: OrderDetail }>(`/api/v1/admin/orders/${id}/status`, { to });
      await refresh();
    },
    [id, refresh],
  );

  const handlePaymentStatus = useCallback(
    async (to: string): Promise<void> => {
      await apiClient.post<{ data: OrderDetail }>(`/api/v1/admin/orders/${id}/payment-status`, { to });
      await refresh();
    },
    [id, refresh],
  );

  if (resource.initialLoading) return <DetailSkeleton />;
  if (!order)
    return loadError !== null ? (
      <Alert variant="destructive">
        <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
          {loadError}
          <Button variant="outline" size="sm" onClick={(): void => void refresh()}>
            {t('common.action.retry')}
          </Button>
        </AlertDescription>
      </Alert>
    ) : (
      <Alert variant="warning">
        <AlertDescription>{t('orderDetail.notFound')}</AlertDescription>
      </Alert>
    );

  return (
    <>
      <PageHeader
        back={
          // Opened from another screen that named its own address: the way back leads
          // there, and says only "Back".
          returnTo ? { label: t('common.action.back'), to: returnTo } : { label: t('orders.page.title'), to: '/orders' }
        }
        title={
          <>
            <button
              type="button"
              onClick={(): void => void copyBusinessId()}
              title={t('orderDetail.copyHint')}
              className="inline-flex items-center gap-1.5 hover:opacity-80"
            >
              {t('orderDetail.title', { id: order.businessId })}
              <Copy className="size-3.5 opacity-60" />
            </button>
            <Badge className="text-xs font-medium" style={statusBadgeStyle(statusColor(graph, order.status))}>
              {statusName(graph, order.status, language)}
            </Badge>
          </>
        }
        description={<span>{t('orderDetail.placedAt', { date: formatDateTime(order.placedAt, language) })}</span>}
        actions={(() => {
          // Issue #1497 (SALES-12) — one primary per view (`DetailHeaderActions`).
          // The order's next step is its invoice: *Issue invoice* is the one
          // filled button while the order has none, and once it has one the
          // header has no primary (Von Restorff). The rest is the long tail and
          // lives in "More" (Hick). Until the invoice list has answered, the
          // slot stays empty: a primary that appears and then jumps into the
          // menu would break that rule and move a control under the pointer.
          const hasInvoice = invoices.some((inv) => inv.kind === 'invoice');
          // Newest document first (the list is ordered issuedAt desc); only a
          // ready one exposes a downloadable PDF. Each kind has its own item, so
          // *Invoice PDF* is never the proforma (issue #3448).
          const pdfs = [
            { document: invoices.find((inv) => inv.kind === 'invoice' && inv.pdfReady), label: t('orderDetail.invoicePdf') },
            { document: invoices.find((inv) => inv.kind === 'proforma' && inv.pdfReady), label: tOrders('detail.proformaPdf') },
          ];
          const busy = pendingAction !== null;
          // Issue #3448 — a proforma is asked for before the invoice, once, and not for a cancelled order.
          const offersProforma =
            invoicesAnswered &&
            !hasInvoice &&
            !invoices.some((inv) => inv.kind === 'proforma' && inv.status === 'ready') &&
            order.status !== 'cancelled' &&
            hasPermission('invoices:write');
          const issueInvoiceLabel = (
            <>
              {pendingAction === 'issueInvoice' ? (
                <Loader2 aria-hidden="true" className="motion-safe:animate-spin" />
              ) : (
                <FileText aria-hidden="true" />
              )}
              {t('orderDetail.issueInvoice.action')}
            </>
          );
          return (
            <DetailHeaderActions
              primary={
                !invoicesLoaded || hasInvoice || !hasPermission('invoices:write') ? null : (
                  <Button
                    onClick={(): void => void handleIssueInvoice()}
                    disabled={busy}
                    {...(pendingAction === 'issueInvoice' ? { 'aria-busy': true } : {})}
                  >
                    {issueInvoiceLabel}
                  </Button>
                )
              }
              moreDisabled={busy}
              status={actionStatus.props}
              moreBusy={pendingAction === 'reorder' || pendingAction === 'cloneToQuote' || pendingAction === 'issueProforma'}
            >
              <RowActionMenuItem onSelect={(): void => void handleReorder()}>
                <RotateCcw aria-hidden="true" />
                {t('orderDetail.reorder.action')}
              </RowActionMenuItem>
              {isPresent('quote_requests') ? (
                <RowActionMenuItem onSelect={(): void => void handleCloneToQuote()}>
                  <FileText aria-hidden="true" />
                  {t('orderDetail.cloneToQuote.action')}
                </RowActionMenuItem>
              ) : null}
              {offersProforma ? (
                <RowActionMenuItem onSelect={(): void => void handleIssueProforma()}>
                  <FileText aria-hidden="true" />
                  {tOrders('detail.issueProforma.action')}
                </RowActionMenuItem>
              ) : null}
              {pdfs.map(({ document, label }) =>
                document ? (
                  <RowActionMenuItem key={document.id} asChild>
                    <a href={`${apiBaseUrl}/api/v1/admin/invoices/${document.id}/pdf`} target="_blank" rel="noreferrer">
                      <FileDown aria-hidden="true" />
                      {label}
                    </a>
                  </RowActionMenuItem>
                ) : null,
              )}
            </DetailHeaderActions>
          );
        })()}
      />

      {(error ?? loadError) ? (
        <Alert variant="destructive" className="mb-4">
          <AlertDescription>{error ?? loadError}</AlertDescription>
        </Alert>
      ) : null}

      {confirmDialog}

      <OrderPendingEffectsNotice pendingEffects={order.pendingEffects} />
      <DeferredInvoiceNotice
        orderId={id}
        awaitingInvoice={invoicesLoaded && !invoices.some((inv) => inv.kind === 'invoice')}
      />
      <ProformaOnOrderNotice
        orderId={id}
        awaitingProforma={invoicesLoaded && !invoices.some((inv) => inv.kind === 'invoice' || inv.kind === 'proforma')}
      />

      {/* Issue #1445 (DS-12) — the kit's record tabs: one tab in the tab order,
          ←/→/Home/End, every tab controlling the one panel. Payment is a tab
          only while something fills it (Z15), so it is left out, not disabled. */}
      <DetailSidebarLayout
        sidebar={
          sidebarShown ? (
            // Issue #1452 (UX audit DS-20) — what other modules say about the order, as
            // sections of one card at a sidebar's width; never a card in a card.
            <aside aria-label={tOrders('detail.sidebar.label')} className="mb-4 min-w-0 lg:col-start-2 lg:row-start-1">
              <Card>
                <CardContent className="space-y-(--section-gap)">
                  <AdminZone name="order.detail.sidebar" props={{ orderId: id }} chrome="section" />
                </CardContent>
              </Card>
            </aside>
          ) : null
        }
      >
        <RecordTabs
          className={cn('mb-4 overflow-hidden', sidebarShown && 'min-w-0 lg:col-start-1')}
          items={[
            { value: 'overview', label: t('orderDetail.tabs.overview'), icon: <ClipboardList /> },
            ...(paymentContributions.length > 0
              ? [{ value: 'payment' as const, label: t('orderDetail.tabs.payment'), icon: <CreditCard /> }]
              : []),
            ...(deliveryShown ? [{ value: 'delivery' as const, label: t('orderDetail.tabs.delivery'), icon: <Truck /> }] : []),
            // Issue #1545 (SALES-21) — the tab says how much it holds, so an order
            // with a conversation is told apart from one without before opening it.
            { value: 'comments', label: t('orderDetail.tabs.comments'), icon: <MessageSquare />, count: comments.length },
            // The contributed run goes after Comments, the screen's last tab (RT11), each with its
            // own label, count and module, which the kit draws as `data-module` (FR-006b).
            ...contributed.tabs.map((item) => ({
              value: item.id,
              label: item.label,
              module: item.module,
              count: item.count ?? 0,
              ...(item.countLabel === undefined ? {} : { countLabel: item.countLabel }),
            })),
          ]}
          value={tab}
          onValueChange={selectTab}
          idBase="order-detail"
          aria-label={tOrders('detail.tabs.label')}
          panelProps={{
            ...resource.busyProps,
            className: 'divide-y divide-border [&>*]:py-6 [&>*:first-child]:pt-0 [&>*:last-child]:pb-0',
          }}
        >
            {tab === 'overview' ? (
              <>
                {/* Issue #1545 (SALES-21) — the items and totals are what an order is
                    opened for, so they come first (Serial Position); the buyer's note
                    about them follows, then who and where, then the status controls. */}
                <Section title={t('orderDetail.sections.items')}>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>{t('orderDetail.columns.product')}</TableHead>
                        {compactLines ? null : (
                          <>
                            <TableHead>{t('orderDetail.columns.qty')}</TableHead>
                            <TableHead>{t('orderDetail.columns.unit')}</TableHead>
                            <TableHead>{t('orderDetail.columns.tax')}</TableHead>
                          </>
                        )}
                        <TableHead className="text-right">{t('orderDetail.columns.line')}</TableHead>
                      </TableRow>
                    </TableHeader>
                    {/* Feature 159 — with groups, one row group per section (FR-032); read-only (FR-063). */}
                    {orderLineSections(order, tOrders('lineGroups.otherItems')).map((section) => (
                      <TableBody key={section.key} aria-label={section.heading ?? undefined}>
                        {section.heading !== null ? (
                          <TableRow className="bg-muted/40 hover:bg-muted/40">
                            <TableHead colSpan={lineLabelSpan + 1} scope="colgroup" className="font-semibold text-foreground">
                              {section.heading}
                            </TableHead>
                          </TableRow>
                        ) : null}
                        {section.items.map((it) => (
                          <TableRow key={it.id}>
                            <TableCell>
                              <Link
                                to={`/catalog/products/${it.productId}`}
                                className="font-medium text-primary hover:underline"
                              >
                                {it.productSnapshot.name}
                              </Link>
                              <div className="font-mono text-xs text-muted-foreground">
                                {it.variantSnapshot?.sku ?? it.productSnapshot.sku}
                              </div>
                              {it.variantSnapshot ? <div className="text-xs">{it.variantSnapshot.label}</div> : null}
                              {it.variantSnapshot || it.variantCurrent === undefined ? null : (
                                <div className="text-xs text-muted-foreground">
                                  {it.variantCurrent ? tOrders('orderDetail.items.variantNow', it.variantCurrent) : tOrders('orderDetail.items.variantDeleted')}
                                </div>
                              )}
                              {compactLines ? (
                                <dl className="mt-1 space-y-0.5 text-xs">
                                  <div className="flex flex-wrap gap-x-2">
                                    <dt className="text-muted-foreground">{t('orderDetail.columns.qty')}</dt>
                                    <dd>{it.quantity}</dd>
                                  </div>
                                  <div className="flex flex-wrap gap-x-2">
                                    <dt className="text-muted-foreground">{t('orderDetail.columns.unit')}</dt>
                                    <dd className="tabular-nums">{formatMoney(it.unitPrice, order.currency, language, { unitPrice: true })}</dd>
                                  </div>
                                  <div className="flex flex-wrap gap-x-2">
                                    <dt className="text-muted-foreground">{t('orderDetail.columns.tax')}</dt>
                                    <dd>{formatPercent(it.taxRate, language)}</dd>
                                  </div>
                                </dl>
                              ) : null}
                            </TableCell>
                            {compactLines ? null : (
                              <>
                                <TableCell>{it.quantity}</TableCell>
                                <TableCell className="tabular-nums">
                                  {formatMoney(it.unitPrice, order.currency, language, { unitPrice: true })}
                                </TableCell>
                                <TableCell>{formatPercent(it.taxRate, language)}</TableCell>
                              </>
                            )}
                            <TableCell className="tabular-nums text-right">
                              {formatMoney(it.lineTotal, order.currency, language)}
                            </TableCell>
                          </TableRow>
                        ))}
                        {section.heading !== null ? (
                          <TableRow>
                            <TableCell colSpan={lineLabelSpan + 1}>
                              <OrderSectionSummary
                                text={sectionSummaryText(
                                  orderSectionTotals(
                                    section.items.map((it) => ({
                                      net: lineAmountHalfUp(it.unitPrice, it.quantity),
                                      taxRate: it.taxRate,
                                    })),
                                  ),
                                  order.currency,
                                )}
                              />
                            </TableCell>
                          </TableRow>
                        ) : null}
                      </TableBody>
                    ))}
                    <tfoot className="border-t [&_td]:p-2 [&_th]:p-2">
                      {orderTotalRows(order, t, language, {
                        discountSuffix: order.appliedPromotions?.length ? ` (${order.appliedPromotions.length})` : '',
                      }).map((row) => (
                        <tr key={row.key}>
                          <th
                            colSpan={lineLabelSpan}
                            className={cn('text-right', row.key === 'total' ? 'font-semibold' : 'font-medium text-muted-foreground')}
                          >
                            {row.label}
                          </th>
                          <td
                            className={cn(
                              'tabular-nums text-right',
                              row.key === 'total' && 'font-semibold',
                              row.key === 'discount' && 'text-ok',
                            )}
                          >
                            {formatMoney(row.amount, order.currency, language)}
                          </td>
                        </tr>
                      ))}
                      {order.amountDue && OWES.has(order.paymentStatus) ? <AmountDueRows amountDue={order.amountDue} currency={order.currency} labelSpan={lineLabelSpan} /> : null}
                    </tfoot>
                  </Table>
                </Section>

                {order.customerNote ? (
                  <Section title={t('orderDetail.sections.buyerNote')}>
                    <p className="text-sm">{order.customerNote}</p>
                  </Section>
                ) : null}

                {/* Issue #1545 (SALES-21) — who and where as one region: one section,
                    one two-column description list, instead of four cards of two
                    lines each (Common Region). */}
                <Section title={tOrders('detail.sections.parties')}>
                  <dl className="grid gap-x-6 gap-y-5 text-sm md:grid-cols-2">
                    <div className="space-y-1">
                      <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                        {t('orderDetail.sections.organization')}
                      </dt>
                      <dd className="space-y-1">
                        {order.organization ? (
                          <>
                            <p className="font-medium">{order.organization.name}</p>
                            {order.organization.legalName &&
                            order.organization.legalName !== order.organization.name ? (
                              <p className="text-muted-foreground">{order.organization.legalName}</p>
                            ) : null}
                            {order.organization.isPersonal ? (
                              <p className="text-muted-foreground">{t('orderDetail.org.individualCustomer')}</p>
                            ) : order.organization.taxId ? (
                              <p className="text-muted-foreground">
                                {t('orderDetail.org.taxId')}: <strong>{order.organization.taxId}</strong>
                              </p>
                            ) : null}
                            <p className="text-muted-foreground">
                              {t('orderDetail.org.vat')}:{' '}
                              {t(orderVatStatusKey(order.organization))}
                            </p>
                          </>
                        ) : (
                          <p className="text-muted-foreground">{t('orderDetail.org.unavailable')}</p>
                        )}
                      </dd>
                    </div>
                    <div className="space-y-1">
                      <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                        {t('orderDetail.sections.customer')}
                      </dt>
                      <dd className="space-y-1">
                        {order.customer ? (
                          <>
                            <p className="font-medium">
                              {`${order.customer.firstName} ${order.customer.lastName}`.trim() ||
                                order.customer.email}
                            </p>
                            <p className="text-muted-foreground">
                              <a className="underline underline-offset-2" href={`mailto:${order.customer.email}`}>
                                {order.customer.email}
                              </a>
                            </p>
                          </>
                        ) : (
                          <p className="text-muted-foreground">{t('orderDetail.customer.unavailable')}</p>
                        )}
                      </dd>
                    </div>
                    <div className="space-y-1">
                      <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                        {t('orderDetail.sections.delivery')}
                      </dt>
                      <dd className="space-y-2">
                        <p>
                          {order.deliveryAddress.recipientName ? (
                            <>
                              <strong>{order.deliveryAddress.recipientName}</strong>
                              <br />
                            </>
                          ) : null}
                          {order.deliveryAddress.street}
                          <br />
                          {order.deliveryAddress.postalCode} {order.deliveryAddress.city}
                          <br />
                          {order.deliveryAddress.country}
                        </p>
                        <p className="text-muted-foreground">
                          {t('orderDetail.deliveryVia')} <strong>{methodName(order.deliveryMethod, language)}</strong>
                        </p>
                      </dd>
                    </div>
                    <div className="space-y-1">
                      <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                        {t('orderDetail.sections.billing')}
                      </dt>
                      <dd className="space-y-2">
                        <p>
                          {order.billingAddress.companyName ? (
                            <>
                              <strong>{order.billingAddress.companyName}</strong>
                              <br />
                            </>
                          ) : null}
                          {order.billingAddress.taxId ? (
                            <>
                              {t('orderDetail.taxId')}: {order.billingAddress.taxId}
                              <br />
                            </>
                          ) : null}
                          {order.billingAddress.recipientName ? (
                            <>
                              {order.billingAddress.recipientName}
                              <br />
                            </>
                          ) : null}
                          {order.billingAddress.street}
                          <br />
                          {order.billingAddress.postalCode} {order.billingAddress.city}
                          <br />
                          {order.billingAddress.country}
                        </p>
                        <p className="text-muted-foreground">
                          {t('orderDetail.paidBy')} <strong>{methodName(order.paymentMethod, language)}</strong>
                        </p>
                        {/* `specs/182-related-payers/` FR-073 — the payer, as order data. */}
                        {order.payer ? (
                          <p>
                            <span>{tOrders('orderDetail.payer')}:</span>{' '}
                            <Link to={`/organizations/${order.payer.organizationId}`} className="font-medium underline underline-offset-2">
                              {order.payer.name}
                            </Link>{' '}
                            <span className="text-muted-foreground">{tOrders(`orderDetail.payerTerms.${order.payer.terms}`)}</span>
                          </p>
                        ) : null}
                      </dd>
                    </div>
                  </dl>
                </Section>

                <Section title={t('orderDetail.sections.status')}>
                  {order.amountDue || order.secondPayment ? (
                    <Overpayment
                      orderId={order.id}
                      amountDue={order.amountDue}
                      secondPayment={order.secondPayment}
                      currency={order.currency}
                      canWrite={canWrite}
                      confirm={confirm}
                      onChanged={async (done): Promise<void> => {
                        actionStatus.show(done, 'success');
                        await refresh();
                      }}
                    />
                  ) : null}
                  <div className="grid gap-4 md:grid-cols-2">
                    <StatusChangeControl
                      label={t('orderDetail.fields.orderStatus')}
                      dialogTitle={t('orderDetail.statusChange.orderTitle')}
                      current={order.status}
                      currentLabel={statusName(graph, order.status, language)}
                      badgeStyle={statusBadgeStyle(statusColor(graph, order.status))}
                      options={orderStatusTargets(graph, order.status).map((code) => ({
                        value: code,
                        label: statusName(graph, code, language),
                      }))}
                      onConfirm={handleStatus}
                      consequence={(): string => t('orderDetail.statusChange.orderConsequence')}
                      confirmDetails={(to) =>
                        to === 'cancelled' && order.stockOnCancel ? (
                          <CancelSentStockNote stockOnCancel={order.stockOnCancel} items={order.items} />
                        ) : null
                      }
                      errorMessage={(err): string =>
                        err instanceof ApiError ? err.envelope.error.message : t('orderDetail.errors.statusChange')
                      }
                      disabledReason={canWrite ? undefined : t('orderDetail.statusChange.noPermission')}
                    />
                    <StatusChangeControl
                      label={t('orderDetail.fields.paymentStatus')}
                      dialogTitle={t('orderDetail.statusChange.paymentTitle')}
                      current={order.paymentStatus}
                      currentLabel={t(paymentStatusLabelKey(order.paymentStatus))}
                      options={paymentStatusTargets(order.paymentStatus).map((code) => ({
                        value: code,
                        label: t(paymentStatusLabelKey(code)),
                      }))}
                      onConfirm={handlePaymentStatus}
                      consequence={(to): string => t(paymentStatusConsequenceKey(to))}
                      confirmDetails={(to) => 
                        to === 'refunded' ? (
                          <RefundMarkFigures orderId={order.id} />
                        ) : to === 'paid' ? (
                          <>
                            {order.amountDue ? <AmountDueBeforePaid amountDue={order.amountDue} total={order.total} currency={order.currency} /> : null}
                            {order.unmatchedPayments ? <UnmatchedPayments payments={order.unmatchedPayments} /> : null}
                          </>
                        ) : null
                      }
                      errorMessage={(err): string =>
                        err instanceof ApiError ? err.envelope.error.message : t('orderDetail.errors.paymentChange')
                      }
                      disabledReason={canWrite ? undefined : t('orderDetail.statusChange.noPermission')}
                    />
                    {canWrite && order.paymentStatus === 'refunded' ? (
                      <RefundMarkWithdrawal
                        orderId={order.id}
                        confirm={confirm}
                        onWithdrawn={async (): Promise<void> => {
                          actionStatus.show(tOrders('refundMark.withdraw.done'), 'success');
                          await refresh();
                        }}
                      />
                    ) : null}
                  </div>
                </Section>

                <OrderExternalReferences references={order.externalReferences} />

                {/* Feature 055 — operator-defined custom fields for this order. */}
                <CustomFieldValuesPanel
                  entityType="order"
                  values={order.customFieldValues ?? {}}
                  save={async (values): Promise<void> => {
                    await apiClient.patch(`/api/v1/admin/orders/${id}/custom-fields`, values);
                    await refresh();
                  }}
                />
              </>
            ) : null}

            {tab === 'payment' ? (
              <AdminZone name="order.detail.payment" props={{ orderId: id }} />
            ) : null}
            {tab === 'delivery' ? (
              <OrderShipmentsTab orderId={id} deliveryMethodCode={order.deliveryMethod.code} />
            ) : null}

            {tab === 'comments' ? (
              <Section title={t('orderDetail.sections.comments')}>
                {comments.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t('orderDetail.comments.empty')}</p>
                ) : (
                  // Rows divided by a rule, not a bordered box per comment: the tab
                  // card is the one region (Common Region, issue #1498).
                  <ul className="divide-y divide-border">
                    {comments.map((c) => (
                      <li key={c.id} className="py-3 text-sm first:pt-0 last:pb-0" data-testid="order-comment">
                        <div className="mb-1 flex items-center gap-2 text-xs text-muted-foreground">
                          <span>{formatDateTime(c.createdAt, language)}</span>
                          {c.systemNote ? (
                            <span>{tOrders('orderDetail.comments.systemAuthor')}</span>
                          ) : c.authorCustomerAccountId ? (
                            <span>{t('orderDetail.comments.byCustomer')}</span>
                          ) : (
                            <span>{t('orderDetail.comments.byStaff')}</span>
                          )}
                          {!c.isCustomerVisible ? (
                            <span className="rounded bg-muted px-1.5 py-0.5">
                              {t('orderDetail.comments.internal')}
                            </span>
                          ) : null}
                        </div>
                        {c.systemNote ? (
                          <SystemNoteBody
                            statusLabel={(code): string => statusName(graph, code, language)}
                            note={c.systemNote}
                            body={c.body}
                            language={language}
                            t={tOrders}
                          />
                        ) : (
                          <p>{c.body}</p>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                <div className="space-y-2 border-t pt-3">
                  {/* A visible label, not a placeholder or a developer id, names the box (#1475). */}
                  <FormField label={tOrders('detail.comments.label')}>
                    <Textarea
                      className="min-h-20"
                      value={commentBody}
                      onChange={(e): void => setCommentBody(e.target.value)}
                      placeholder={t('orderDetail.comments.placeholder')}
                    />
                  </FormField>
                  <div className="flex flex-wrap items-center gap-4">
                    <label className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={commentVisible}
                        onChange={(e): void => setCommentVisible(e.target.checked)}
                      />
                      {t('orderDetail.comments.customerVisible')}
                    </label>
                    <label className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={commentNotify}
                        onChange={(e): void => setCommentNotify(e.target.checked)}
                      />
                      {t('orderDetail.comments.notify')}
                    </label>
                    <Button
                      size="sm"
                      disabled={!commentBody.trim()}
                      onClick={(): void => void handleAddComment()}
                    >
                      {t('orderDetail.comments.add')}
                    </Button>
                  </div>
                </div>
              </Section>
            ) : null}

            {/* A contributed tab (spec 197 RT10 item 5): its panel, in the zone's error boundary,
                mounted only while it is open; `renderPanel` answers nothing for one of the
                screen's own tabs. It writes on its own, immediately. */}
            {contributed.renderPanel(tab)}
        </RecordTabs>
      </DetailSidebarLayout>

      {/* The panels other modules add to an order, below the tab panels so they
          are there whichever tab is open. No chrome around the zone: at page
          level each contribution is a card of its own (`chrome="card"`, issue
          #1437), and an empty zone renders nothing at all — the screen is then
          exactly the one above. */}
      <AdminZone name="order.detail.after" props={{ orderId: id }} chrome="card" />
    </>
  );
}

/**
 * The default export a route declaration's dynamic-import factory resolves
 * (feature 091, R6). The named export stays: it is the spelling this module's
 * own siblings and tests use.
 */
export default OrderDetail;

/**
 * Feature 159 — the items table's sections: with no group holding a line, one
 * section with no heading (the table as it was, FR-033); otherwise each group by
 * name, then the ungrouped lines under `otherItems`. Empty groups are never
 * shown read-only, and an order stores none (D2).
 */
function orderLineSections(
  order: OrderDetail,
  otherItems: string,
): Array<{ key: string; heading: string | null; items: OrderItem[] }> {
  const sections = arrangeLineGroups(order.itemGroups ?? [], order.items);
  if (!sections.some((section) => section.kind === 'group')) {
    return [{ key: 'all', heading: null, items: order.items }];
  }
  return sections.map((section) => ({
    key: section.group?.id ?? 'ungrouped',
    heading: section.group?.name ?? otherItems,
    items: [...section.lines],
  }));
}
