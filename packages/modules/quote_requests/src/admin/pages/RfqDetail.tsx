import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  CalendarClock,
  CalendarX,
  Check,
  EyeOff,
  ClipboardList,
  Copy,
  FileDown,
  FileText,
  History,
  Loader2,
  PencilLine,
  Plus,
  Send,
  Share2,
  Split,
  XCircle,
  CopyPlus,
} from 'lucide-react';
import type { AdminPrepareCustomerBasketResponse, QuoteRequest } from '@endora-commerce/contracts';
import {
  apiClient,
  ApiError,
  cn,
  formatDateTime,
  isDraftEqual,
  productVisibilityLineRefusalOf,
  readReturnTo,
  refusedLineKeys,
  useAuth,
  useDetailResource,
  useModulePresence,
  formatNumber,
} from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription, Badge, Button, Card, CardContent, DetailSkeleton, EditorSection, Input, Label, PageHeader, RecordTabs, Section, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Textarea, useInlineStatus, DecimalInput, focusInvalidDecimal } from '@endora-commerce/admin-kit/ui';
import {
  CustomFieldValuesPanel,
  DetailHeaderActions,
  DetailSidebarLayout,
  LineGroupsEditor,
  ModalDialog,
  NoFixedPriceMarker,
  ProductPicker,
  RowActionMenuItem,
  RowActionMenuSeparator,
  SplitLineDialog,
  StickyFormActions,
  canSplitLine,
  splitLineInto,
  useBreadcrumbTrail,
  useViewportTier,
  useConfirmDialog,
  useUnsavedChangesGuard,
} from '@endora-commerce/admin-kit/components';
import {
  ERROR_CODES,
  arrangeLineGroups,
  LINE_QUANTITY_MAX,
  QUOTE_VALIDITY_DAYS_MAX,
  lineAmountHalfUp,
  unitPriceDisplayText,
  type LineGroup,
} from '@endora-commerce/contracts';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { AdminZone, useAdminZone, useRecordTabZone } from '@endora-commerce/admin-kit/zones';
import {
  deadlineForDays,
  isValidityDaysInvalid,
  parseValidityDays,
  rfqValidity,
  unsharedValidityDaysPayload,
  validityDeadlineDays,
} from '../validity.js';
import {
  shareRefusalIsAlreadyShared,
  shareRefusalNeedsReread,
  shareRefusalOf,
  shareRefusalWantsPrices,
} from '../share-refusal.js';
import { useRfqNumberFormat, type RfqNumberFormat } from '../number-format.js';
import type { ReferenceAmount } from '../reference-difference.js';
import {
  DifferenceCell,
  ReferenceCell,
  ReferenceDifferenceCell,
  proposalOf,
  referencePriceOf,
  referenceViewOf,
  resolveCustomerPrices,
  useCurrentPrices,
  type CurrentPrices,
  type CustomerPriceAnswers,
  type CustomerPriceLine,
  type ReferenceView,
} from '../reference-view.js';
import { RfqHistory } from './RfqHistory.js';
import { PartiesCard } from '../components/PartiesCard.js';
import { rfqPageNotice, shareRefusalFromArrival, type ShownShareRefusal } from './rfq-page-notice.js';
import {
  SectionSummary,
  sectionTotals,
  useQuoteLineGroupLabels,
  useQuoteSplitLineLabels,
  useSectionSummaryText,
} from '../line-groups.js';
import { lineTaxRate, quoteTotals } from '../quote-totals.js';
import { rfqStatusLabels } from '../lib/labels.js';
import { activeRfqTab } from '../lib/rfq-detail-tabs.js';
import { QuoteRequestPdfDialog, type QuoteRequestPdfMode } from '../components/QuoteRequestPdfDialog.js';
import { baseQuoteShareSentence, shareConfirmMessage, shareCustomerName } from '../share-confirm.js';
import { BaseQuotePanel, type BaseQuoteChainFields } from '../components/BaseQuotePanel.js';
import { LineVariantDialog } from '../components/LineVariantDialog.js';

/**
 * Admin Quote Request detail (feature 008 / T043). Restructured to mirror the
 * Order detail view: a PageHeader (back + title + status badge) above a single
 * tabbed Card whose body is a set of titled Sections — Overview (status +
 * actions, organization, customer, line items), Modify (negotiation), and
 * History — omitting the Order-only payment/delivery/comments tabs that do not
 * apply to a Quote Request.
 *
 * The open tab is the address's `?tab=<id>`, and other modules add whole tabs
 * between Modify and History through the `quote_request.detail.tabs`
 * record-tab zone (`specs/197-universal-record-tabs/`, WP-7): the screen's own
 * tabs are `../lib/rfq-detail-tabs.ts`, and the screen names no contributor.
 */

type RfqStatus =
  | 'Created from admin'
  | 'Pending'
  | 'Canceled'
  | 'Approved'
  | 'Completed'
  | 'Expired'
  | 'Superseded';

/** The note that says why Approve, Convert and the PDF wait for the Modify draft (issue #1469). */
const DRAFT_NOTE_ID = 'rfq-modify-unsaved-note';

interface AdminRfqItem {
  id: string;
  productId: string;
  productName: string;
  productSlug: string | null;
  variantId?: string | null;
  variantLabel: string | null;
  /** Issue #3558 — the line names no variant that can be ordered; `false` on a closed quote. */
  needsVariant?: boolean;
  quantity: number;
  desiredUnitPrice: number | null;
  agreedUnitPrice: number | null;
  lineNote: string | null;
  lineCurrency: string;
  discountPercent: number | null;
  taxRate?: number;
  /**
   * Feature 146 — the reference unit price stored when the line was created
   * ("price at request"); `null` = none stored, so the screen asks for the
   * customer's current price instead (FR-006).
   */
  referencePrice?: { amount: number; currency: string; capturedAt: string } | null;
  /** Feature 146 — the customer's proposal, surviving admin revisions (FR-002). */
  customerProposedUnitPrice?: number | null;
  packagingUnitName?: string | null;
  packagingUnitBaseQuantity?: number | null;
  /**
   * Feature 155 (FR-030) — set by the admin read when the line is below its
   * product's current minimum; `null`/absent when it is fine. Informs only.
   */
  minimumWarning?: MinimumWarning | null;
  /** Feature 159 — the line's group (`itemGroups[].id`), `null` = ungrouped. */
  groupId?: string | null;
  /** Feature 159 — order within the line's section. */
  position?: number;
  /**
   * `specs/202-product-visibility-rules/` (FR-043) — admin replies only, for an administrator
   * restricted to a visibility category: the line's product (or variant) is visible to them only
   * through a "≥ 0" condition met at price 0. The product fact, whatever the agreed price; the
   * screen shows the marker only while the line has no agreed price above 0 (Q3).
   */
  noFixedPrice?: true;
}

/** Whether Modify's save sends this line in `items`: it names a product and a quantity above 0. */
function sendsLine(l: { productId: string; quantity: string }): boolean {
  return l.productId.trim().length > 0 && Number(l.quantity) > 0;
}

/** `specs/202-product-visibility-rules/` Q3 — a marked line with no agreed price above 0. */
function showsNoFixedPrice(marked: boolean, agreed: number | null): boolean {
  return marked && !(agreed !== null && agreed > 0);
}

/**
 * Q3 under Modify for a kept or split line. The field opens with the agreed price or, without one,
 * the customer's desired price (or their current price), and neither of the latter is agreed: the
 * stored agreed price decides until the operator edits the field (its text differs from the one
 * the card opened with), and from then on the typed price does.
 */
function showsNoFixedPriceOnStoredLine(
  marked: boolean,
  storedAgreed: number | null,
  edited: boolean,
  typedAgreed: number | null,
): boolean {
  return showsNoFixedPrice(marked, edited ? typedAgreed : storedAgreed);
}

interface MinimumWarning {
  kind: 'pieces' | 'packaging_unit';
  minimum: number;
  packagingUnitName?: string;
}

interface AdminRfqEvent {
  id: string;
  eventType: string;
  actorAdminUserId: string | null;
  actorCustomerAccountId: string | null;
  actorRoleLabel: string | null;
  payload: Record<string, unknown>;
  createdAt: string;
}

interface RfqOrganization {
  id: string;
  name: string;
  legalName: string | null;
  /** `null` for a personal Organization, whose tax id is a placeholder (#767). */
  taxId: string | null;
  isPersonal?: boolean;
  vatStatus: string;
}
/** A private person is charged VAT but is no VAT payer, so their status has a label of its own. */
function rfqVatStatusKey(organization: RfqOrganization): string {
  const personal = organization.isPersonal && organization.vatStatus === 'vat_payer';
  return `rfq.detail.vatStatus.${organization.vatStatus}${personal ? '_personal' : ''}`;
}
interface RfqCustomer {
  id: string;
  firstName: string | null;
  lastName: string | null;
  email: string;
}

interface AdminRfqDetail {
  id: string;
  /** Customer-facing business ID (feature: quote-request businessId). */
  businessId?: string;
  organizationId: string;
  customerAccountId: string;
  /** Feature 146 — the channel the request was raised on; `null` = system default. */
  salesChannelId?: string | null;
  organization?: RfqOrganization | null;
  customer?: RfqCustomer | null;
  createdByAdminUserId: string | null;
  assignedAdminUserId: string | null;
  status: RfqStatus;
  awaitingCustomerRevisionAcceptance: boolean;
  currentRevisionNumber: number;
  headerNote: string | null;
  cancellationReason: string | null;
  customFieldValues?: Record<string, unknown>;
  /** Feature 159 — every group, empty ones included, in order. */
  itemGroups?: LineGroup[];
  /** In display order. */
  items: AdminRfqItem[];
  events: AdminRfqEvent[];
  submittedAt: string | null;
  approvedAt: string | null;
  canceledAt: string | null;
  completedAt: string | null;
  expiredAt: string | null;
  expiresAt: string | null;
  convertedOrderId: string | null;
  /**
   * `specs/192-quote-request-draft-share/` — admin replies only. `false` while an
   * operator's quote is not shared with its customer yet; absent on replies that
   * predate the feature, which read as shared (FR-002).
   */
  sharedWithCustomer?: QuoteRequest['sharedWithCustomer'];
  sharedAt?: QuoteRequest['sharedAt'];
  /** The days applied when the quote is shared; `null` = no deadline. Unshared quotes only. */
  shareValidityDays?: QuoteRequest['shareValidityDays'];
  /** Flat VAT rate (fraction) applied to this quote's net prices. */
  taxRate?: number;
  /** Issue #3166 — how to read the rate; absent on an older backend. */
  taxRateStatus?: QuoteRequest['taxRateStatus'];
  /** `specs/199-quote-request-parties/` (FR-020) — the document currency; absent on older replies. */
  currency?: QuoteRequest['currency'];
  /** `specs/199-quote-request-parties/` — payer, branch and contact; absent on older replies. */
  parties?: QuoteRequest['parties'];
  /** `specs/219-quote-base-document/` (admin-api §5) — the quote's base-document chain. */
  baseQuote?: BaseQuoteChainFields['baseQuote'];
  baseQuoteOutOfReach?: boolean;
  baseQuoteOnShare?: BaseQuoteChainFields['baseQuoteOnShare'];
  derivedQuotes?: BaseQuoteChainFields['derivedQuotes'];
  derivedQuotesOutOfReach?: boolean;
  createdAt: string;
  updatedAt: string;
  version: number;
}

// `specs/219-quote-base-document/` (FR-057) — a Superseded quote is final: no transition is offered.
const TERMINAL: RfqStatus[] = ['Approved', 'Completed', 'Canceled', 'Expired', 'Superseded'];

/**
 * The statuses on which the operator's validity deadline still decides
 * something: the two the customer can still accept a revision from, and the
 * one they can still convert to an order. On a Canceled, Completed or
 * (worker-)Expired request the deadline decides nothing, so saying it lapsed
 * would be crying wolf over a record that is closed for another reason.
 */
const VALIDITY_MATTERS_ON: RfqStatus[] = ['Pending', 'Created from admin', 'Approved'];

const STATUS_VARIANT: Record<
  RfqStatus,
  'default' | 'secondary' | 'success' | 'warning' | 'destructive'
> = {
  'Created from admin': 'warning',
  Pending: 'warning',
  Approved: 'success',
  Completed: 'default',
  Canceled: 'destructive',
  Expired: 'secondary',
  Superseded: 'secondary',
};

/** What a line says between its product and its amount, in the columns' order. */
const LINE_FACTS = [
  'rfq.detail.column.qty',
  'rfq.detail.reference.column.reference',
  'rfq.detail.reference.column.proposed',
  'rfq.detail.reference.column.difference',
  'rfq.detail.column.agreed',
] as const;

export function RfqDetail(): ReactNode {
  const { language, tPlural } = useTranslationContext();
  const t = useTranslation('core');
  const { confirm, confirmDialog } = useConfirmDialog();
  const format = useRfqNumberFormat();
  // On a phone the columns beside the product stand under it as a list, so that
  // the line's amount is on the screen (issue #3882).
  const compactLines = useViewportTier() === 'mobile';
  const lineLabelSpan = compactLines ? 1 : 1 + LINE_FACTS.length;
  const { id } = useParams<{ id: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const returnTo = readReturnTo(searchParams);
  const location = useLocation();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  /** Bumped to move the focus to the page alert once it shows (`specs/219-quote-base-document/`). */
  const [focusAlert, setFocusAlert] = useState(0);
  /** Issue #3558 — the line whose variant is being set. */
  const [variantLine, setVariantLine] = useState<{ id: string; productName: string } | null>(null);
  const pageAlertRef = useRef<HTMLDivElement | null>(null);
  const titleRef = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    if (focusAlert > 0) pageAlertRef.current?.focus();
  }, [focusAlert]);
  /**
   * `specs/192-quote-request-draft-share/` — the last refused share, in the
   * `error` place above the tabs: its sentence and, for unpriced lines, which
   * ones. *Create and share* hands one over through navigation state when the
   * quote was created but its share was refused (FR-020); it is read once.
   */
  const [shareRefusal, setShareRefusal] = useState<ShownShareRefusal | null>(() => shareRefusalFromArrival(location.state));
  useEffect(() => {
    if (shareRefusalFromArrival(location.state) === null) return;
    // Said once: a reload or a way back to this entry does not repeat it.
    navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
  }, [location.pathname, location.search, location.state, navigate]);
  /**
   * Issue #1499 (SALES-17, DEC-12 a) — an action's result is said beside the
   * control that caused it, in a region mounted empty from the first render:
   * the header's actions for Approve, Cancel, the basket, the PDFs and the
   * copied number, and the Modify save bar for a stored revision.
   */
  const actionStatus = useInlineStatus();
  const [modifySaved, setModifySaved] = useState<string | null>(null);
  const clearModifySaved = useCallback((): void => setModifySaved(null), []);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelOpen, setCancelOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  /**
   * A share is asked before `busy` is set (the question is not the
   * work, so no spinner while it is open); this guard holds from the first click,
   * so a second click before the dialog renders asks nothing twice.
   */
  const shareStarted = useRef(false);
  /**
   * `specs/197-universal-record-tabs/` WP-7 (RT12, FR-013) — the tab the
   * address asks for. Which tab that opens is decided once the request is read
   * (`activeRfqTab`): Modify only while the request can be modified, a
   * contributed tab only while it is drawn, anything else Overview, with the
   * address left as it is.
   */
  const requestedTab = searchParams.get('tab');
  /**
   * Issue #3238 — a role reading the quote through `rfqs:read` alone is offered no
   * write: no status step, no menu of actions, no Modify tab, no party change, no
   * base-quote choice and no custom-field edit. Every one is refused by the server
   * without `rfqs:handle`.
   */
  const { hasPermission } = useAuth();
  const canHandle = hasPermission('rfqs:handle');
  /**
   * Issue #1469 — the Modify card mounts the first time its tab is asked for (not
   * with the page: it asks for the customer's prices on open) and then stays
   * mounted, hidden, so its draft survives a switch to another tab — one of the
   * screen's own or a contributed one. Set while rendering, so `?tab=modify`
   * mounts it on first paint.
   */
  const [modifyOpened, setModifyOpened] = useState(requestedTab === 'modify' && canHandle);
  if (requestedTab === 'modify' && canHandle && !modifyOpened) setModifyOpened(true);
  // Selecting a tab replaces the history entry and keeps every other query
  // parameter (`returnTo`) and the navigation state (RT12).
  const setTab = useCallback(
    (next: string): void => {
      setSearchParams(
        (prev) => {
          const sp = new URLSearchParams(prev);
          sp.set('tab', next);
          return sp;
        },
        { replace: true, state: location.state },
      );
    },
    [setSearchParams, location.state],
  );
  // Feature 153 — the quote PDF dialog (download or send) and its outcome line.
  const tPdf = useTranslation('quote_requests');
  // Issue #1452 (UX audit DS-20) — the sidebar column is drawn only while something fills
  // it: with every contributor off, or refused, the screen is the single column it was.
  const sidebarShown = useAdminZone('quote_request.detail.sidebar', { quoteRequestId: id ?? '' }).length > 0 && id !== undefined;
  // `specs/197-universal-record-tabs/` WP-7 (RT10 – RT12): the tabs other modules add, between
  // Modify and History. The kit has already applied both presence axes and the permission, and
  // reserves the screen's own ids from the zone's declaration.
  const tabZoneProps = useMemo(() => ({ quoteRequestId: id ?? '' }), [id]);
  const contributed = useRecordTabZone('quote_request.detail.tabs', tabZoneProps, {
    fallback: (
      <p role="status" className="text-sm text-muted-foreground">
        {t('common.state.loading')}
      </p>
    ),
  });
  // Feature 159 — the Overview's section headings and summaries.
  const summaryText = useSectionSummaryText();
  const { isPresent } = useModulePresence();
  const [pdfMode, setPdfMode] = useState<QuoteRequestPdfMode | null>(null);
  const [historyNonce, setHistoryNonce] = useState(0);
  // Bumped when the operator takes the "set a new deadline" shortcut out of the
  // lapsed banner, so the Modify tab opens with the deadline field focused
  // rather than at the top of a form the operator then has to scan.
  const [validityFocusNonce, setValidityFocusNonce] = useState(0);
  /**
   * Issue #1469 (UX audit SALES-03) — the Modify tab's draft. The card stays
   * mounted (hidden) across tab switches so the draft survives them; it tells
   * this screen whether it holds unsaved changes and hands over its save, so a
   * navigation away asks Save / Discard / Stay and the header's actions that
   * act on the *stored* revision wait until the draft is saved or discarded.
   * A new epoch remounts the card from the stored request (after its own save,
   * or a Discard).
   */
  const [modifyDirty, setModifyDirty] = useState(false);
  const [modifyEpoch, setModifyEpoch] = useState(0);
  const modifySaveRef = useRef<(() => Promise<boolean>) | null>(null);

  // Issue #1447 (DS-14, SALES-06) — a skeleton on the first load only. Approve,
  // Cancel, a Modify save and a custom-field save re-read with the request still
  // on screen and its tab open, marked `aria-busy`.
  const resource = useDetailResource<AdminRfqDetail>(id ?? '', async () => {
    if (!id) return null;
    try {
      const res = await apiClient.get<{ data: AdminRfqDetail }>(
        `/api/v1/admin/quote-requests/${id}`,
      );
      return res.data;
    } catch (err) {
      // An unknown id and an out-of-scope request both answer 404 (feature
      // 146, C1); either is "not found" here, in the operator's language.
      if (err instanceof ApiError && err.status === 404) return null;
      throw err;
    }
  });
  const rfq = resource.data;
  // The breadcrumb names the quote request as the page title does ("…" until it has loaded).
  useBreadcrumbTrail([{ label: rfq === null ? '' : t('rfq.detail.title', { id: rfq.businessId ?? rfq.id.slice(0, 8) }) }]);
  const reread = resource.refresh;
  // `specs/192-quote-request-draft-share/` — once the quote is shared, however the
  // screen learns it (its own share, a re-read), the Modify card starts again from
  // the stored quote: its days field meant "days from sharing" and must not be
  // saved as a new deadline on a quote the customer now sees.
  //
  // Issue #943 — only a change the screen saw happen: the first state read, the quote loading,
  // is where the card starts, not a reset. It used to count as one — `null` (nothing loaded)
  // differed from "not shared yet" — so a quote not shared yet remounted the card as it loaded,
  // and the card opened on `?tab=modify` sent every request it makes on opening twice.
  const unsharedNow = rfq === null ? null : rfq.sharedWithCustomer === false;
  const unsharedBefore = useRef<boolean | null>(unsharedNow);
  useEffect(() => {
    if (unsharedNow === null || unsharedBefore.current === unsharedNow) return;
    const known = unsharedBefore.current !== null;
    unsharedBefore.current = unsharedNow;
    if (!known) return;
    setModifyDirty(false);
    setModifyEpoch((n) => n + 1);
  }, [unsharedNow]);
  // A re-read clears the previous action's error, as the old full reload did.
  const refresh = useCallback(async (): Promise<void> => {
    setError(null);
    setShareRefusal(null);
    await reread();
  }, [reread]);
  const loadError =
    resource.error === null
      ? null
      : resource.error instanceof ApiError
        ? resource.error.envelope.error.message
        : t('rfq.detail.error.load');

  // Feature 146 (FR-006) — the customer's current price for every line with no
  // stored reference, read by both Overview and Modify.
  const currentPrices = useCurrentPrices(rfq);


  // Issue #1497 (SALES-12) — confirmed first: approving locks the agreed prices
  // and notifies the customer, and it is not undone from this screen.
  const approve = async (): Promise<void> => {
    if (!rfq) return;
    const ok = await confirm({
      title: t('rfq.detail.approveConfirm.title', { id: rfq.businessId ?? rfq.id.slice(0, 8) }),
      message: t('rfq.detail.approveConfirm.message'),
      confirmLabel: t('rfq.detail.approve'),
    });
    if (!ok) return;
    setBusy(true);
    setError(null);
    actionStatus.clear();
    try {
      await apiClient.post(
        `/api/v1/admin/quote-requests/${rfq.id}/approve`,
        {},
        { headers: { 'If-Match': `"${rfq.version}"` } },
      );
      actionStatus.show(t('rfq.detail.info.approved'));
      await refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.envelope.error.message : t('rfq.detail.error.approve'));
    } finally {
      setBusy(false);
    }
  };

  const cancel = async (): Promise<void> => {
    if (!rfq) return;
    setBusy(true);
    setError(null);
    actionStatus.clear();
    try {
      const body = cancelReason.trim().length > 0 ? { reason: cancelReason.trim() } : {};
      await apiClient.post(
        `/api/v1/admin/quote-requests/${rfq.id}/cancel`,
        body,
        { headers: { 'If-Match': `"${rfq.version}"` } },
      );
      actionStatus.show(t('rfq.detail.info.canceled'));
      setCancelReason('');
      setCancelOpen(false);
      await refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.envelope.error.message : t('rfq.detail.error.cancel'));
    } finally {
      setBusy(false);
    }
  };

  // Issue #170 — the operator's conversion prepares the basket of the customer
  // who owns the request, through the admin route. It used to post to the
  // storefront's `convert-to-order`, which is customer-only: an administrator's
  // session got a 401, which signs the operator out. Confirmed first, because
  // it replaces what that customer's basket holds.
  const convert = async (): Promise<void> => {
    if (!rfq) return;
    const ok = await confirm({
      title: t('rfq.detail.convert.title'),
      message: t('rfq.detail.convert.confirm'),
      confirmLabel: t('rfq.detail.convert.placeOrder'),
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    setError(null);
    actionStatus.clear();
    try {
      const res = await apiClient.post<{ data: AdminPrepareCustomerBasketResponse }>(
        `/api/v1/admin/quote-requests/${rfq.id}/prepare-customer-basket`,
        {},
      );
      // `specs/205-quote-conversion-line-consolidation/` — fewer basket lines than quote lines:
      // matching lines were merged, and the operator is told so.
      const merged = res.data.itemCount < rfq.items.length;
      actionStatus.show(
        t(merged ? 'rfq.detail.convert.successMerged' : 'rfq.detail.convert.success', { count: res.data.itemCount }),
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.envelope.error.message : t('rfq.detail.convert.error'));
    } finally {
      setBusy(false);
    }
  };

  // `specs/192-quote-request-draft-share/` (US2) — the one action that shows the
  // quote to its customer and tells them. Asked first, because it cannot be
  // undone (FR-025): the question names who is told and the validity written.
  const share = async (): Promise<void> => {
    if (!rfq || shareStarted.current) return;
    shareStarted.current = true;
    try {
      await shareAsked(rfq);
    } finally {
      shareStarted.current = false;
    }
  };
  const shareAsked = async (rfq: AdminRfqDetail, acceptedMeanwhile = false): Promise<void> => {
    // `specs/219-quote-base-document/` (FR-053, FR-055) — what the share does to the base, said in
    // the question; nothing about a base out of reach.
    const baseSentence = baseQuoteShareSentence(tPdf, (status) => rfqStatusLabels.label(t, status as RfqStatus), {
      baseQuote: rfq.baseQuote,
      choice: rfq.baseQuoteOnShare,
    });
    const ok = await confirm({
      title: tPdf('share.confirm.title', { id: rfq.businessId ?? rfq.id.slice(0, 8) }),
      // `specs/219-quote-base-document/` — what happens to the base, in a paragraph of its own.
      message: (
        <>
          <p>
            {shareConfirmMessage(tPdf, (key, count, params) => tPlural('quote_requests', key, count, params), {
          customer: shareCustomerName(tPdf, rfq.customer),
          days: rfq.shareValidityDays ?? null,
          now: new Date(),
          language,
        })}
          </p>
          {/* Review round 4: asked again because the customer accepted the base meanwhile — said first. */}
          {acceptedMeanwhile && rfq.baseQuote ? (
            <p className="mt-2 font-medium">{tPdf('base.share.acceptedMeanwhile', { id: rfq.baseQuote.businessId })}</p>
          ) : null}
          {baseSentence !== null ? <p className="mt-2">{baseSentence}</p> : null}
        </>
      ),
      confirmLabel: tPdf('share.action'),
    });
    if (!ok) return;
    setBusy(true);
    setError(null);
    setShareRefusal(null);
    actionStatus.clear();
    try {
      await apiClient.post(
        `/api/v1/admin/quote-requests/${rfq.id}/share`,
        // The base's status as the question showed it (FR-055); none for a base out of reach.
        rfq.baseQuote ? { confirmedBaseQuoteStatus: rfq.baseQuote.status } : {},
        { headers: { 'If-Match': `"${rfq.version}"` } },
      );
      actionStatus.show(tPdf('share.success'));
      setHistoryNonce((n) => n + 1);
      await refresh();
      titleRef.current?.focus();
    } catch (err) {
      const refusal = shareRefusalOf(err);
      if (refusal === null) {
        // No envelope to show: the operator gets a sentence, the console the whole failure.
        console.error('[quote_requests] share failed without an API refusal', { quoteRequestId: rfq.id, error: err });
        setError(tPdf('share.error'));
        return;
      }
      if (refusal.code === ERROR_CODES.RFQ_BASE_QUOTE_ACCEPTED) {
        // Nothing was shared: read the quote again and ask again, now with the base accepted and
        // saying so. A re-read that fails says the server's refusal instead, in the page alert.
        let fresh: AdminRfqDetail;
        try {
          fresh = (await apiClient.get<{ data: AdminRfqDetail }>(`/api/v1/admin/quote-requests/${rfq.id}`)).data;
        } catch (readError) {
          console.error('[quote_requests] re-read after RFQ_BASE_QUOTE_ACCEPTED failed', { quoteRequestId: rfq.id, error: readError });
          setShareRefusal(refusal);
          setFocusAlert((n) => n + 1);
          return;
        }
        await refresh();
        setBusy(false);
        await shareAsked(fresh, true);
        return;
      }
      if (shareRefusalNeedsReread(refusal)) {
        // The screen catches up with the server before it says anything.
        if (shareRefusalIsAlreadyShared(refusal)) setHistoryNonce((n) => n + 1);
        await refresh();
      }
      if (shareRefusalIsAlreadyShared(refusal)) {
        // Somebody else shared it meanwhile: what the operator wanted is done,
        // so it is news, not an error.
        actionStatus.show(refusal.message, 'info');
      } else {
        setShareRefusal(refusal);
        // `specs/219-quote-base-document/` (ui.md §2) — after a conflict the focus goes to the message.
        if (refusal.code === ERROR_CODES.VERSION_CONFLICT) setFocusAlert((n) => n + 1);
      }
    } finally {
      setBusy(false);
    }
  };

  /** `specs/219-quote-base-document/` — a refused choice save, said in the page alert with the focus. */
  const choiceRefused = async (message: string, reread: boolean): Promise<void> => {
    if (reread) await refresh();
    setError(message);
    setFocusAlert((n) => n + 1);
  };

  const copyId = useCallback(async (): Promise<void> => {
    if (!rfq) return;
    const ref = rfq.businessId ?? rfq.id;
    try {
      await navigator.clipboard.writeText(ref);
      actionStatus.show(t('rfq.detail.copied', { id: ref }), 'info');
    } catch {
      actionStatus.show(t('rfq.detail.copyError'), 'error');
    }
  }, [rfq, t, actionStatus]);

  const draftOpen = modifyDirty && rfq !== null && !TERMINAL.includes(rfq.status);
  const unsavedGuard = useUnsavedChangesGuard({
    dirty: draftOpen,
    onSave: async () => (await modifySaveRef.current?.()) ?? false,
    onDiscard: () => {
      setModifyDirty(false);
      setModifyEpoch((n) => n + 1);
    },
    message: t('rfq.detail.modify.unsaved.body'),
  });

  if (resource.initialLoading) return <DetailSkeleton label={t('rfq.detail.loading')} />;

  if (!rfq)
    return (
      <Alert variant="destructive">
        <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
          {loadError ?? t('rfq.detail.notFound')}
          {loadError !== null ? (
            <Button variant="outline" size="sm" onClick={(): void => void refresh()}>
              {t('common.action.retry')}
            </Button>
          ) : null}
        </AlertDescription>
      </Alert>
    );

  const displayId = rfq.businessId ?? rfq.id.slice(0, 8);
  const isTerminal = TERMINAL.includes(rfq.status);
  /** Modify is drawn while the request can still change and the reader may change it. */
  const modifyDrawn = !isTerminal && canHandle;
  // `specs/199-quote-request-parties/` (FR-020) — the quote's own currency; a reply that
  // predates it falls back to the first line's, as before.
  const currency = rfq.currency ?? rfq.items[0]?.lineCurrency ?? 'PLN';
  // Quote prices are net; surface VAT + gross so the total matches the order
  // it converts into. The rates are resolved server-side: the buyer's present
  // one, or the order's own once the quote became one (issue #3166).
  // Exact decimal arithmetic (issue #417): the VAT per rate, half-up.
  const totals = quoteTotals(rfq.items, rfq);
  const total = totals?.net ?? null;
  const vatRows = totals?.vatRows ?? [];
  const grossTotal = totals?.gross ?? null;

  // The operator's validity deadline, read once per render against the same
  // clock every branch below uses.
  const validity = rfqValidity(rfq.expiresAt, new Date());
  const validityLapsed = validity.kind === 'lapsed' && VALIDITY_MATTERS_ON.includes(rfq.status);
  // `modify` is the only operation that writes `expiresAt`, and it refuses any
  // status but these two — so on an Approved request the deadline can no
  // longer be moved at all, and the banner says so instead of pointing at a
  // tab that is not rendered.
  const validityReDatable = rfq.status === 'Pending' || rfq.status === 'Created from admin';
  // An own tab the screen draws, or a contributed one drawn now; anything else opens Overview
  // and the address is left alone (RT12, FR-014).
  // Modify not drawn for a read-only role opens Overview, as on a closed request.
  const tab = activeRfqTab(requestedTab, { terminal: !modifyDrawn, contributed: contributed.tabs.map((item) => item.id) });
  const ownTabBody = tab === 'overview' || tab === 'history';
  // `specs/192-quote-request-draft-share/` — strictly `false`: a reply without the
  // key (one that predates the feature) is a quote the customer already sees.
  const unshared = rfq.sharedWithCustomer === false;
  // A closed quote has nothing left to share: it stays *Not shared* (a fact,
  // as in the list), but nothing on it speaks of a share still to come.
  const shareAhead = unshared && !isTerminal;
  const shareDays = validityDeadlineDays(rfq.shareValidityDays);

  const openValidityEditor = (): void => {
    setTab('modify');
    setValidityFocusNonce((n) => n + 1);
  };

  // Issue #1499 (SALES-17) — at most one banner above the tabs, by priority.
  const pageNotice = rfqPageNotice({
    error: (error ?? loadError) !== null || shareRefusal !== null,
    validityLapsed,
    draftOpen,
    onModifyTab: tab === 'modify',
  });

  // Action buttons live in the PageHeader's top-right slot — mirroring the
  // Order detail view — rather than in an in-body status row. Issue #1497
  // (SALES-12): one primary per view (`DetailHeaderActions`). The next step of
  // the status is the one filled button — Approve on a Pending request, Prepare
  // the customer's basket on an Approved one — and every other status has none
  // (Von Restorff). The PDFs and Cancel are the long tail, in "More", Cancel
  // last and set apart from the rest (Hick; Fitts: distance, not proximity).
  //
  // Approve and Prepare basket are disabled past the deadline, because both can
  // now only answer 410: convert-to-order is refused outright, and approving
  // moves a lapsed request into `Approved`, which `modify` refuses — so the
  // deadline could never be moved afterwards and the quote would be unusable by
  // either party. The banner below carries the reason and the remedy; a
  // disabled button cannot.
  //
  // While the Modify draft is unsaved, Approve, Convert and the PDF would act on
  // the stored revision, not on what the operator sees: they wait, and say why.
  const variantsMissing = rfq.items.filter((line) => line.needsVariant === true).length;
  const draftBlocked = draftOpen
    ? { 'aria-describedby': DRAFT_NOTE_ID, title: t('rfq.detail.modify.unsaved.blocked') }
    : {};
  const busyMarker = busy ? { 'aria-busy': true } : {};
  let primaryAction: ReactNode = null;
  if (canHandle && rfq.status === 'Pending') {
    primaryAction = (
      <Button
        onClick={(): void => void approve()}
        disabled={busy || validityLapsed || draftOpen}
        {...busyMarker}
        {...draftBlocked}
      >
        {busy ? <Loader2 aria-hidden="true" className="motion-safe:animate-spin" /> : <Check aria-hidden="true" />}
        {t('rfq.detail.approve')}
      </Button>
    );
  }
  // `specs/192-quote-request-draft-share/` (US2) — the next step of a quote not
  // shared yet is sharing it. Like Approve, it waits for an unsaved Modify draft:
  // it would share the stored lines, not the ones on screen.
  if (canHandle && unshared && rfq.status === 'Created from admin') {
    primaryAction = (
      <Button onClick={(): void => void share()} disabled={busy || draftOpen} {...busyMarker} {...draftBlocked}>
        {busy ? <Loader2 aria-hidden="true" className="motion-safe:animate-spin" /> : <Share2 aria-hidden="true" />}
        {tPdf('share.action')}
      </Button>
    );
  }
  // Follow-up to #2291 — a basket belongs to a member of the quote's branch
  // (`specs/199-quote-request-parties/` FR-009b): for a head-office contact, or
  // one who left the tree, the backend can only answer 409
  // `head_office_contact_basket`. As on the storefront, the step is not offered;
  // the parties card is where the contact is handed over to a branch account.
  // An older reply without parties keeps the step.
  // Issue #3309 — whose VAT the totals show: `payerShown` of the backend's `quote-vat.ts`.
  const vatIsPayers =
    rfq.parties?.payer != null &&
    rfq.parties.payer.organizationId !== rfq.parties.branch.organizationId &&
    (unshared || rfq.parties.payerFixedAt !== null);
  const contactTakesBasket = rfq.parties === undefined || rfq.parties.contact.role === 'branch';
  if (canHandle && rfq.status === 'Approved' && contactTakesBasket) {
    primaryAction = (
      <Button
        onClick={(): void => void convert()}
        disabled={busy || validityLapsed || draftOpen}
        {...busyMarker}
        {...draftBlocked}
      >
        {busy ? <Loader2 aria-hidden="true" className="motion-safe:animate-spin" /> : <FileText aria-hidden="true" />}
        {t('rfq.detail.convert.placeOrder')}
      </Button>
    );
  }
  // Feature 153 — every state of the quote (owner answer Q3); only while the
  // document templates facility is present (FR-060), and the send only while
  // the transactional e-mails are too (FR-099).
  // The PDF stays behind `rfqs:handle` on the server: it may remember the template it was asked for.
  const pdfPresent = canHandle && isPresent('document_templates');
  // Not while the quote is unshared (FR-007): the customer may not receive what
  // their account does not show yet. Preview and download stay.
  const pdfSendPresent = pdfPresent && isPresent('transactional_emails') && !unshared;
  const draftBlockedTitle = draftOpen ? t('rfq.detail.modify.unsaved.blocked') : undefined;
  const headerActions = (
    <DetailHeaderActions primary={primaryAction} moreDisabled={busy} status={actionStatus.props}>
      {/* `specs/219-quote-base-document/` (FR-001; ui.md §1) — first in More, in every status, so More
          is never empty and never starts with a separator. An open Modify draft does not hold it back:
          leaving asks Save / Discard / Stay. Without `rfqs:handle` nothing in More is offered, so the
          menu is not drawn at all (issue #3238). */}
      {canHandle ? (
        <RowActionMenuItem
          onSelect={(): void => {
            void navigate(`/quote-requests/new?baseQuoteId=${rfq.id}`);
          }}
        >
          <CopyPlus aria-hidden="true" />
          {tPdf('base.action')}
        </RowActionMenuItem>
      ) : null}
      {pdfPresent ? <RowActionMenuSeparator /> : null}
      {pdfPresent ? (
        <RowActionMenuItem onSelect={(): void => setPdfMode('download')} disabled={draftOpen} title={draftBlockedTitle}>
          <FileDown aria-hidden="true" />
          {tPdf('pdf.export')}
        </RowActionMenuItem>
      ) : null}
      {pdfSendPresent ? (
        <RowActionMenuItem onSelect={(): void => setPdfMode('send')} disabled={draftOpen} title={draftBlockedTitle}>
          <Send aria-hidden="true" />
          {tPdf('pdf.send')}
        </RowActionMenuItem>
      ) : null}
      {canHandle && !isTerminal ? <RowActionMenuSeparator /> : null}
      {canHandle && !isTerminal ? (
        <RowActionMenuItem
          destructive
          onSelect={(): void => {
            setError(null);
            setCancelOpen(true);
          }}
        >
          <XCircle aria-hidden="true" />
          {t('rfq.detail.cancelRfq')}
        </RowActionMenuItem>
      ) : null}
    </DetailHeaderActions>
  );

  return (
    <>
      <PageHeader
        back={
          // Opened from another screen that named its own address: the way back leads
          // there, and says only "Back".
          returnTo
            ? { label: t('common.action.back'), to: returnTo }
            : { label: t('rfq.list.title'), to: '/quote-requests' }
        }
        title={
          // `specs/219-quote-base-document/` (final review, item 6) — where the focus lands after a
          // share takes its own button away; the header's status line announces the result.
          <span ref={titleRef} tabIndex={-1} className="inline-flex items-center gap-2.5 outline-none">
            <button
              type="button"
              onClick={(): void => void copyId()}
              title={t('rfq.detail.copyHint')}
              className="inline-flex items-center gap-1.5 hover:opacity-80"
            >
              {t('rfq.detail.title', { id: displayId })}
              <Copy className="size-3.5 opacity-60" />
            </button>
            <Badge variant={STATUS_VARIANT[rfq.status]} className="text-xs font-medium">
              {rfqStatusLabels.label(t, rfq.status)}
            </Badge>
            {unshared ? (
              <Badge variant="outline" className="gap-1 text-xs font-medium">
                <EyeOff className="size-3" aria-hidden="true" />
                {tPdf('share.badge.unshared')}
              </Badge>
            ) : null}
            {/* Awaiting the customer is not true of a quote the customer cannot see yet. */}
            {rfq.awaitingCustomerRevisionAcceptance && !unshared ? (
              <Badge variant="warning" className="text-xs font-medium">
                {t('rfq.detail.badge.awaitingRevision')}
              </Badge>
            ) : null}
            {validityLapsed ? (
              <Badge variant="destructive" className="gap-1 text-xs font-medium">
                <CalendarX className="size-3" aria-hidden="true" />
                {t('rfq.detail.badge.validityEnded')}
              </Badge>
            ) : null}
          </span>
        }
        description={
          <span>
            {/* Issue #1499 (SALES-17) — why the request was canceled is part of the
                record's state, so it leads the meta line rather than standing as an
                error banner above the tabs. The line is clamped to one row; the
                `title` carries a long reason in full, and a screen reader reads it all. */}
            {rfq.cancellationReason ? (
              <span className="font-medium text-destructive" title={rfq.cancellationReason}>
                <XCircle aria-hidden="true" className="mr-1 inline size-3.5 align-[-2px]" />
                {t('rfq.detail.badge.cancelReason', { reason: rfq.cancellationReason })}
                {' · '}
              </span>
            ) : null}
            {t('rfq.detail.meta.created', { date: formatDateTime(rfq.createdAt, language) })}
            {/* `specs/192-quote-request-draft-share/` — whether the customer sees it,
                and, until they do, the days its validity will count from sharing. */}
            {shareAhead
              ? ` · ${tPdf('share.meta.unshared')}${
                  shareDays !== null
                    ? ` · ${tPlural('quote_requests', 'share.meta.validityDays', shareDays, { days: shareDays })}`
                    : ''
                }`
              : rfq.sharedAt
                ? ` · ${tPdf('share.meta.shared', { date: formatDateTime(rfq.sharedAt, language) })}`
                : ''}
            {rfq.submittedAt
              ? ` · ${t('rfq.detail.meta.submitted', { date: formatDateTime(rfq.submittedAt, language) })}`
              : ''}
            {/* Three different sentences about three different dates: the
                status the expiry worker set, a deadline still ahead, and one
                already behind. The last used to render as "expires <date>",
                which reads as a promise the platform is no longer keeping. */}
            {rfq.expiredAt
              ? ` · ${t('rfq.detail.meta.expired', { date: formatDateTime(rfq.expiredAt, language) })}`
              : validity.kind === 'active'
                ? ` · ${t('rfq.detail.meta.expires', { date: formatDateTime(validity.expiresAt, language) })}`
                : validity.kind === 'lapsed'
                  ? ` · ${t('rfq.detail.meta.validityEnded', { date: formatDateTime(validity.expiresAt, language) })}`
                  : ''}
          </span>
        }
        // Issue #3238 — a reader is offered nothing here, and its status line only ever answers an
        // action: no empty action area is drawn for them.
        {...(canHandle ? { actions: headerActions } : {})}
        // The unshared line below sits close under the header; the header owns the gap.
        {...(shareAhead ? { className: 'mb-2' } : {})}
      />
      {/* `specs/192-quote-request-draft-share/` — who sees a quote not shared yet,
          in plain text under the header while it is unshared and open. Not in the meta
          line (clamped to one row), not a page notice (one at a time, so an error
          would hide it), and not an alert: a standing fact, not news. */}
      {shareAhead ? (
        <p className="mb-6 text-sm text-muted-foreground">{tPdf('share.unshared.notice')}</p>
      ) : null}
      {rfq.convertedOrderId && hasPermission('orders:read') ? (
        <p className="mb-6 text-sm">
          <Link to={`/orders/${rfq.convertedOrderId}`} className="underline underline-offset-2">
            {tPdf('detail.order.link')}
          </Link>
        </p>
      ) : null}

      {pageNotice === 'error' ? (
        <Alert ref={pageAlertRef} tabIndex={-1} variant="destructive" className="mb-4">
          <AlertDescription>
            {shareRefusal !== null && error === null ? (
              <ShareRefusalText
                refusal={shareRefusal}
                // The prices are set under Modify, which a closed quote does not have.
                {...(modifyDrawn ? { onGoToPrices: (): void => setTab('modify') } : {})}
              />
            ) : (
              (error ?? loadError)
            )}
          </AlertDescription>
        </Alert>
      ) : null}
      {pdfMode ? (
        <QuoteRequestPdfDialog
          quoteRequestId={rfq.id}
          mode={pdfMode}
          onClose={(): void => setPdfMode(null)}
          onDone={(outcome): void => {
            actionStatus.show(outcome.message, outcome.kind);
            if (pdfMode === 'send') setHistoryNonce((n) => n + 1);
          }}
        />
      ) : null}

      {/* The lapsed deadline states its own consequence and its own remedy,
          because the two buttons it disables cannot: a disabled control is
          removed from the tab order and announces no reason. */}
      {pageNotice === 'validity' && validity.kind === 'lapsed' ? (
        <Alert variant="warning" className="mb-4">
          <CalendarX className="size-4" aria-hidden="true" />
          <AlertDescription>
            <p className="font-medium">
              {t('rfq.detail.validity.lapsed.headline', {
                date: formatDateTime(validity.expiresAt, language),
              })}
            </p>
            {/* The editable remedy is a step under Modify, which a read-only role does not have. */}
            {/* Issue #3558 — a missing variant offers a date of its own: the notice below says so. */}
            {(validityReDatable && !canHandle) || (!validityReDatable && variantsMissing > 0) ? null : (
              <p className="mt-1">
                {validityReDatable
                  ? t('rfq.detail.validity.lapsed.remedyEditable')
                  : t('rfq.detail.validity.lapsed.remedyLocked')}
              </p>
            )}
            {validityReDatable && canHandle ? (
              <Button
                variant="outline"
                size="sm"
                className="mt-3 bg-card"
                onClick={openValidityEditor}
              >
                <CalendarClock />
                {t('rfq.detail.validity.lapsed.setNewDeadline')}
              </Button>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      {/* What the disabled Approve, basket and PDF entries are described by, whichever
          banner is on screen — the draft's own is only one candidate for the one place. */}
      {draftOpen ? (
        <span id={DRAFT_NOTE_ID} hidden>
          {t('rfq.detail.modify.unsaved.blocked')}
        </span>
      ) : null}
      {pageNotice === 'draft' ? (
        <Alert variant="warning" className="mb-4">
          <PencilLine className="size-4" aria-hidden="true" />
          <AlertDescription>
            <p>{t('rfq.detail.modify.unsaved.blocked')}</p>
            <Button variant="outline" size="sm" className="mt-3 bg-card" onClick={(): void => setTab('modify')}>
              {t('rfq.detail.modify.unsaved.open')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {/* Issue #3558 — what the quote waits for, in every tab; the control stands beside each line. */}
      {variantsMissing > 0 ? (
        <Alert variant="warning" className="mb-4">
          <AlertTriangle className="size-4" aria-hidden="true" />
          <AlertDescription>
            <p>{tPdf('lineVariant.notice', { count: variantsMissing })}</p>
            {validity.kind === 'none' ? null : (
              <p className="mt-1">
                {tPdf(validity.kind === 'lapsed' ? 'lineVariant.validityEnded' : 'lineVariant.validUntil', {
                  date: formatDateTime(validity.expiresAt, language),
                })}
              </p>
            )}
          </AlertDescription>
        </Alert>
      ) : null}

      {/* Issue #1445 (DS-12) — the kit's record tabs: one tab in the tab order,
          ←/→/Home/End, every tab controlling the one panel. `overflow-hidden`
          rounds the strip's corners, but it also clips the Modify tab's
          product-picker dropdown, so the clip is dropped while Modify is open. */}
      <DetailSidebarLayout
        sidebar={
          sidebarShown && id !== undefined ? (
            // Issue #1452 (UX audit DS-20) — what other modules say about the request, as
            // sections of one card at a sidebar's width; never a card in a card.
            <aside aria-label={tPdf('detail.sidebar.label')} className="mb-4 min-w-0 lg:col-start-2 lg:row-start-1">
              <Card>
                <CardContent className="space-y-(--section-gap)">
                  <AdminZone
                  name="quote_request.detail.sidebar"
                  // `specs/219-quote-base-document/` (R-10) — the base's id, only when the reader may read it.
                  props={{ quoteRequestId: id, quoteRequestVersion: rfq.version, ...(rfq.baseQuote ? { baseQuoteRequestId: rfq.baseQuote.id } : {}) }}
                  chrome="section"
                />
                </CardContent>
              </Card>
            </aside>
          ) : null
        }
      >
        <RecordTabs
          className={cn('mb-4', tab !== 'modify' && 'overflow-hidden', sidebarShown && 'min-w-0 lg:col-start-1')}
          items={[
            { value: 'overview', label: t('rfq.detail.tabs.overview'), icon: <ClipboardList /> },
            ...(modifyDrawn
              ? [
                  {
                    value: 'modify' as const,
                    label: t('rfq.detail.tabs.modify'),
                    icon: <PencilLine />,
                    // Issue #1469 — the tab holds the unsaved draft: a dot, and these words.
                    unsaved: draftOpen ? t('rfq.detail.tabs.modifyUnsaved') : undefined,
                  },
                ]
              : []),
            // The contributed run goes between Modify and History, which stays last (RT11), each
            // with its own label, count and module, which the kit draws as `data-module` (FR-006b).
            ...contributed.tabs.map((item) => ({
              value: item.id,
              label: item.label,
              module: item.module,
              count: item.count ?? 0,
              ...(item.countLabel === undefined ? {} : { countLabel: item.countLabel }),
            })),
            { value: 'history', label: t('rfq.detail.tabs.history'), icon: <History /> },
          ]}
          value={tab}
          onValueChange={setTab}
          idBase="rfq-detail"
          aria-label={tPdf('detail.tabs.label')}
          panelProps={resource.busyProps}
        >
          {ownTabBody ? (
          <div className="divide-y divide-border [&>*]:py-6 [&>*:first-child]:pt-0 [&>*:last-child]:pb-0">
            {tab === 'overview' ? (
              <>
                {rfq.parties ? (
                  // `specs/199-quote-request-parties/` T045 — payer, branch and contact (FR-002, FR-005).
                  <PartiesCard
                    quote={{
                      id: rfq.id,
                      version: rfq.version,
                      status: rfq.status,
                      salesChannelId: rfq.salesChannelId,
                      sharedWithCustomer: rfq.sharedWithCustomer,
                      parties: rfq.parties,
                      legalName: rfq.organization?.legalName ?? null,
                      isPersonal: rfq.organization?.isPersonal ?? false,
                      vatLine: rfq.organization ? (
                        <p className="text-muted-foreground">
                          {t('rfq.detail.org.vat')}: {t(rfqVatStatusKey(rfq.organization))}
                        </p>
                      ) : null,
                    }}
                    onChanged={async (): Promise<void> => {
                      setHistoryNonce((n) => n + 1);
                      await refresh();
                    }}
                    onSavedMessage={(message): void => actionStatus.show(message)}
                    readOnly={!canHandle}
                  />
                ) : (
                  <div className="grid gap-6 md:grid-cols-2">
                    <Section title={t('rfq.detail.sections.organization')}>
                      {rfq.organization ? (
                        <div className="space-y-1 text-sm">
                          <p className="font-medium">{rfq.organization.name}</p>
                          {rfq.organization.legalName &&
                          rfq.organization.legalName !== rfq.organization.name ? (
                            <p className="text-muted-foreground">{rfq.organization.legalName}</p>
                          ) : null}
                          {rfq.organization.isPersonal ? (
                            <p className="text-muted-foreground">{t('rfq.detail.org.individualCustomer')}</p>
                          ) : rfq.organization.taxId ? (
                            <p className="text-muted-foreground">
                              {t('rfq.detail.org.taxId')}: <strong>{rfq.organization.taxId}</strong>
                            </p>
                          ) : null}
                          <p className="text-muted-foreground">
                            {t('rfq.detail.org.vat')}:{' '}
                            {t(rfqVatStatusKey(rfq.organization))}
                          </p>
                        </div>
                      ) : (
                        <p className="text-sm text-muted-foreground">
                          <code className="font-mono text-xs">{rfq.organizationId}</code>
                        </p>
                      )}
                    </Section>
                    <Section title={t('rfq.detail.sections.customer')}>
                      {rfq.customer ? (
                        <div className="space-y-1 text-sm">
                          <p className="font-medium">
                            {`${rfq.customer.firstName ?? ''} ${rfq.customer.lastName ?? ''}`.trim() ||
                              rfq.customer.email}
                          </p>
                          <p className="text-muted-foreground">
                            <a className="underline underline-offset-2" href={`mailto:${rfq.customer.email}`}>
                              {rfq.customer.email}
                            </a>
                          </p>
                        </div>
                      ) : (
                        <p className="text-sm text-muted-foreground">
                          <code className="font-mono text-xs">{rfq.customerAccountId}</code>
                        </p>
                      )}
                    </Section>
                  </div>
                )}

                {/* `specs/219-quote-base-document/` (FR-011, FR-012) — the quote's base and derived
                    quotes, under the parties; absent when there is nothing to show. */}
                <BaseQuotePanel
                  quote={rfq}
                  statusBadge={(status): ReactNode => (
                    <Badge variant={STATUS_VARIANT[status as RfqStatus] ?? 'secondary'} className="text-xs font-medium">
                      {rfqStatusLabels.label(t, status as RfqStatus)}
                    </Badge>
                  )}
                  onSaved={refresh}
                  onRefused={choiceRefused}
                  disabled={busy || !canHandle}
                />

                {/* Issue #2628 — a quote a sales rep created carries a note written to the
                    customer, not one from them: the title follows who created the request. */}
                {rfq.headerNote ? (
                  <Section
                    title={t(
                      rfq.createdByAdminUserId ? 'rfq.detail.sections.noteForCustomer' : 'rfq.detail.sections.buyerNote',
                    )}
                  >
                    <p className="text-sm">{rfq.headerNote}</p>
                  </Section>
                ) : null}

                <Section
                  title={t('rfq.detail.sections.items')}
                  action={
                    // `specs/199-quote-request-parties/` (FR-020) — the document currency, beside the totals' section.
                    <Badge variant="outline">{tPdf('parties.currencyValue', { currency })}</Badge>
                  }
                >
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>{t('rfq.detail.column.product')}</TableHead>
                        {compactLines ? null : LINE_FACTS.map((key) => <TableHead key={key}>{t(key)}</TableHead>)}
                        <TableHead className="text-right">{t('rfq.detail.column.lineTotal')}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {overviewSections(rfq).flatMap((section) => [
                        section.heading !== null ? (
                          <TableRow key={`heading-${section.key}`}>
                            <TableHead colSpan={lineLabelSpan + 1} scope="colgroup" className="font-semibold text-foreground">
                              {section.heading === '' ? tPdf('lineGroups.ungrouped') : section.heading}
                            </TableHead>
                          </TableRow>
                        ) : null,
                        ...section.items.map((it) => {
                        const lineTotal =
                          it.agreedUnitPrice !== null
                            ? Number(lineAmountHalfUp(it.agreedUnitPrice, it.quantity))
                            : it.desiredUnitPrice !== null
                              ? Number(lineAmountHalfUp(it.desiredUnitPrice, it.quantity))
                              : null;
                        const reference = referenceViewOf(it, currentPrices);
                        const proposal = proposalOf(it);
                        // In the order of `LINE_FACTS`: columns, or on a phone a list under the product.
                        const facts: ReactNode[] = [
                          <>
                            <div>{it.quantity}</div>
                            <MinimumWarningBadge warning={it.minimumWarning} packagingUnitName={it.packagingUnitName} />
                          </>,
                          <ReferenceCell view={reference} perBaseUnit={Boolean(it.packagingUnitName)} />,
                          proposal !== null ? format.unitAmount(proposal) : '—',
                          <DifferenceCell price={proposal} currency={it.lineCurrency} reference={referencePriceOf(reference)} />,
                          it.agreedUnitPrice !== null ? format.unitAmount(it.agreedUnitPrice) : '—',
                        ];
                        return (
                          // Top-aligned: the minimum badge under the quantity must not lift it
                          // above the other cells' first line (U4).
                          <TableRow key={it.id} className="[&>td]:align-top">
                            <TableCell>
                              <strong>{it.productName}</strong>
                              {it.variantLabel ? <small> ({it.variantLabel})</small> : null}
                              {it.needsVariant ? (
                                <div className="mt-1 flex flex-wrap items-center gap-2">
                                  <Badge variant="warning">
                                    <AlertTriangle className="size-3" aria-hidden="true" /> {tPdf('lineVariant.missing')}
                                  </Badge>
                                  {canHandle ? (
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      disabled={busy || draftOpen}
                                      aria-label={tPdf('lineVariant.setFor', { product: it.productName })}
                                      aria-describedby={draftOpen ? DRAFT_NOTE_ID : undefined}
                                      onClick={(): void => setVariantLine({ id: it.id, productName: it.productName })}
                                    >
                                      {tPdf('lineVariant.set')}
                                    </Button>
                                  ) : null}
                                </div>
                              ) : null}
                              {showsNoFixedPrice(it.noFixedPrice === true, it.agreedUnitPrice) ? (
                                <div className="mt-1">
                                  <NoFixedPriceMarker />
                                </div>
                              ) : null}
                              {it.lineNote ? (
                                <div className="text-xs text-muted-foreground">{it.lineNote}</div>
                              ) : null}
                              {compactLines ? (
                                <dl className="mt-1 space-y-0.5 text-xs">
                                  {facts.map((fact, index) => (
                                    <div key={LINE_FACTS[index]} className="flex flex-wrap gap-x-2">
                                      <dt className="text-muted-foreground">{t(LINE_FACTS[index]!)}</dt>
                                      <dd className="tabular-nums">{fact}</dd>
                                    </div>
                                  ))}
                                </dl>
                              ) : null}
                            </TableCell>
                            {compactLines ? null : facts.map((fact, index) => (
                              <TableCell key={LINE_FACTS[index]} className="tabular-nums">{fact}</TableCell>
                            ))}
                            <TableCell className="tabular-nums text-right">
                              {lineTotal !== null
                                ? format.money(lineTotal, it.lineCurrency)
                                : '—'}
                            </TableCell>
                          </TableRow>
                        );
                        }),
                        section.heading !== null ? (
                          <TableRow key={`summary-${section.key}`}>
                            <TableCell colSpan={lineLabelSpan + 1}>
                              <SectionSummary
                                text={summaryText(
                                  sectionTotals(
                                    section.items.map((it) => ({
                                      net: it.agreedUnitPrice !== null ? Number(lineAmountHalfUp(it.agreedUnitPrice, it.quantity)) : null,
                                      reference: referenceTotalOf(referenceViewOf(it, currentPrices), it.quantity),
                                      taxRate: lineTaxRate(rfq, it),
                                    })),
                                    null,
                                  ),
                                  currency,
                                )}
                              />
                            </TableCell>
                          </TableRow>
                        ) : null,
                      ])}
                    </TableBody>
                    {total !== null ? (
                      <tfoot className="border-t [&_td]:p-2 [&_th]:p-2">
                        {vatRows.length > 0 ? (
                          <>
                            <tr>
                              <th colSpan={lineLabelSpan} className="text-right">
                                {t('rfq.detail.netLabel')}
                              </th>
                              <td className="tabular-nums text-right">
                                {format.money(total, currency)}
                              </td>
                            </tr>
                            {vatRows.map((row) => (
                              <tr key={row.rate}>
                                <th colSpan={lineLabelSpan} className="text-right">
                                  {t('rfq.detail.taxLabel', { rate: formatNumber(row.rate * 100, language, 2) })}
                                </th>
                                <td className="tabular-nums text-right">
                                  {format.money(row.vat, currency)}
                                </td>
                              </tr>
                            ))}
                          </>
                        ) : null}
                        <tr>
                          <th colSpan={lineLabelSpan} className="text-right font-semibold">
                            {grossTotal === null
                              ? t('rfq.detail.netLabel')
                              : vatRows.length > 0
                                ? t('rfq.detail.grossLabel')
                                : t('rfq.detail.totalLabel')}
                          </th>
                          <td className="tabular-nums text-right font-semibold">
                            {format.money(grossTotal ?? total, currency)}
                          </td>
                        </tr>
                      </tfoot>
                    ) : null}
                  </Table>
                  {/* Issue #3309 — the order's own VAT once it is one; until then that of the payer the quote shows, else the buyer's. */}
                  {vatRows.length > 0 && rfq.status !== 'Completed' ? (
                    <p className="mt-2 text-sm text-muted-foreground">{tPdf(vatIsPayers ? 'detail.vatOfPayer' : 'detail.vatMayChange')}</p>
                  ) : null}
                </Section>
                {/* Feature 055 — operator-defined custom fields for this quote request. */}
                {!isTerminal ? (
                  <CustomFieldValuesPanel
                    entityType="quote_request"
                    values={rfq.customFieldValues ?? {}}
                    readOnly={!canHandle}
                    save={async (values): Promise<void> => {
                      await apiClient.patch(
                        `/api/v1/admin/quote-requests/${rfq.id}`,
                        { customFieldValues: values },
                        { headers: { 'If-Match': `"${rfq.version}"` } },
                      );
                      await refresh();
                    }}
                  />
                ) : null}
              </>
            ) : null}

            {tab === 'history' ? (
              <Section title={t('rfq.detail.history.title')}>
                <RfqHistory key={historyNonce} quoteRequestId={rfq.id} />
              </Section>
            ) : null}
          </div>
          ) : null}

          {/* A contributed tab (spec 197 RT10 item 5): its panel, in the zone's error boundary.
              It saves its own data; the Modify draft below stays mounted, hidden. */}
          {!ownTabBody && tab !== 'modify' ? contributed.renderPanel(tab) : null}

          {/* Issue #1469 — mounted while the request can be modified and only
              hidden on the other tabs, so a tab switch keeps the draft. It sits
              inside the one panel; hidden, it is not exposed on another tab. */}
          {modifyDrawn && modifyOpened ? (
            <div hidden={tab !== 'modify'} data-testid="rfq-modify-panel">
              <ModifyCard
                key={modifyEpoch}
                rfq={rfq}
                currentPrices={currentPrices}
                onSaved={async (): Promise<void> => {
                  // Saved on a quote not shared yet, the customer is told nothing.
                  setModifySaved(unshared ? tPdf('share.modify.saved') : t('rfq.detail.modify.info.saved'));
                  await refresh();
                  setModifyDirty(false);
                  setModifyEpoch((n) => n + 1);
                }}
                setError={setError}
                savedMessage={modifySaved}
                onEdited={clearModifySaved}
                focusValidityNonce={validityFocusNonce}
                remounted={modifyEpoch > 0}
                onDirtyChange={setModifyDirty}
                saveRef={modifySaveRef}
              />
            </div>
          ) : null}
        </RecordTabs>
      </DetailSidebarLayout>

      {/* Panels other modules add to this screen. The host knows none of them;
          with nobody contributing this renders nothing at all. At page level each
          is a card of its own (`chrome="card"`, issue #1437). */}
      {id ? <AdminZone name="quote_request.detail.after" props={{ quoteRequestId: id }} chrome="card" /> : null}

      {cancelOpen ? (
        <CancelDialog
          reason={cancelReason}
          onReasonChange={setCancelReason}
          onConfirm={(): void => void cancel()}
          onClose={(): void => setCancelOpen(false)}
          busy={busy}
          error={error}
          unshared={unshared}
        />
      ) : null}
      {variantLine !== null ? (
        <LineVariantDialog
          quoteRequestId={rfq.id}
          version={rfq.version}
          expiresAt={rfq.expiresAt ?? null}
          line={variantLine}
          onClose={(): void => setVariantLine(null)}
          onSaved={(): void => {
            setVariantLine(null);
            actionStatus.show(tPdf('lineVariant.success'));
            setHistoryNonce((n) => n + 1);
            void refresh();
          }}
        />
      ) : null}
      {confirmDialog}
      {unsavedGuard.dialog}
    </>
  );
}

/**
 * Cancellation modal — captures the (optional) cancellation reason on an
 * overlay rather than stretching the status row, then confirms the cancel.
 *
 * The kit's `ModalDialog` since issue #1474 (SALES-09): named by its title,
 * the reason labelled and focused, Tab held inside, Escape and *Keep RFQ*
 * returning focus to *Cancel RFQ*. A click on the scrim does not close it, so
 * a typed reason is not lost to a stray click, and a refused cancellation is
 * announced here rather than on the page behind the scrim.
 */
/**
 * `specs/192-quote-request-draft-share/` — a refused share: the server's
 * sentence (already in the operator's language, a share hook's own included)
 * and, when lines have no price, which ones (FR-026), so the operator knows
 * what to price under Modify without hunting for it.
 */
function ShareRefusalText({
  refusal,
  onGoToPrices,
}: {
  refusal: ShownShareRefusal;
  onGoToPrices?: () => void;
}): ReactNode {
  const t = useTranslation('quote_requests');
  return (
    <>
      {/* *Create and share* did half of what was asked: say the half that happened first. */}
      {refusal.afterCreate ? <p className="mb-2 font-medium">{t('share.refusal.afterCreate')}</p> : null}
      <p>{refusal.message}</p>
      {refusal.lines.length > 0 ? (
        <>
          <p className="mt-2 font-medium">{t('share.refusal.linesTitle')}</p>
          <ul className="mt-1 list-disc pl-5">
            {refusal.lines.map((line) => {
              const label =
                line.variantLabel !== null
                  ? t('share.refusal.lineVariant', { product: line.productName, variant: line.variantLabel })
                  : line.productName;
              return (
                <li key={line.id}>
                  {line.groupName !== null ? t('share.refusal.lineInGroup', { line: label, group: line.groupName }) : label}
                </li>
              );
            })}
          </ul>
        </>
      ) : null}
      {/* The refusal names its remedy, as the unsaved-draft banner does (the
          banner stays: it lists what to price). */}
      {onGoToPrices && shareRefusalWantsPrices(refusal) ? (
        <Button variant="outline" size="sm" className="mt-3 bg-card" onClick={onGoToPrices}>
          {t('share.refusal.goToPrices')}
        </Button>
      ) : null}
    </>
  );
}

function CancelDialog(props: {
  reason: string;
  onReasonChange: (v: string) => void;
  onConfirm: () => void;
  onClose: () => void;
  busy: boolean;
  error: string | null;
  /** `specs/192-quote-request-draft-share/` — not shared yet: the customer is never told (FR-005). */
  unshared: boolean;
}): ReactNode {
  const t = useTranslation('core');
  const own = useTranslation('quote_requests');
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const errorId = useId();
  return (
    <ModalDialog
      title={t('rfq.detail.cancelDialog.title')}
      onClose={props.onClose}
      busy={props.busy}
      dismissOnScrim={false}
      initialFocusRef={reasonRef}
      widthClassName="max-w-md"
      footer={
        <>
          <Button variant="outline" onClick={props.onClose} disabled={props.busy}>
            {t('rfq.detail.cancelDialog.dismiss')}
          </Button>
          <Button variant="destructive" onClick={props.onConfirm} disabled={props.busy} aria-busy={props.busy}>
            {props.busy ? (
              <Loader2 size={14} aria-hidden="true" className="mr-1 motion-safe:animate-spin" />
            ) : (
              <XCircle size={14} aria-hidden="true" className="mr-1" />
            )}{' '}
            {t('rfq.detail.cancelDialog.confirm')}
          </Button>
        </>
      }
    >
      <div className="space-y-2">
        <Label htmlFor="cancel-reason">{t('rfq.detail.cancelReason')}</Label>
        <Textarea
          ref={reasonRef}
          id="cancel-reason"
          value={props.reason}
          onChange={(e): void => props.onReasonChange(e.target.value)}
          placeholder={props.unshared ? own('share.cancel.placeholder') : t('rfq.detail.cancelReasonPlaceholder')}
          rows={3}
          aria-describedby={errorId}
        />
        {/* Mounted before it has text, so a refusal that arrives is announced. */}
        <p id={errorId} role="alert" className="text-sm text-destructive">
          {props.error}
        </p>
      </div>
    </ModalDialog>
  );
}

/**
 * Feature 155 (FR-030, US4 #15) — "Below minimum (10 pcs)" / "(2 × Pallet)" on a
 * line the admin read flags. Text plus icon, never colour alone (WCAG 1.4.1);
 * amber `warning`, not `destructive`, because it informs and blocks nothing —
 * a sales representative may set a line below the minimum on purpose (FR-012).
 * It is the server's verdict on the saved revision (product totals across the
 * request's lines), so the Modify tab shows it on a kept line only and does not
 * recompute it while the operator types.
 */
function MinimumWarningBadge(props: {
  warning: MinimumWarning | null | undefined;
  packagingUnitName?: string | null | undefined;
  id?: string;
}): ReactNode {
  const t = useTranslation('core');
  const { warning } = props;
  if (!warning) return null;
  const unitName = warning.packagingUnitName ?? props.packagingUnitName ?? null;
  const label =
    warning.kind === 'pieces'
      ? t('rfq.detail.minimum.pieces', { minimum: warning.minimum })
      : unitName
        ? t('rfq.detail.minimum.packagingUnit', { minimum: warning.minimum, packagingUnitName: unitName })
        : t('rfq.detail.minimum.packagingUnitUnnamed', { minimum: warning.minimum });
  return (
    <Badge id={props.id} variant="warning" className="mt-1 gap-1">
      <AlertTriangle className="size-3" aria-hidden="true" />
      <span>{label}</span>
    </Badge>
  );
}

/**
 * Feature 159 — the Overview's sections: with no non-empty group, one section
 * with no heading (the table as it was, FR-033); otherwise each non-empty group
 * by name, then the ungrouped lines under the empty-string heading the caller
 * names. Empty groups are not shown read-only (D2).
 */
function overviewSections(rfq: AdminRfqDetail): Array<{ key: string; heading: string | null; items: AdminRfqItem[] }> {
  const sections = arrangeLineGroups(rfq.itemGroups ?? [], rfq.items);
  if (!sections.some((section) => section.kind === 'group')) {
    return [{ key: 'all', heading: null, items: rfq.items }];
  }
  return sections.map((section) => ({
    key: section.group?.id ?? 'ungrouped',
    heading: section.group?.name ?? '',
    items: [...section.lines],
  }));
}

/** A line's reference total, or `null` when the screen shows no reference for it. */
function referenceTotalOf(view: ReferenceView, quantity: number): number | null {
  const price = referencePriceOf(view);
  // The line value, rounded once (§10.18).
  return price !== null ? Number(lineAmountHalfUp(price.amount, quantity)) : null;
}

interface ModifyLineDraft {
  /** Feature 159 — the line's identity in the grouping editor. */
  key: string;
  /** Feature 159 — the group (a group draft's `key`) the line is in; `null` = ungrouped. */
  groupKey: string | null;
  /**
   * The stored line this draft line is (feature 146, FR-034). Sent back so the
   * server keeps what the operator did not change — packaging unit, proposal,
   * stored reference. Absent on a line the operator added, and dropped when
   * the operator switches the line to another product.
   */
  id?: string | undefined;
  /**
   * Feature 159 (research N-33) — the stored line this new line was split off
   * (*Split line*): sent as `splitFromId`, so the server copies that line's
   * packaging unit, proposal, note and reference; the screen reads its name,
   * proposal and reference from it too. Dropped with a product switch.
   */
  splitFromId?: string | undefined;
  productId: string;
  variantId: string | null;
  lineNote: string | null;
  quantity: string;
  agreedUnitPrice: string;
  /**
   * The customer's current price for a line that is not a kept stored line
   * (added, or switched to another product), as the prefill probe answered it;
   * `undefined` until it answers, `null` = no price.
   */
  currentPrice?: ReferenceAmount | null | undefined;
  /**
   * `specs/202-product-visibility-rules/` (FR-043) — the marker of a product picked on this
   * line (an added or switched line), as the picker's row carried it. A kept or split line reads
   * the stored line's instead.
   */
  noFixedPrice?: boolean | undefined;
}

function ModifyCard({
  rfq,
  currentPrices,
  onSaved,
  setError,
  savedMessage = null,
  onEdited,
  focusValidityNonce,
  remounted = false,
  onDirtyChange,
  saveRef,
}: {
  rfq: AdminRfqDetail;
  /** The current prices `RfqDetail` asked for the lines with no stored reference. */
  currentPrices: CurrentPrices;
  onSaved: () => Promise<void>;
  setError: (msg: string | null) => void;
  /**
   * Issue #1499 (SALES-17) — the last stored revision's result, said in the save bar beside
   * Save revision. The card is remounted after its own save, so it is held by the screen.
   */
  savedMessage?: string | null;
  /** The draft differs again: the last save's result no longer describes it. */
  onEdited?: (() => void) | undefined;
  /** Changes when the operator asked for the deadline field from elsewhere. */
  focusValidityNonce: number;
  /** Issue #1469 — a fresh copy after a save or a Discard, not the operator opening the tab. */
  remounted?: boolean;
  /** Issue #1469 — whether the draft differs from the stored request. */
  onDirtyChange?: ((dirty: boolean) => void) | undefined;
  /** Issue #1469 — this card's save, for the leave dialog's *Save and continue*. */
  saveRef?: { current: (() => Promise<boolean>) | null } | undefined;
}): ReactNode {
  const t = useTranslation('core');
  const tGroups = useTranslation('quote_requests');
  const groupLabels = useQuoteLineGroupLabels();
  const splitLabels = useQuoteSplitLineLabels();
  const summaryText = useSectionSummaryText();
  const format = useRfqNumberFormat();
  /**
   * Issue #943 — the product names the quote already holds, for the line pickers (`knownLabels`):
   * a kept line's picker shows its name without asking the catalogue, once per line. A product the
   * operator picks comes with its name from the picker's own search.
   */
  const knownProductNames = useMemo(
    () => Object.fromEntries(rfq.items.filter((it) => it.productName).map((it) => [it.productId, it.productName])),
    [rfq.items],
  );
  // Issue #1449 (DS-19) — a refused save is said in the save bar, beside "Save revision",
  // not in the page-top alert the operator has scrolled away from.
  const [saveError, setSaveError] = useState<string | null>(null);
  /**
   * `specs/202-product-visibility-rules/` (FR-041) — the lines the last save was refused for
   * (`PRODUCT_NOT_IN_VISIBILITY_CATEGORY`), by key; the sentence is `saveError`'s. A line
   * switched to another product or removed is no longer marked, and while a marked one stays
   * the save is not offered again.
   */
  const [refusedKeys, setRefusedKeys] = useState<ReadonlySet<string>>(() => new Set());
  /**
   * The server's sentence of that refusal, kept apart from `saveError` so it goes as soon as no
   * marked line would still be sent, while any other refusal stays where it is.
   */
  const [refusalMessage, setRefusalMessage] = useState<string | null>(null);
  /** The line whose product field takes the focus once the refused save has settled. */
  const [focusLineKey, setFocusLineKey] = useState<string | null>(null);
  // Feature 159 (research N-33) — the line whose *Split line* dialog is open.
  const [splitting, setSplitting] = useState<string | null>(null);
  // Feature 159 — the grouping draft. A stored group's key is its id (a valid
  // request key), so a saved group keeps its identity across a rename; a new
  // group gets a fresh key and no id. Empty groups are kept (D2).
  const [groups, setGroups] = useState<Array<{ key: string; id?: string; name: string }>>(
    (rfq.itemGroups ?? []).map((group) => ({ key: group.id, id: group.id, name: group.name })),
  );
  const nextKey = useRef(0);
  const newKey = (prefix: string): string => `${prefix}${(nextKey.current += 1)}`;
  // On a shared quote, blank means "leave the deadline where it is" — that is
  // `expiresInDays` being absent from the PATCH, which is what the contract
  // reads as "do not touch it". It is never prefilled there: `expiresInDays`
  // counts from *now*, so any number put here on the operator's behalf would be
  // this screen choosing a date the customer is then held to.
  // `specs/192-quote-request-draft-share/` — on a quote not shared yet the field
  // holds the quote's own days (`shareValidityDays`), which count from sharing,
  // so showing them commits nobody to a date; emptying it removes them.
  const unshared = rfq.sharedWithCustomer === false;
  const initialDays = unshared && rfq.shareValidityDays != null ? String(rfq.shareValidityDays) : '';
  // Issue #3700 — the note and the validity days are `ModifyTerms`' own state, so a keystroke
  // there re-renders the terms alone, never the lines; the save reads them from here.
  const termsRef = useRef<ModifyTermsValues>({ headerNote: rfq.headerNote ?? '', expiresInDays: initialDays });
  const [termsDirty, setTermsDirty] = useState(false);
  const validityInputRef = useRef<HTMLInputElement>(null);
  const [lines, setLines] = useState<ModifyLineDraft[]>(
    rfq.items.map((it) => {
      // Open on the request's current state: start the agreed price from the
      // price already defined in the quote request — the agreed price if the
      // operator set one, otherwise the customer's desired price — so the
      // modification is a delta on the existing offer, not a blank slate.
      const definedPrice = it.agreedUnitPrice ?? it.desiredUnitPrice;
      return {
        key: it.id,
        groupKey: it.groupId ?? null,
        id: it.id,
        productId: it.productId,
        variantId: it.variantId ?? null,
        lineNote: it.lineNote,
        quantity: String(it.quantity),
        // A unit price keeps its four places (owner ruling of 2026-10-25).
        agreedUnitPrice: definedPrice !== null ? unitPriceDisplayText(definedPrice) : '',
      };
    }),
  );
  const [busy, setBusy] = useState(false);
  /**
   * Issue #1469 — the lines as the card opened, with the customer prices the
   * card fills in by itself on open applied to them too: a price the operator
   * did not type is not an unsaved change.
   */
  const [baselineLines, setBaselineLines] = useState<ModifyLineDraft[]>(lines);

  // Prefill an empty agreed unit price with the price the request's customer
  // would pay on the request's channel (FR-007) — never the operator's own
  // storefront price — so the operator starts from that customer's price and
  // only edits the negotiated delta. Never clobbers a value already present (an
  // existing agreed price, or one the operator just typed). A failed probe
  // leaves the input empty (L2).
  //
  // Issue #943 — through the Overview's batched helper: the lines go in chunks
  // of at most 200, and each chunk's answers are applied in one `setLines`. An
  // answer lands on the line of its key, and only while that line still names
  // the product it was asked for; a chunk that failed leaves its own lines empty.
  const prefillAgreed = useCallback(
    (
      lines: ReadonlyArray<CustomerPriceLine>,
      options: { onOpen?: boolean; signal?: AbortSignal } = {},
    ): void => {
      const askedProduct = new Map(lines.map((line) => [line.key, line.productId]));
      void resolveCustomerPrices(
        rfq,
        lines,
        (answers: CustomerPriceAnswers) => {
          // Issue #3700 — one filled object per line object: the draft and the baseline still
          // share a line the operator has not touched, and keep sharing it once it is filled, so
          // telling whether the draft differs skips it by identity.
          const filled = new Map<ModifyLineDraft, ModifyLineDraft>();
          const fill = (prev: ModifyLineDraft[]): ModifyLineDraft[] =>
            prev.map((l) => {
              if (!answers.has(l.key) || askedProduct.get(l.key) !== l.productId) return l;
              const known = filled.get(l);
              if (known) return known;
              const price = answers.get(l.key) ?? null;
              const next = {
                ...l,
                currentPrice: price,
                ...(price !== null && l.agreedUnitPrice.trim() === ''
                  ? { agreedUnitPrice: unitPriceDisplayText(price.amount) }
                  : {}),
              };
              filled.set(l, next);
              return next;
            });
          setLines(fill);
          if (options.onOpen) setBaselineLines(fill);
        },
        options.signal,
      );
    },
    [rfq],
  );

  // On mount, prefill only the lines where the request itself defines no price
  // (neither agreed nor proposed). Lines that already carry a request-defined
  // price keep it as the modification's starting point. Leaving (or a remount)
  // aborts what is still being asked.
  useEffect(() => {
    const controller = new AbortController();
    const unpriced = rfq.items
      .filter((it) => it.productId && it.agreedUnitPrice === null && it.desiredUnitPrice === null)
      .map((it) => ({ key: it.id, productId: it.productId, variantId: it.variantId ?? null, quantity: it.quantity }));
    if (unpriced.length > 0) prefillAgreed(unpriced, { onOpen: true, signal: controller.signal });
    return (): void => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Land the caret on the deadline field when the operator arrived here from
  // the lapsed banner: the remedy they asked for is the one control they
  // should not have to hunt for in this form (Fitts's Law).
  // The card stays mounted across tabs and is remounted after its own save or a
  // Discard (issue #1469): a request made before such a remount is already served.
  const openedWithNonce = useRef(remounted ? focusValidityNonce : 0);
  useEffect(() => {
    if (focusValidityNonce > 0 && focusValidityNonce !== openedWithNonce.current) validityInputRef.current?.focus();
  }, [focusValidityNonce]);

  // Issue #1469 — the draft against the stored request. `currentPrice` is what
  // the screen read, not what the operator wrote, so it is not compared.
  const initialGroups = useRef(groups);
  // Issue #3700 — a line object the draft still shares with the baseline is the same line; only
  // the others are compared field by field.
  const comparableLine = (line: ModifyLineDraft): unknown => ({ ...line, currentPrice: undefined });
  const linesChanged = useMemo(
    () =>
      lines.length !== baselineLines.length ||
      lines.some((line, index) => {
        const base = baselineLines[index]!;
        return line !== base && !isDraftEqual(comparableLine(line), comparableLine(base));
      }),
    [lines, baselineLines],
  );
  const dirty = termsDirty || !isDraftEqual(groups, initialGroups.current) || linesChanged;
  useEffect(() => {
    onDirtyChange?.(dirty);
    if (dirty) onEdited?.();
  }, [dirty, onDirtyChange, onEdited]);
  // The bar's status region is mounted empty and given the saved revision's result one
  // commit later: this card is remounted after its save, and a live region that arrives
  // already carrying its text is not reliably announced (WCAG 4.1.3).
  const [statusReady, setStatusReady] = useState(false);
  useEffect(() => setStatusReady(true), []);
  const saveStatus = statusReady && !dirty ? savedMessage : null;
  useEffect(() => (): void => onDirtyChange?.(false), [onDirtyChange]);

  // A marked line holds the save back only while the save would still send it: a line whose
  // quantity is set to 0 leaves the request, so it no longer stands in the way.
  const isRefused = (l: ModifyLineDraft): boolean => refusedKeys.has(l.key) && sendsLine(l);
  const refusedOnForm = lines.some(isRefused);

  const save = async (): Promise<boolean> => {
    // The button is disabled while a marked line remains; an outer flow (the leave dialog's
    // *Save and continue*, through `saveRef`) is held back the same way, marks kept.
    if (refusedOnForm || focusInvalidDecimal(document)) return false;
    setBusy(true);
    setError(null);
    setSaveError(null);
    setRefusedKeys(new Set());
    setRefusalMessage(null);
    // The lines in the order `items` sends them: a refusal names them by that index.
    let sentKeys: string[] = [];
    try {
      // Feature 159 — a group needs a name; the field says so too.
      if (groups.some((group) => group.name.trim() === '')) {
        setSaveError(tGroups('lineGroups.nameRequired'));
        setBusy(false);
        return false;
      }
      // The grouping is sent whenever the quote has or had a group, so deleting
      // the last one is saved too; a quote never grouped sends none (FR-033).
      const sendGroups = groups.length > 0 || (rfq.itemGroups?.length ?? 0) > 0;
      // In display order: each group's lines, then the ungrouped ones.
      const known = new Set(groups.map((group) => group.key));
      const ordered = [
        ...groups.flatMap((group) => lines.filter((l) => l.groupKey === group.key)),
        ...lines.filter((l) => l.groupKey === null || !known.has(l.groupKey)),
      ];
      const sent = ordered.filter(sendsLine);
      sentKeys = sent.map((l) => l.key);
      const items = sent.map((l) => ({
          // A kept line names its stored row and restates its variant and note,
          // so the revision keeps them (FR-034). `variantId` is not nullable in
          // the contract: a line without a variant omits the key.
          ...(l.id ? { id: l.id, lineNote: l.lineNote } : {}),
          // A line split off a stored one: the server copies what it carries.
          ...(!l.id && l.splitFromId ? { splitFromId: l.splitFromId } : {}),
          productId: l.productId.trim(),
          ...(l.variantId ? { variantId: l.variantId } : {}),
          quantity: Number(l.quantity),
          ...(l.agreedUnitPrice.trim().length > 0
            ? { agreedUnitPrice: Number(l.agreedUnitPrice) }
            : {}),
          ...(sendGroups ? { groupKey: l.groupKey !== null && known.has(l.groupKey) ? l.groupKey : null } : {}),
        }));
      if (items.length === 0) {
        setSaveError(t('rfq.detail.modify.error.atLeastOneLine'));
        setBusy(false);
        return false;
      }
      // A deadline the contract would refuse is refused here rather than
      // dropped from the payload: an operator who typed a number and got no
      // deadline would have been told nothing.
      const { headerNote, expiresInDays } = termsRef.current;
      const typedDays = expiresInDays.trim();
      if (isValidityDaysInvalid(typedDays)) {
        setSaveError(t('rfq.detail.validity.error.days'));
        setBusy(false);
        validityInputRef.current?.focus();
        return false;
      }
      const validityDaysPayload = unshared
        ? unsharedValidityDaysPayload(typedDays, initialDays)
        : typedDays !== ''
          ? Number(typedDays)
          : undefined;
      await apiClient.patch(
        `/api/v1/admin/quote-requests/${rfq.id}`,
        {
          headerNote: headerNote.trim().length > 0 ? headerNote.trim() : null,
          ...(sendGroups
            ? {
                groups: groups.map((group) => ({
                  key: group.key,
                  ...(group.id ? { id: group.id } : {}),
                  name: group.name.trim(),
                })),
              }
            : {}),
          items,
          // Absent means "leave the deadline as it is" — the same shape
          // `RfqCreatePage` sends, and what `adminPatchQuoteRequestSchema`
          // reads as untouched. On an unshared quote an emptied field sends
          // `null` (no deadline once shared).
          ...(validityDaysPayload !== undefined ? { expiresInDays: validityDaysPayload } : {}),
        },
        { headers: { 'If-Match': `"${rfq.version}"` } },
      );
      await onSaved();
      return true;
    } catch (err) {
      const refusal = productVisibilityLineRefusalOf(err);
      const keys = refusal === null ? new Set<string>() : refusedLineKeys(refusal, sentKeys);
      if (refusal !== null && keys.size > 0) {
        setRefusalMessage(refusal.message);
        setRefusedKeys(keys);
        setFocusLineKey(sentKeys.find((key) => keys.has(key)) ?? null);
      } else {
        // Any other refusal — or one naming no line this screen sent — is said as it is.
        setSaveError(err instanceof ApiError ? err.envelope.error.message : t('rfq.detail.modify.error.save'));
      }
      return false;
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (saveRef) saveRef.current = save;
  });
  // A refused save takes the operator to the first marked line's product, once the card is usable.
  useEffect(() => {
    if (focusLineKey === null || busy) return;
    document.getElementById(`rfq-modify-${focusLineKey}-product`)?.focus();
    setFocusLineKey(null);
  }, [focusLineKey, busy]);
  // Issue #3700 — the row callbacks keep their identity across renders, and a change replaces
  // only its own line's object, so `ModifyLineCells` skips every row the change did not touch.
  const unmark = useCallback(
    (key: string): void =>
      setRefusedKeys((prev) => {
        if (!prev.has(key)) return prev;
        const next = new Set(prev);
        next.delete(key);
        return next;
      }),
    [],
  );

  const updateLine = useCallback((key: string, patch: Partial<ModifyLineDraft>): void => {
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  }, []);

  const removeLine = useCallback((key: string): void => {
    setLines((prev) => prev.filter((other) => other.key !== key));
  }, []);

  /** A blank line, at the end of the given section (`null` = ungrouped). */
  const addLine = (groupKey: string | null): void =>
    setLines((prev) => {
      const line: ModifyLineDraft = {
        key: newKey('line-'),
        groupKey,
        productId: '',
        variantId: null,
        lineNote: null,
        quantity: '1',
        agreedUnitPrice: '',
      };
      // The editor shows each line in its section, last in it.
      return [...prev, line];
    });

  // The stored lines by id: a kept draft line reads its reference and the
  // customer's proposal from the line it is, not from whichever line happens
  // to share its product.
  const originalById = useMemo(() => new Map(rfq.items.map((it) => [it.id, it])), [rfq.items]);
  // Issue #943 — each draft line's position, read once per render rather than searched for by
  // every row (`indexOf` per row was a million comparisons a render at 1,000 lines).
  const positionOf = new Map(lines.map((line, index) => [line, index]));
  const rateByProduct = useMemo(() => new Map(rfq.items.map((it) => [it.productId, lineTaxRate(rfq, it)])), [rfq]);
  const currency = rfq.currency ?? rfq.items[0]?.lineCurrency ?? 'PLN';

  /** The stored line a draft line still is — a split-off line, the one it came from — on the same product. */
  const storedLineOf = (l: ModifyLineDraft): AdminRfqItem | undefined => {
    const storedId = l.id ?? l.splitFromId;
    const stored = storedId ? originalById.get(storedId) : undefined;
    return stored && stored.productId === l.productId ? stored : undefined;
  };

  /** A line's name: its stored product name, else its position (review fix N7). */
  const lineName = (l: ModifyLineDraft): string =>
    storedLineOf(l)?.productName ?? t('rfq.detail.modify.lineGroup', { number: (positionOf.get(l) ?? -1) + 1 });

  // Feature 159 (research N-33) — the open split, and where its new line may go.
  const splitLine = splitting !== null ? lines.find((l) => l.key === splitting) : undefined;
  const knownGroupKeys = new Set(groups.map((group) => group.key));
  const confirmSplit = (split: { quantity: number; targetKey: string | null }): void => {
    if (!splitLine) return;
    setLines((prev) => [
      ...splitLineInto(prev, splitLine.key, split, {
        quantityOf: (l) => Number(l.quantity),
        setQuantity: (l, quantity) => ({ ...l, quantity: String(quantity) }),
        make: (source, quantity, groupKey) => ({
          key: newKey('line-'),
          groupKey,
          splitFromId: source.id ?? source.splitFromId,
          productId: source.productId,
          variantId: source.variantId,
          lineNote: source.lineNote,
          quantity: String(quantity),
          agreedUnitPrice: source.agreedUnitPrice,
          currentPrice: source.currentPrice,
        }),
      }),
    ]);
    setSplitting(null);
  };

  // Q3 — each stored line's agreed-price field as the card opened it (the on-open price fill included).
  const baselineAgreedByKey = useMemo(
    () => new Map(baselineLines.map((line) => [line.key, line.agreedUnitPrice])),
    [baselineLines],
  );

  // A plain grid (not <Table>, which wraps in an overflow-auto container that
  // would clip the product dropdown) so the picker's options overlay outside
  // the row instead of being trapped inside it — which is also why nothing may
  // scroll the row sideways: the grid has to fit.
  // Issue #1542 (SALES-16) — seven columns: the reference and its difference share a cell.
  // Issue #2002 — the tracks are keyed to the lines section's own width (the
  // `@container` below), not to the viewport: the card is narrower than the
  // viewport by the navigation and the sidebar zone, and the full row (~1 000 px
  // with the gaps and a grouped line's handle and move menu) overflowed it at
  // `md:`. Below the full row a line is two columns of labelled cells, then
  // one; every narrow track may shrink below its content (`minmax(0,1fr)`).
  const removeLabel = t('rfq.detail.modify.remove');
  const gridCols =
    'grid-cols-[minmax(0,1fr)] @min-[30rem]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] @min-[64rem]:grid-cols-[minmax(180px,1fr)_80px_120px_160px_100px_130px_auto]';

  return (
    // Issue #1542 (SALES-16) — no title that repeats the tab's: two sections under it, the
    // request's terms and its lines, inside the tab's one card (Common Region).
    <div className="space-y-(--section-gap)">
      <ModifyTerms
        rfq={rfq}
        unshared={unshared}
        initialDays={initialDays}
        validityInputRef={validityInputRef}
        valuesRef={termsRef}
        onDirtyChange={setTermsDirty}
      />
      <EditorSection title={t('rfq.detail.modify.section.lines')} contentClassName="space-y-3">
        <div className="@container space-y-2">
          {/* Visual column heads only: every control in a line carries its own name. */}
          <div
            aria-hidden="true"
            data-testid="rfq-modify-columns"
            className={cn(
              'hidden gap-3 px-1 text-xs font-medium text-muted-foreground @min-[64rem]:grid',
              gridCols,
            )}
          >
            <span>{t('rfq.detail.modify.product')}</span>
            <span>{t('rfq.detail.modify.quantity')}</span>
            <span>{t('rfq.detail.modify.agreedUnitPrice')}</span>
            <span>{t('rfq.detail.modify.referenceDifference')}</span>
            <span>{t('rfq.detail.reference.column.proposed')}</span>
            <span>{t('rfq.detail.modify.lineTotal')}</span>
            <span />
          </div>
          <LineGroupsEditor<ModifyLineDraft>
            groups={groups.map((group) => ({ key: group.key, name: group.name }))}
            lines={lines}
            disabled={busy}
            createGroupKey={(): string => newKey('group-')}
            labels={groupLabels}
            getLineLabel={(l): string => lineName(l)}
            onChange={(next): void => {
              const ids = new Map(groups.map((group) => [group.key, group.id]));
              setGroups(
                next.groups.map((group) => {
                  const id = ids.get(group.key);
                  return id ? { key: group.key, id, name: group.name } : { key: group.key, name: group.name };
                }),
              );
              setLines(next.lines);
            }}
            renderSummary={(sectionLines): ReactNode => (
              <SectionSummary
                text={summaryText(
                  sectionTotals(
                    sectionLines.map((l) => {
                      const view = modifyLineViewOf(l, storedLineOf(l), currentPrices);
                      return {
                        net: view.typedAgreed !== null && view.qtyNum > 0 ? view.typedAgreed * view.qtyNum : null,
                        reference: view.qtyNum > 0 ? referenceTotalOf(view.reference, view.qtyNum) : null,
                        // A product added here has no rate until the revision is saved.
                        taxRate: rateByProduct.get(l.productId) ?? null,
                      };
                    }),
                    null,
                  ),
                  currency,
                )}
              />
            )}
            renderSectionFooter={(section): ReactNode =>
              section.kind === 'group' && section.key !== null ? (
                <Button variant="ghost" size="sm" onClick={(): void => addLine(section.key)}>
                  {tGroups('lineGroups.addProduct')}
                </Button>
              ) : null
            }
            renderLine={(l, slots): ReactNode => {
              const name = lineName(l);
              // Issue #3700 — the grid and the editor's own slots (a grouped line's handle and
              // *Move to group* menu) are drawn here; the line's cells and its buttons are memoised
              // components whose props keep their identity unless this line changed, so a
              // keystroke draws its own line alone.
              return (
                <div
                  role="group"
                  // A new or switched line has no stored name yet; it is still a
                  // named group, by its position (review fix N7).
                  aria-label={name}
                  // Top-aligned, every cell at least one control tall (h-9) and centred in it: the
                  // minimum badge hangs under the quantity input without moving any cell (U4).
                  // Issue #2002 — where a line wraps onto several rows, a rule parts it from the
                  // line above it (Proximity); the full row needs none.
                  className={cn(
                    'grid items-start gap-3 [div:has(>[role=group])+div>&]:border-t [div:has(>[role=group])+div>&]:pt-3 @min-[64rem]:[div:has(>[role=group])+div>&]:border-t-0 @min-[64rem]:[div:has(>[role=group])+div>&]:pt-0',
                    gridCols,
                  )}
                >
                  <ModifyLineCells
                    line={l}
                    orig={storedLineOf(l)}
                    currentPrices={currentPrices}
                    position={positionOf.get(l) ?? -1}
                    refused={isRefused(l)}
                    // A split line opened with its source line's field, so both compare to that text.
                    openedWith={baselineAgreedByKey.get(l.id ?? l.splitFromId ?? '')}
                    currency={currency}
                    knownProductNames={knownProductNames}
                    updateLine={updateLine}
                    unmark={unmark}
                    prefillAgreed={prefillAgreed}
                    t={t}
                    tGroups={tGroups}
                    format={format}
                  />
                  <div className="flex flex-wrap items-center gap-1 self-end @min-[64rem]:mt-0.5 @min-[64rem]:self-auto">
                    {slots.handle}
                    {slots.moveMenu}
                    <ModifyLineActions
                      lineKey={l.key}
                      name={name}
                      canSplit={Boolean(l.productId) && canSplitLine(Number(l.quantity))}
                      busy={busy}
                      splitLabels={splitLabels}
                      removeLabel={removeLabel}
                      onSplit={setSplitting}
                      onRemove={removeLine}
                    />
                  </div>
                </div>
              );
            }}
          />
        </div>
        {splitLine ? (
          <SplitLineDialog
            lineName={lineName(splitLine)}
            quantity={Number(splitLine.quantity)}
            targets={[
              ...groups.map((group) => ({ key: group.key, name: group.name.trim() || groupLabels.groupName })),
              { key: null, name: groupLabels.ungrouped },
            ]}
            defaultTargetKey={
              splitLine.groupKey !== null && knownGroupKeys.has(splitLine.groupKey) ? splitLine.groupKey : null
            }
            labels={splitLabels}
            onConfirm={confirmSplit}
            onClose={(): void => setSplitting(null)}
          />
        ) : null}
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={(): void => addLine(null)}
          >
            <Plus aria-hidden="true" />
            {t('rfq.detail.modify.addLine')}
          </Button>
        </div>
      </EditorSection>
      {/* Issue #1449 (DS-19) — the one Save stays in view over a long list of lines. */}
      <StickyFormActions
        desktop="sticky"
        dirty={dirty}
        error={saveError ?? (refusedOnForm ? refusalMessage : null)}
        status={saveStatus}
        // While a marked line holds Save back, the note says why (always visible, describes Save).
        note={
          refusedOnForm
            ? tGroups('visibility.refused.hint')
            : unshared
              ? tGroups('share.modify.note')
              : t('rfq.detail.modify.notifiesCustomer')
        }
        primary={
          <Button onClick={(): void => void save()} disabled={busy || refusedOnForm} aria-busy={busy || undefined}>
            {t('rfq.detail.modify.saveRevision')}
          </Button>
        }
      />
    </div>
  );
}

/** One line's derived figures, shared by its row and its section's summary. */
function modifyLineViewOf(
  l: ModifyLineDraft,
  /** The stored line it still is (`storedLineOf`); a split-off line reads the one it came from. */
  orig: AdminRfqItem | undefined,
  currentPrices: CurrentPrices,
): {
  desired: number | null;
  reference: ReferenceView;
  qtyNum: number;
  typedAgreed: number | null;
  lineTotal: number | null;
} {
  const desired = orig ? proposalOf(orig) : null;
  const reference: ReferenceView = orig
    ? referenceViewOf(orig, currentPrices)
    : l.currentPrice === undefined
      ? { kind: 'pending' }
      : l.currentPrice === null
        ? { kind: 'none' }
        : { kind: 'current', price: l.currentPrice };
  const qtyNum = Number(l.quantity);
  const agreedNum = Number(l.agreedUnitPrice);
  const typedAgreed = l.agreedUnitPrice.trim().length > 0 && Number.isFinite(agreedNum) ? agreedNum : null;
  // The line value, `unit × quantity` rounded once (§10.18); a fractional
  // quantity being typed is not a line yet.
  const lineValue = (unit: number): number | null =>
    Number.isInteger(qtyNum) && qtyNum > 0 ? Number(lineAmountHalfUp(unit, qtyNum)) : null;
  const lineTotal = typedAgreed !== null ? lineValue(typedAgreed) : desired !== null ? lineValue(desired) : null;
  return { desired, reference, qtyNum, typedAgreed, lineTotal };
}

type Translate = (key: string, params?: Record<string, string | number>) => string;

/**
 * Issue #3700 — one edit-form line's cells, from the product to the line total. Memoised: every
 * prop is the line's own data, a primitive, or a value that keeps its identity across the card's
 * renders, so a keystroke in another line, or in the request's terms, does not draw this one.
 */
const ModifyLineCells = memo(function ModifyLineCells({
  line: l,
  orig,
  currentPrices,
  position: i,
  refused,
  openedWith,
  currency,
  knownProductNames,
  updateLine,
  unmark,
  prefillAgreed,
  t,
  tGroups,
  format,
}: {
  line: ModifyLineDraft;
  orig: AdminRfqItem | undefined;
  currentPrices: CurrentPrices;
  /** The line's position among all the lines, from 0. */
  position: number;
  /** The last save was refused for this line, and the save would still send it. */
  refused: boolean;
  /** The line's agreed-price field as the card opened it. */
  openedWith: string | undefined;
  currency: string;
  knownProductNames: Record<string, string>;
  updateLine: (key: string, patch: Partial<ModifyLineDraft>) => void;
  unmark: (key: string) => void;
  prefillAgreed: (lines: ReadonlyArray<CustomerPriceLine>) => void;
  t: Translate;
  tGroups: Translate;
  format: RfqNumberFormat;
}): ReactNode {
  const { desired, reference, qtyNum, typedAgreed, lineTotal } = modifyLineViewOf(l, orig, currentPrices);
  // `specs/202-product-visibility-rules/` — a kept or split line is marked as its
  // stored line is (same product only), a picked one as the picker's row was (FR-043);
  // shown while the field holds no price above 0 (Q3). Refused: words and an icon,
  // tied to the product field (FR-041).
  const marked = orig ? orig.noFixedPrice === true : l.noFixedPrice === true;
  const showsMarker = orig
    ? showsNoFixedPriceOnStoredLine(
        marked,
        orig.agreedUnitPrice,
        l.agreedUnitPrice.trim() !== (openedWith ?? '').trim(),
        typedAgreed,
      )
    : showsNoFixedPrice(marked, typedAgreed);
  const refusedId = `rfq-modify-${l.key}-refused`;
  return (
    <>
      {/* The focused product field of a refused line clears the sticky save bar (WCAG 2.4.11). */}
      <div className="min-w-0 space-y-1 [&_input]:scroll-mb-32 @min-[30rem]:col-span-2 @min-[64rem]:col-span-1">
        <ModifyCellLabel>{t('rfq.detail.modify.product')}</ModifyCellLabel>
        <ProductPicker
          mode="select"
          id={`rfq-modify-${l.key}-product`}
          ariaLabel={t('rfq.detail.modify.product')}
          value={l.productId || null}
          knownLabels={knownProductNames}
          showNoFixedPriceMarker
          invalid={refused}
          ariaDescribedBy={refused ? refusedId : undefined}
          onPickProduct={(item): void => {
            if (item.noFixedPrice === true) updateLine(l.key, { noFixedPrice: true });
          }}
          onChange={(v): void => {
            // Switching products invalidates any prior agreed price; clear
            // it and let the price-list value prefill for the new product.
            // The line is no longer the stored row it was: drop its id
            // and variant so the server treats it as a new line.
            updateLine(l.key, {
              id: undefined,
              splitFromId: undefined,
              productId: v ?? '',
              variantId: null,
              agreedUnitPrice: '',
              currentPrice: undefined,
              noFixedPrice: undefined,
            });
            unmark(l.key);
            if (v) prefillAgreed([{ key: l.key, productId: v, variantId: null, quantity: qtyNum }]);
          }}
        />
        {showsMarker ? <NoFixedPriceMarker /> : null}
        {refused ? (
          <p
            id={refusedId}
            data-visibility-refused=""
            className="flex items-start gap-1 text-xs font-medium text-destructive"
          >
            <EyeOff className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span>{tGroups('visibility.line.outside')}</span>
          </p>
        ) : null}
      </div>
      <div className="min-w-0 space-y-1">
        <ModifyCellLabel>{t('rfq.detail.modify.quantity')}</ModifyCellLabel>
        <Input
          type="number"
          min={1}
          max={LINE_QUANTITY_MAX}
          aria-label={t('rfq.detail.modify.quantity')}
          aria-describedby={orig?.minimumWarning ? `rfq-line-${i}-minimum` : undefined}
          value={l.quantity}
          onChange={(e): void => updateLine(l.key, { quantity: e.target.value })}
          className="tabular-nums"
        />
        <MinimumWarningBadge
          id={`rfq-line-${i}-minimum`}
          warning={orig?.minimumWarning}
          packagingUnitName={orig?.packagingUnitName}
        />
      </div>
      <div className="min-w-0">
        <ModifyCellLabel>{t('rfq.detail.modify.agreedUnitPrice')}</ModifyCellLabel>
        <DecimalInput
          places={4}
          min={0}
          aria-label={t('rfq.detail.modify.agreedUnitPrice')}
          value={l.agreedUnitPrice}
          onValueChange={(text): void => updateLine(l.key, { agreedUnitPrice: text })}
          className="tabular-nums"
        />
      </div>
      <div className="min-w-0">
        <ModifyCellLabel>{t('rfq.detail.modify.referenceDifference')}</ModifyCellLabel>
        <div className="flex min-h-9 items-center text-sm" data-testid="rfq-modify-reference">
          <ReferenceDifferenceCell
            view={reference}
            perBaseUnit={Boolean(orig?.packagingUnitName)}
            price={typedAgreed}
            currency={orig?.lineCurrency ?? currency}
          />
        </div>
      </div>
      <div className="min-w-0">
        <ModifyCellLabel>{t('rfq.detail.reference.column.proposed')}</ModifyCellLabel>
        <span className="flex min-h-9 items-center text-sm tabular-nums text-muted-foreground">
          {desired !== null ? format.unitMoney(desired, currency) : '—'}
        </span>
      </div>
      <div className="min-w-0">
        <ModifyCellLabel>{t('rfq.detail.modify.lineTotal')}</ModifyCellLabel>
        <span className="flex min-h-9 items-center text-sm font-medium tabular-nums">
          {lineTotal !== null ? format.money(lineTotal, currency) : '—'}
        </span>
      </div>
    </>
  );
});

/**
 * Issue #3700 — a line's *Split line* and *Remove* buttons, memoised beside its cells: the
 * editor's handle and move menu, drawn anew on every render, sit outside them.
 */
const ModifyLineActions = memo(function ModifyLineActions({
  lineKey,
  name,
  canSplit,
  busy,
  splitLabels,
  removeLabel,
  onSplit,
  onRemove,
}: {
  lineKey: string;
  /** The line's name, for the split button's. */
  name: string;
  canSplit: boolean;
  busy: boolean;
  splitLabels: { action: (context: { name: string }) => string };
  removeLabel: string;
  onSplit: (key: string) => void;
  onRemove: (key: string) => void;
}): ReactNode {
  const splitLabel = canSplit ? splitLabels.action({ name }) : null;
  return (
    <>
      {splitLabel !== null ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-8 w-8"
          aria-label={splitLabel}
          title={splitLabel}
          disabled={busy}
          onClick={(): void => onSplit(lineKey)}
        >
          <Split aria-hidden="true" />
        </Button>
      ) : null}
      <Button variant="ghost" size="sm" onClick={(): void => onRemove(lineKey)}>
        {removeLabel}
      </Button>
    </>
  );
});

/** Issue #3700 — the request's terms as the edit form holds them while they are typed. */
interface ModifyTermsValues {
  headerNote: string;
  expiresInDays: string;
}

/**
 * The edit form's terms — the header note and the validity days — holding their own state, so a
 * keystroke in them re-renders this section alone and none of the lines (issue #3700). The card
 * reads the values through `valuesRef` when it saves, and learns only whether they differ from
 * the stored request (`onDirtyChange`), which changes once, not on every key.
 */
function ModifyTerms({
  rfq,
  unshared,
  initialDays,
  validityInputRef,
  valuesRef,
  onDirtyChange,
}: {
  rfq: AdminRfqDetail;
  /** The quote is not shared yet: the days count from sharing (`specs/192-quote-request-draft-share/`). */
  unshared: boolean;
  /** The validity field as the card opened it. */
  initialDays: string;
  validityInputRef: { current: HTMLInputElement | null };
  valuesRef: { current: ModifyTermsValues };
  onDirtyChange: (dirty: boolean) => void;
}): ReactNode {
  const { language, tPlural } = useTranslationContext();
  const t = useTranslation('core');
  const tGroups = useTranslation('quote_requests');
  const [headerNote, setHeaderNote] = useState(valuesRef.current.headerNote);
  const [expiresInDays, setExpiresInDays] = useState(valuesRef.current.expiresInDays);
  useEffect(() => {
    valuesRef.current = { headerNote, expiresInDays };
  });
  const dirty = headerNote !== (rfq.headerNote ?? '') || expiresInDays.trim() !== initialDays;
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);

  // The deadline field's answers, all about the same date: what saving would
  // set, or — while the field is blank — what leaving it blank keeps. "Blank"
  // and "no deadline" are two of those answers and must not read as one.
  const now = new Date();
  const currentValidity = rfqValidity(rfq.expiresAt, now);
  const typedInput = parseValidityDays(expiresInDays);
  const previewDeadline = deadlineForDays(expiresInDays, now);
  const daysInvalid = typedInput.kind === 'invalid';
  // `specs/192-quote-request-draft-share/` (FR-031, FR-032) — not shared yet:
  // the days, counted from sharing, and no date; blank and 0 are no deadline.
  // Shared: 0 removes the deadline, it never ends validity now.
  const validityHelp = ((): string => {
    if (daysInvalid) return t('rfq.detail.validity.error.days');
    if (unshared) {
      const days = validityDeadlineDays(typedInput.kind === 'days' ? typedInput.days : null);
      return days !== null
        ? tPlural('quote_requests', 'validity.unshared.days', days, { days })
        : tGroups('validity.unshared.none');
    }
    if (previewDeadline !== null) {
      return t('rfq.detail.validity.help.preview', { date: formatDateTime(previewDeadline.toISOString(), language) });
    }
    if (typedInput.kind === 'days') return tGroups('validity.previewNone');
    if (currentValidity.kind === 'none') return t('rfq.detail.validity.help.keepNone');
    return t(
      currentValidity.kind === 'active' ? 'rfq.detail.validity.help.keepActive' : 'rfq.detail.validity.help.keepLapsed',
      { date: formatDateTime(currentValidity.expiresAt, language) },
    );
  })();

  return (
    <EditorSection title={t('rfq.detail.modify.section.terms')} contentClassName="space-y-3">
      <div className="space-y-2">
        <Label htmlFor="modify-note">{t('rfq.detail.modify.headerNote')}</Label>
        <Textarea
          id="modify-note"
          value={headerNote}
          onChange={(e): void => setHeaderNote(e.target.value)}
          rows={2}
        />
      </div>
      {/* The validity deadline sits with the header note because both are
          properties of the request rather than of a line, and both are saved
          by the one "Save revision" button below — re-dating is part of
          re-quoting, not a second thing to remember. */}
      <div className="space-y-1.5">
        <Label htmlFor="modify-expires-in-days" className="flex items-center gap-1.5">
          <CalendarClock className="size-3.5 opacity-70" aria-hidden="true" />
          {unshared ? tGroups('validity.unshared.field') : t('rfq.detail.validity.field')}
        </Label>
        <Input
          id="modify-expires-in-days"
          ref={validityInputRef}
          type="number"
          min={0}
          max={QUOTE_VALIDITY_DAYS_MAX}
          step={1}
          inputMode="numeric"
          className="w-40 tabular-nums"
          value={expiresInDays}
          placeholder={t('rfq.detail.validity.placeholder')}
          aria-describedby="modify-expires-in-days-help"
          aria-invalid={daysInvalid || undefined}
          onChange={(e): void => setExpiresInDays(e.target.value)}
        />
        <p
          id="modify-expires-in-days-help"
          className={cn('text-xs', daysInvalid ? 'text-destructive' : 'text-muted-foreground')}
        >
          {validityHelp}
        </p>
      </div>
    </EditorSection>
  );
}

/**
 * Issue #2002 — a Modify line cell's name, shown where the column heads are not
 * (the lines section too narrow for the full row). Hidden from assistive
 * technology: every control of the line carries its own accessible name.
 */
function ModifyCellLabel({ children }: { children: ReactNode }): ReactNode {
  return (
    <span aria-hidden="true" className="mb-1 block text-xs font-medium text-muted-foreground @min-[64rem]:hidden">
      {children}
    </span>
  );
}

/**
 * The registry loads a route component through a dynamic-import factory and
 * reads its default export (feature 091, FR-013). The named export stays: it is
 * the spelling this module's own code and its tests use.
 */
export default RfqDetail;
