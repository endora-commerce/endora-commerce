import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { AlertCircle, EyeOff, RotateCw, Trash2 } from 'lucide-react';
import {
  ApiError,
  apiClient,
  productVisibilityLineRefusalOf,
  readReturnTo,
  refusedLineKeys,
  useAdminName,
  useAuth,
  withReturnTo,
} from '@endora-commerce/admin-kit/lib';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Combobox,
  FormField,
  Input,
  Label,
  PageHeader,
  TableCell,
  TableHead,
  TableRow,
  Textarea,
} from '@endora-commerce/admin-kit/ui';
import {
  CustomFieldValuesPanel,
  customFieldErrorsOf,
  LineGroupsEditor,
  ProductBrowserDialog,
  ProductBrowserTrigger,
  NoFixedPriceMarker,
  ProductPicker,
  parsePositiveInt,
  productDisplayName,
  StickyFormActions,
  useConfirmDialog,
  type ProductBrowserItem,
  type ProductBrowserRules,
} from '@endora-commerce/admin-kit/components';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { AdminZone } from '@endora-commerce/admin-kit/zones';
import { createPricePrefillQueue, type PricePrefillQueue } from '../lib/price-prefill-queue';
import { resolveCustomerPriceChunk } from '../reference-view.js';
import { SectionSummary, sectionTotals, useQuoteLineGroupLabels, useSectionSummaryText } from '../line-groups.js';
import { quoteNet } from '../quote-totals.js';
import { useRfqNumberFormat } from '../number-format.js';
import { createValidity } from '../validity.js';
import { SHARE_FAILED_CODE, shareRefusalOf, type ShareRefusal } from '../share-refusal.js';
import { baseQuoteShareSentence, shareConfirmMessage, shareCustomerName } from '../share-confirm.js';
import { StickyFormActionsRoom } from '../components/StickyFormActionsRoom.js';
import { BaseQuoteChoice } from '../components/BaseQuoteChoice.js';
import { LINK_MARK, LinkedSentence } from '../components/linked-sentence.js';
import { rfqStatusLabels } from '../lib/labels.js';
import type { RfqDetailArrival } from './rfq-page-notice.js';
import { contactChoosable } from '../parties.js';
import { usePartyCandidates } from '../party-candidates.js';
import { BranchPicker, ContactSelect, PayerSelect, PayerSummary, type ChosenBranch } from '../components/PartyFields.js';
import {
  ERROR_CODES,
  lineAmountHalfUp,
  QUOTE_VALIDITY_DAYS_MAX,
  unitPriceDisplayText,
  adminQuoteRequestCreateDefaultsSchema,
  adminQuoteRequestDerivationDraftSchema,
  type AdminQuoteRequestCreateDefaults,
  type AdminQuoteRequestDerivationDraft,
  type BaseQuoteOnShare,
  type AdminQuoteRequestWarning,
  type OrganizationSalesChannelOption,
  type OrganizationSalesChannelsResponse,
  isUuidShape,
  OPEN_QUOTE_REQUEST_STATUSES,
} from '@endora-commerce/contracts';

/** Whether a base quote is still open (Created from admin, Pending or Approved). */
const baseIsOpen = (status: string): boolean => (OPEN_QUOTE_REQUEST_STATUSES as readonly string[]).includes(status);

/**
 * Admin "create a Quote Request on behalf of a customer" (feature 008 US4).
 *
 * The backend endpoint `POST /api/v1/admin/quote-requests` already exists and
 * validates the org/customer/products; this page is the missing admin UI for
 * it. `specs/199-quote-request-parties/` T044: the customer is chosen branch
 * first — a branch search (`branch-search`) naming each match with its head
 * office — then the contact and the payer from the branch's party candidates.
 * Opened with `customerAccountId`, the customer's Organization is the branch
 * and the customer the contact.
 */

interface AdminCustomerListItem {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  organizationId: string | null;
  organizationName: string | null;
}

/**
 * One quote-request line (feature 145, FR-030). Keyed by its own `key`: one
 * product may be on several lines — in different groups, or twice in one
 * (feature 159, research N-31) — so the picker and the quick search offer a
 * product already a line again. `quantityInput` is kept as typed so an
 * invalid entry stays on screen, marked. `priceSource` says where the agreed
 * price came from: `manual` once the operator has typed in the field, after
 * which no prefill ever overwrites it (FR-033).
 */
interface LineRow {
  /** The line's identity — the grouping editor's, the price prefill's and the row's DOM ids. */
  key: string;
  /** Feature 159 — the group (a group draft's key) the line is in; `null` = ungrouped. */
  groupKey: string | null;
  productId: string;
  sku: string;
  name: string;
  quantityInput: string;
  agreedUnitPrice: string;
  /**
   * `copied` (`specs/219-quote-base-document/`): the agreed price carried from the base quote. Like a
   * typed one it is never prefilled over, until a channel of another currency clears it.
   */
  priceSource: 'resolved' | 'manual' | 'none' | 'copied';
  /**
   * `specs/202-product-visibility-rules/` (FR-043) — the product came with `noFixedPrice`: the
   * line shows the "no fixed price" marker while it has no agreed price above 0 (Q3).
   */
  noFixedPrice: boolean;
  /**
   * `specs/219-quote-base-document/` (FR-004) — a line carried from the base quote: the line it
   * came from, and what the screen shows of it read-only and sends back unchanged. The server
   * copies the variant and the packaging from that line, so neither is sent.
   */
  carried?: CarriedLine;
}

interface CarriedLine {
  readonly baseLineId: string;
  readonly variantLabel: string | null;
  readonly packagingUnitName: string | null;
  readonly packagingUnitBaseQuantity: number | null;
  readonly lineNote: string | null;
  readonly lineDescription: string | null;
}

/**
 * `specs/219-quote-base-document/` — a separator carried from the base quote: a heading before the
 * line `beforeLineKey` (it moves with that line), or at the end of its section when `null` or when
 * that line was removed.
 */
interface CarriedSeparator {
  readonly key: string;
  readonly title: string;
  readonly groupKey: string | null;
  readonly beforeLineKey: string | null;
}

/** The read of the base quote's derivation draft, when the screen was opened with one. */
type BaseDraftState =
  | { readonly status: 'none' }
  | { readonly status: 'loading' }
  | { readonly status: 'failed' }
  | { readonly status: 'notFound' }
  | { readonly status: 'ready'; readonly draft: AdminQuoteRequestDerivationDraft };


/**
 * What another screen may hand this one in the query string when it opens it
 * (feature 143, US10) — all of it optional, and none of it interpreted:
 *
 * - `originType` + `originId`: where the request is being created from. Sent
 *   on the create request as `origin` and otherwise unread. A pair that is not
 *   well-formed is dropped rather than sent, because the request would be
 *   refused for it.
 * - `organizationId`, `customerAccountId`: what to preselect. The organization
 *   narrows the customer search; the customer arrives chosen.
 * - `returnTo`: a path inside this application to go back to — from the Back
 *   link, and after the request is created, when the id of the new request is
 *   handed over in the navigation state as `createdDocument`.
 */
interface OpenedWith {
  origin: { type: string; id: string } | null;
  /** `specs/219-quote-base-document/` — the quote this one is based on (`?baseQuoteId=`); `''` = none. */
  baseQuoteId: string;
  organizationId: string;
  customerAccountId: string;
  returnTo: string | null;
}

const ORIGIN_TYPE = /^[a-z][a-z0-9_]{0,63}$/;

function readOpenedWith(params: URLSearchParams): OpenedWith {
  const type = params.get('originType') ?? '';
  const id = params.get('originId') ?? '';
  return {
    origin: ORIGIN_TYPE.test(type) && isUuidShape(id) ? { type, id } : null,
    baseQuoteId: isUuidShape(params.get('baseQuoteId') ?? '') ? (params.get('baseQuoteId') ?? '') : '',
    organizationId: params.get('organizationId') ?? '',
    customerAccountId: params.get('customerAccountId') ?? '',
    // A path of this application only, by the kit's one rule (`readReturnTo`).
    returnTo: readReturnTo(params),
  };
}

/**
 * Feature 163 (FR-018, T155 §1.5c, security review M1) — the channels an
 * operator may raise the customer's request on: exactly the set the API accepts
 * (`createOnBehalf` refuses anything else with `422 RFQ_SALES_CHANNEL_NOT_ALLOWED`),
 * the Organization's own active channels. Never another active channel, nor the
 * system default: an Organization with no active channel of its own gets an
 * empty list, and the screen says so and sends nothing. The preselection is the
 * only choice when there is one, else none — the operator chooses.
 */
function channelChoices(
  assignment: Pick<OrganizationSalesChannelsResponse['data'], 'assignedSalesChannelIds' | 'options'>,
): { options: OrganizationSalesChannelOption[]; preselected: string } {
  const assigned = new Set(assignment.assignedSalesChannelIds);
  const options = assignment.options.filter((c) => c.active && assigned.has(c.id));
  return { options, preselected: options.length === 1 ? options[0]!.id : '' };
}

/**
 * The quote request's selectability rules for the picker and the quick search (Clarifications).
 * An archived product cannot be quoted (feature 163, owner decision P-3 → A): the browser offers
 * no Archived tab, and the quick search lists archived products refused with the reason, as the
 * order's does (owner decision RFQ-c → B).
 */
const RFQ_PRODUCT_RULES: ProductBrowserRules = {
  initialStatus: 'active',
  blockedTypes: ['grouped', 'bundle'],
  blockArchived: true,
};

/** Feature 159 (research N-31) — nothing is "already added": a product may be a line twice. */
const NO_IDS: readonly string[] = [];

/** An agreed unit price of 0 or more, or `null` when the field holds none. */
function parsePrice(input: string): number | null {
  const trimmed = input.trim();
  if (trimmed === '') return null;
  const n = Number(trimmed);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function productLine(item: ProductBrowserItem, groupKey: string | null, key: string): LineRow {
  return {
    key,
    groupKey,
    productId: item.id,
    sku: item.sku,
    name: productDisplayName(item),
    quantityInput: '1',
    agreedUnitPrice: '',
    priceSource: 'none',
    noFixedPrice: item.noFixedPrice === true,
  };
}

/** `specs/219-quote-base-document/` — a line of the derivation draft as a row of this screen. */
function carriedLine(line: AdminQuoteRequestDerivationDraft['lines'][number]): LineRow {
  return {
    key: `base-${line.baseLineId}`,
    groupKey: line.groupKey,
    productId: line.productId,
    sku: '',
    name: line.productName,
    quantityInput: String(line.quantity),
    agreedUnitPrice: line.agreedUnitPrice === null ? '' : String(line.agreedUnitPrice),
    priceSource: line.agreedUnitPrice === null ? 'none' : 'copied',
    noFixedPrice: false,
    carried: {
      baseLineId: line.baseLineId,
      variantLabel: line.variantLabel,
      packagingUnitName: line.packagingUnitName,
      packagingUnitBaseQuantity: line.packagingUnitBaseQuantity,
      lineNote: line.lineNote,
      lineDescription: line.lineDescription,
    },
  };
}

/**
 * The draft's separators anchored to the line each stands before (`lineIndex` counts the lines of
 * its section in display order; the section's length = after its last line).
 */
function carriedSeparators(draft: AdminQuoteRequestDerivationDraft, rows: readonly LineRow[]): CarriedSeparator[] {
  return draft.separators.map((separator, index) => {
    const section = rows.filter((row) => row.groupKey === separator.groupKey);
    return {
      key: `base-separator-${index}`,
      title: separator.title,
      groupKey: separator.groupKey,
      beforeLineKey: section[separator.lineIndex]?.key ?? null,
    };
  });
}

/**
 * `specs/202-product-visibility-rules/` Q3 — a marked line shows the marker only while it has no
 * agreed price above 0: none yet, 0, or a value that is not a price. Never anything else: the
 * marker decides no action (the share is `allPriced`'s alone).
 */
function showsNoFixedPrice(row: Pick<LineRow, 'noFixedPrice'>, price: number | null): boolean {
  return row.noFixedPrice && !(price !== null && price > 0);
}

/** The panel's starting bag: a new quote request has none. */
const EMPTY_VALUES: Record<string, unknown> = {};

export function RfqCreatePage(): ReactNode {
  const t = useTranslation('core');
  const { language, tPlural } = useTranslationContext();
  // The channel's name in the admin language, picked as every admin surface picks a name map (#2597).
  const adminName = useAdminName();
  const format = useRfqNumberFormat();
  // Feature 175 (FR-019, FR-039) — the request's custom fields, embedded in the
  // form: their bag travels as `customFieldValues` in the create and a refusal
  // is said at the field it names. Their definitions are `custom_fields:read`'s,
  // so without that code the panel is not shown and the create carries none.
  const { hasPermission } = useAuth();
  const canSeeCustomFields = hasPermission('custom_fields:read');
  const [customFieldValues, setCustomFieldValues] = useState<Record<string, unknown>>({});
  const [customFieldErrors, setCustomFieldErrors] = useState<Record<string, string>>({});
  const tGroups = useTranslation('quote_requests');
  const groupLabels = useQuoteLineGroupLabels();
  const summaryText = useSectionSummaryText();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  // Read once: what the page was opened with does not change under the form.
  const [openedWith] = useState(() => readOpenedWith(searchParams));
  // `specs/219-quote-base-document/` (FR-002, FR-004) — opened with a base quote: its derivation
  // draft prefills the form. Nothing is stored until the operator saves.
  const [baseDraft, setBaseDraft] = useState<BaseDraftState>(() =>
    openedWith.baseQuoteId !== '' ? { status: 'loading' } : { status: 'none' },
  );
  const [baseAttempt, setBaseAttempt] = useState(0);
  const draftReady = baseDraft.status === 'ready' ? baseDraft.draft : null;
  /** What the share of the new quote does to the base; `null` while no choice is offered. */
  const [baseChoice, setBaseChoice] = useState<BaseQuoteOnShare | null>(null);
  const [separators, setSeparators] = useState<CarriedSeparator[]>([]);
  /** A channel of another currency cleared the copied prices: said once, in a status line. */
  const [pricesCleared, setPricesCleared] = useState(false);

  /** The origin handed on to `quote_request.create.origin`, where the module that owns it names the record. */
  const originZoneProps = useMemo(
    () => (openedWith.origin ? { originType: openedWith.origin.type, originId: openedWith.origin.id } : null),
    [openedWith.origin],
  );

  // `specs/199-quote-request-parties/` T044 (FR-001, FR-003, FR-004) — the branch first, found by
  // name or tax ID with its head office (branch search); then its contact and its payer, read
  // together from the branch's party candidates. The branch decides everything below it, so it is
  // the first choice (Tesler: the payer and the contacts are derived, not typed).
  const [branch, setBranch] = useState<ChosenBranch | null>(() =>
    isUuidShape(openedWith.organizationId)
      ? { organizationId: openedWith.organizationId, name: '', taxId: null, rootName: null }
      : null,
  );
  const [contactId, setContactId] = useState('');
  const [payerId, setPayerId] = useState('');
  /** Opened with a customer who belongs to no Organization: said, and nothing can be sent. */
  const [openedWithoutOrg, setOpenedWithoutOrg] = useState(false);

  // Opened with a customer already chosen: read the row once — its Organization is the branch and
  // the customer the contact, unless the operator has chosen meanwhile.
  useEffect(() => {
    if (!openedWith.customerAccountId) return undefined;
    let alive = true;
    void apiClient
      .get<{ data: AdminCustomerListItem }>(`/api/v1/admin/customers/${openedWith.customerAccountId}`)
      .then((res) => {
        if (!alive) return;
        const row = res.data;
        if (!row.organizationId) {
          setOpenedWithoutOrg(true);
          return;
        }
        const organizationId = row.organizationId;
        setBranch((current) => current ?? { organizationId, name: row.organizationName ?? '', taxId: null, rootName: null });
        setContactId((current) => (current === '' ? row.id : current));
      })
      .catch(() => {
        // Left unchosen; the branch search still finds the customer's branch.
      });
    return (): void => {
      alive = false;
    };
  }, [openedWith.customerAccountId]);

  // Feature 163 (T155 §1.5c) — the channel the request is raised on, chosen
  // among the customer's Organization's active channels. Empty options: the
  // Organization has no active channel, and nothing is sent. While they are
  // being read nothing can be sent either: until the answer is in, the screen
  // cannot tell an Organization whose channels it will offer from one it cannot.
  // When the read fails or is refused (a network error, a server error) the
  // screen says so with a retry and nothing is sent: the server checks the
  // channel even when none is named (owner decision 2026-10-29 "A"), so a blind
  // request would only be refused, or land on a channel nobody chose. The alert
  // stays while a retry is in flight, its button inert.
  const [channelOptions, setChannelOptions] = useState<OrganizationSalesChannelOption[] | null>(null);
  const [channelsLoading, setChannelsLoading] = useState(false);
  const [channelsFailed, setChannelsFailed] = useState(false);
  const [channelsAttempt, setChannelsAttempt] = useState(0);
  const [salesChannelId, setSalesChannelId] = useState('');
  // The Organization the options and the choice were read for: until the new
  // customer's channels are in, the previous customer's channel is no channel.
  const [channelsFor, setChannelsFor] = useState('');
  const organizationId = branch?.organizationId ?? '';
  const chosenChannelId = organizationId !== '' && channelsFor === organizationId ? salesChannelId : '';
  const channelRef = useRef(chosenChannelId);
  useEffect(() => {
    channelRef.current = chosenChannelId;
  });
  const channelsReadFor = useRef('');
  useEffect(() => {
    // A retry keeps the failure on screen until it is answered; a new Organization starts afresh.
    if (channelsReadFor.current !== organizationId) {
      channelsReadFor.current = organizationId;
      setChannelsFailed(false);
    }
    setChannelOptions(null);
    setSalesChannelId('');
    setChannelsFor('');
    setChannelsLoading(Boolean(organizationId));
    if (!organizationId) return undefined;
    let alive = true;
    void apiClient
      .get<OrganizationSalesChannelsResponse>(`/api/v1/admin/organizations/${organizationId}/sales-channels`)
      .then((res) => {
        if (!alive) return;
        if (!Array.isArray(res.data?.options)) {
          setChannelsFailed(true);
          return;
        }
        const { options, preselected } = channelChoices(res.data);
        setChannelsFailed(false);
        setChannelOptions(options);
        setSalesChannelId(preselected);
        setChannelsFor(organizationId);
      })
      .catch(() => {
        if (alive) setChannelsFailed(true);
      })
      .finally(() => {
        if (alive) setChannelsLoading(false);
      });
    return (): void => {
      alive = false;
    };
  }, [organizationId, channelsAttempt]);
  // The branch's payers and contacts, re-read on the chosen channel (a payer link may hold on one
  // channel only). Until they are in, nothing can be sent: the payer rule cannot be judged.
  const candidates = usePartyCandidates({ organizationId, salesChannelId: chosenChannelId });
  const ready = candidates.status === 'ready' && candidates.organizationId === organizationId ? candidates.data : null;
  // Checkpoint B D-5: while the next answer is read (a channel was chosen), the fields keep the last
  // answer for this branch, marked busy, so nothing jumps under the pointer. Only `ready` is judged
  // and sent.
  const shown =
    ready ??
    (candidates.status === 'loading' && candidates.last !== null && candidates.last.organizationId === organizationId
      ? candidates.last.data
      : null);
  // Checkpoint B CR-2: whether the operator chose the contact and the payer, or the screen did. Each
  // answer has its own preset (R3-R1, US1-3, US1-3a): a payer the screen preset follows the next
  // answer; one the operator picked stays while it is still offered. A pick the answer drops is
  // said in the status line, never dropped in silence.
  const contactPickedRef = useRef(false);
  const payerPickedRef = useRef(false);
  const partiesRef = useRef({ contactId, payerId });
  useEffect(() => {
    partiesRef.current = { contactId, payerId };
  });
  /** Catalogue keys of the picks the last answer dropped (D-5). */
  const [partiesNotices, setPartiesNotices] = useState<Array<'parties.contact.reset' | 'parties.payer.reset'>>([]);
  const pickContact = (next: string): void => {
    contactPickedRef.current = true;
    setContactId(next);
  };
  /** Checkpoint B D-3: the contact is marked invalid only once the operator left it unchosen. */
  const [contactTouched, setContactTouched] = useState(false);
  const pickPayer = (next: string): void => {
    payerPickedRef.current = true;
    setPayerId(next);
  };
  useEffect(() => {
    if (ready === null) return;
    const current = partiesRef.current;
    const notices: Array<'parties.contact.reset' | 'parties.payer.reset'> = [];
    if (!ready.contacts.some((c) => c.customerAccountId === current.contactId && contactChoosable(c.eligibility, false))) {
      if (contactPickedRef.current && current.contactId !== '') {
        notices.push('parties.contact.reset');
        setContactTouched(true);
      }
      contactPickedRef.current = false;
      setContactId('');
    }
    if (!(payerPickedRef.current && ready.candidates.some((c) => c.organizationId === current.payerId))) {
      if (payerPickedRef.current && current.payerId !== '') notices.push('parties.payer.reset');
      payerPickedRef.current = false;
      setPayerId(ready.preset ?? '');
    }
    setPartiesNotices(notices);
    // A branch opened by id is named once its candidates are in.
    setBranch((current) =>
      current !== null && current.organizationId === ready.branch.organizationId && (current.name === '' || current.rootName === null)
        ? {
            organizationId: current.organizationId,
            name: ready.branch.name,
            taxId: ready.branch.taxId,
            rootName: ready.branch.isRoot ? null : (ready.root?.name ?? null),
          }
        : current,
    );
  }, [ready]);
  const chosenContact = ready?.contacts.find((c) => c.customerAccountId === contactId) ?? null;
  const chosenPayer = ready?.candidates.find((c) => c.organizationId === payerId) ?? null;
  /** What the fields show: the fresh answer, or the last one while the next is read. */
  const shownContact = shown?.contacts.find((c) => c.customerAccountId === contactId) ?? null;
  // D-3: no account of the branch may receive the quote, so "choose the contact" cannot be done:
  // the field and the gate say there is none, and how to get one.
  const noContactChoosable = shown !== null && !shown.contacts.some((c) => contactChoosable(c.eligibility, false));
  const contactMissingText = noContactChoosable ? 'parties.contact.noneHelp' : 'parties.contact.required';
  const shownPayer = shown?.candidates.find((c) => c.organizationId === payerId) ?? null;
  /** The buyer the prices and the share question are for: the branch and its chosen contact. */
  const customer = useMemo(
    () =>
      chosenContact !== null && organizationId !== ''
        ? {
            id: chosenContact.customerAccountId,
            organizationId,
            firstName: chosenContact.name ?? '',
            lastName: '',
            email: chosenContact.email,
          }
        : null,
    [chosenContact, organizationId],
  );
  const chooseBranch = (next: ChosenBranch | null): void => {
    setBranch(next);
    setContactId('');
    setPayerId('');
    contactPickedRef.current = false;
    payerPickedRef.current = false;
    setPartiesNotices([]);
    setContactTouched(false);
  };

  // After a create the answer warned about: the request exists, the operator reads the warning.
  // `specs/192-quote-request-draft-share/` (FR-020, US2 #8) — after *Create and share*
  // (`viaShare`) nothing was shared: the operator may open the quote or share it anyway.
  const [created, setCreated] = useState<{
    id: string;
    businessId?: string | undefined;
    version: number;
    warnings: AdminQuoteRequestWarning[];
    viaShare: boolean;
    /** The validity the create sent, as the share question words it — the field may change after. */
    confirmDays: number | null | undefined;
  } | null>(null);
  const [lines, setLines] = useState<LineRow[]>([]);
  const [browserOpen, setBrowserOpen] = useState(false);
  // Feature 159 — the new quote's groups, and where the browser's products go:
  // a group's *Add product* opens it for that group, the page's own controls
  // add to Ungrouped.
  const [groups, setGroups] = useState<Array<{ key: string; name: string }>>([]);
  const [addTarget, setAddTarget] = useState<string | null>(null);
  const groupCounter = useRef(0);
  const itemsId = useId();
  const partiesId = useId();
  const [headerNote, setHeaderNote] = useState('');
  const [expiresInDays, setExpiresInDays] = useState('');
  /**
   * `specs/192-quote-request-draft-share/` (FR-031) — the store's default days
   * prefill the field until the operator touches it. A failed read leaves the
   * field empty and the screen usable, worded as the store's default the server
   * applies; every state is {@link createValidity}'s.
   */
  const [validityTouched, setValidityTouched] = useState(false);
  const [defaultDays, setDefaultDays] = useState<{ status: 'loading' | 'ready' | 'failed'; days: number | null }>({
    status: 'loading',
    days: null,
  });
  useEffect(() => {
    let alive = true;
    apiClient
      .get<{ data: AdminQuoteRequestCreateDefaults }>('/api/v1/admin/quote-requests/create-defaults')
      .then((res) => {
        if (!alive) return;
        // 0 is no deadline, as `null` is (the server already answers 0 as `null`).
        // A reply the contract does not describe says nothing about the default:
        // it is worded as the store's default, as a failed read is.
        const days: unknown = (res?.data as { validityDays?: unknown } | undefined)?.validityDays;
        const parsed = adminQuoteRequestCreateDefaultsSchema.safeParse({ validityDays: days === 0 ? null : days });
        setDefaultDays(parsed.success ? { status: 'ready', days: parsed.data.validityDays } : { status: 'failed', days: null });
      })
      .catch(() => {
        if (alive) setDefaultDays({ status: 'failed', days: null });
      });
    return (): void => {
      alive = false;
    };
  }, []);
  // Derived, not copied into the field: a late answer never overwrites what the
  // operator typed, because once touched the typed value is the one shown.
  const validity = createValidity(defaultDays, validityTouched, expiresInDays);
  const [busy, setBusy] = useState<'save' | 'share' | null>(null);
  /**
   * Set on the first click, before the share question is awaited
   * (`busy` waits for the answer, so no spinner shows while it is open): a second
   * click that lands before the dialog renders starts nothing.
   */
  const started = useRef(false);
  const [error, setError] = useState<string | null>(null);
  /**
   * `specs/202-product-visibility-rules/` (FR-041) — the lines the last create was refused for
   * (`PRODUCT_NOT_IN_VISIBILITY_CATEGORY`), by key. The sentence is `error`'s; these mark the
   * rows, and while one is still on the form the request is not offered again.
   */
  const [refusedKeys, setRefusedKeys] = useState<ReadonlySet<string>>(() => new Set());
  /**
   * The server's sentence of that refusal, apart from `error`: it goes once no marked line is on
   * the form, while any other refusal stays.
   */
  const [refusalMessage, setRefusalMessage] = useState<string | null>(null);
  /** The line whose quantity field takes the focus once the refused create has settled. */
  const [focusLineKey, setFocusLineKey] = useState<string | null>(null);
  const { confirm, confirmDialog } = useConfirmDialog();

  // `specs/219-quote-base-document/` — read the base's derivation draft and prefill the form from it,
  // once. A 404 (unknown, or out of reach: one answer) shows no form; another failure keeps the form
  // unsavable, with a retry.
  const baseApplied = useRef(false);
  useEffect(() => {
    if (openedWith.baseQuoteId === '') return undefined;
    let alive = true;
    setBaseDraft({ status: 'loading' });
    apiClient
      .get<{ data: unknown }>(`/api/v1/admin/quote-requests/${openedWith.baseQuoteId}/derivation-draft`)
      .then((res) => {
        if (!alive) return;
        const parsed = adminQuoteRequestDerivationDraftSchema.safeParse(res?.data);
        if (!parsed.success) {
          console.error('[quote_requests] the derivation draft answered a shape the contract does not describe', { issues: parsed.error.issues });
          setBaseDraft({ status: 'failed' });
          return;
        }
        const draft = parsed.data;
        if (!baseApplied.current) {
          baseApplied.current = true;
          const rows = draft.lines.map(carriedLine);
          setBranch({ organizationId: draft.organizationId, name: '', taxId: null, rootName: null });
          if (draft.customerAccountId !== null) {
            contactPickedRef.current = true;
            setContactId(draft.customerAccountId);
          }
          if (draft.payerOrganizationId !== null) {
            payerPickedRef.current = true;
            setPayerId(draft.payerOrganizationId);
          }
          setHeaderNote(draft.headerNote ?? '');
          setGroups(draft.groups.map((group) => ({ key: group.key, name: group.name })));
          linesRef.current = rows;
          setLines(rows);
          setSeparators(carriedSeparators(draft, rows));
          setBaseChoice(draft.baseQuoteOnShareDefault);
        }
        setBaseDraft({ status: 'ready', draft });
      })
      .catch((error: unknown) => {
        if (!alive) return;
        setBaseDraft(error instanceof ApiError && error.status === 404 ? { status: 'notFound' } : { status: 'failed' });
      });
    return (): void => {
      alive = false;
    };
  }, [openedWith.baseQuoteId, baseAttempt]);

  // The draft's channel, once the branch's channels are in and still one of them: chosen for the
  // operator. A channel the draft dropped (`null`) leaves the existing choice to the operator.
  const baseChannelApplied = useRef(false);
  useEffect(() => {
    if (baseChannelApplied.current || draftReady === null || draftReady.salesChannelId === null) return;
    if (channelsFor !== organizationId || channelOptions === null) return;
    baseChannelApplied.current = true;
    if (channelOptions.some((c) => c.id === draftReady.salesChannelId)) setSalesChannelId(draftReady.salesChannelId);
  }, [draftReady, channelsFor, organizationId, channelOptions]);

  // ---- agreed-price prefill (FR-031…FR-033, research R-11)
  //
  // Every question goes through one queue, which batches them (issue #3742): the
  // lines asked together go in one call of up to 200 lines, at most two calls in
  // flight, and an answer is applied, by line key, only while it is still the
  // line's question. The answer is
  // also refused here when the line's price has been typed by hand in the
  // meantime — the operator may type one while its question is in flight.
  const queueRef = useRef<PricePrefillQueue | null>(null);
  const [resolving, setResolving] = useState<ReadonlySet<string>>(() => new Set());
  const markResolving = useCallback((key: string, on: boolean): void => {
    setResolving((prev) => {
      if (prev.has(key) === on) return prev;
      const next = new Set(prev);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);
  // Issue #3742 — the lines whose price could not be loaded (retries spent, or refused): said
  // on the line with *Try again*, never taken for "no price yet". Any new question clears it.
  const [priceFailed, setPriceFailed] = useState<ReadonlySet<string>>(() => new Set());
  const markPriceFailed = useCallback((key: string, on: boolean): void => {
    setPriceFailed((prev) => {
      if (prev.has(key) === on) return prev;
      const next = new Set(prev);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);

  useEffect(() => {
    const queue = createPricePrefillQueue({
      fetch: async (batch) => {
        // Feature 160 — the price explanation, through the quote detail page's chunk call
        // (issue #943), naming the Organization beside the customer account. A failure
        // rejects, for the queue to retry; the answers come back by line key.
        const answers = await resolveCustomerPriceChunk(
          {
            customerAccountId: batch.buyer.customerId,
            organizationId: batch.buyer.organizationId,
            salesChannelId: batch.buyer.salesChannelId ?? null,
          },
          batch.lines,
        );
        return new Map([...answers].map(([key, price]) => [key, price?.amount ?? null]));
      },
      onFailure: (key) => {
        markResolving(key, false);
        markPriceFailed(key, true);
      },
      onResult: (key, amount) => {
        markResolving(key, false);
        setLines((prev) =>
          prev.map((row) =>
            row.key === key && row.priceSource !== 'manual'
              ? {
                  ...row,
                  // The resolver's unit price, unrounded (owner ruling of 2026-10-25).
                  agreedUnitPrice: amount === null ? '' : unitPriceDisplayText(amount),
                  priceSource: amount === null ? 'none' : 'resolved',
                }
              : row,
          ),
        );
      },
    });
    queueRef.current = queue;
    return (): void => {
      queue.dispose();
      queueRef.current = null;
    };
  }, [markResolving, markPriceFailed]);

  /** Ask for a line's price, when it may be prefilled at all; otherwise drop any question it had. */
  const prefill = useCallback(
    (row: Pick<LineRow, 'key' | 'productId' | 'quantityInput' | 'priceSource'>, cust: { id: string; organizationId: string } | null): void => {
      const queue = queueRef.current;
      if (!queue) return;
      // A failure answered the line's previous question; whatever it asks now, it is no longer said.
      markPriceFailed(row.key, false);
      const quantity = parsePositiveInt(row.quantityInput);
      // No channel settled yet, no price: a request is never sent without one
      // (owner decision 2026-10-29 "A"), so a channel-less price would answer nothing.
      if (row.priceSource === 'manual' || row.priceSource === 'copied' || quantity === null || !cust?.organizationId || channelRef.current === '') {
        queue.forget(row.key);
        markResolving(row.key, false);
        return;
      }
      queue.request({
        key: row.key,
        productId: row.productId,
        quantity,
        customerId: cust.id,
        organizationId: cust.organizationId,
        // Feature 163 — priced on the channel the request is raised on.
        salesChannelId: channelRef.current,
      });
      markResolving(row.key, true);
    },
    [markResolving, markPriceFailed],
  );

  // A customer change (including the one the page was opened with) clears every
  // price not typed by hand and asks again for the new customer — a previous
  // customer's price never stays on as if it were this one's (research R-11).
  // A channel change does the same (feature 163): a price answers one channel.
  const linesRef = useRef(lines);
  useEffect(() => {
    linesRef.current = lines;
  });
  const pricedForRef = useRef<string | null>(null);
  // `specs/219-quote-base-document/` (research R-08) — a copied price holds while the channel's
  // currency is the base's; a channel of another currency clears it, and that is said.
  // On the base's own channel the quote keeps the base's currency, whatever that channel's default.
  const onBaseChannel = draftReady !== null && draftReady.salesChannelId !== null && chosenChannelId === draftReady.salesChannelId;
  const channelCurrency = onBaseChannel
    ? draftReady.currency
    : (channelOptions?.find((c) => c.id === chosenChannelId)?.defaultCurrency ?? null);
  const copiedPricesHold = draftReady === null || channelCurrency === null || channelCurrency === draftReady.currency;
  useEffect(() => {
    // Identity and organization, not the object: re-reading the same customer is no change.
    const key = `${customer?.id ?? ''}:${customer?.organizationId ?? ''}:${chosenChannelId}`;
    if (pricedForRef.current === key) return;
    pricedForRef.current = key;
    const current = linesRef.current;
    let clearedCopied = false;
    const next = current.map((row) => {
      if (row.priceSource === 'manual' || (row.priceSource === 'copied' && copiedPricesHold)) return row;
      if (row.agreedUnitPrice === '') return row;
      if (row.priceSource === 'copied') clearedCopied = true;
      return { ...row, agreedUnitPrice: '', priceSource: 'none' as const };
    });
    if (next.some((row, index) => row !== current[index])) {
      linesRef.current = next;
      setLines(next);
    }
    if (clearedCopied) setPricesCleared(true);
    for (const row of next) prefill(row, customer);
  }, [customer, chosenChannelId, prefill, copiedPricesHold]);

  /**
   * Append products as lines, in the order given — a product already a line
   * included: it becomes a line of its own (feature 159, research N-31).
   *
   * `linesRef` is advanced at once, so a second add landing before the next
   * render sees the first one's lines, and exactly the rows appended are
   * prefilled. The prefill stays out of the `setLines` updater, which StrictMode
   * runs twice. A browser confirm is applied once (`browserConfirmed`), so two
   * confirms landing in one tick do not add their products twice.
   */
  const lineCounter = useRef(0);
  const appendLines = (products: readonly ProductBrowserItem[], groupKey: string | null = null): void => {
    const added = products.map((p) => productLine(p, groupKey, `line-${(lineCounter.current += 1)}`));
    if (added.length === 0) return;
    linesRef.current = [...linesRef.current, ...added];
    setLines((prev) => [...prev, ...added]);
    for (const row of added) prefill(row, customer);
  };

  // A resolved price answers one quantity; once the quantity is not a valid one it
  // answers nothing, so it is cleared rather than left on screen as current
  // (FR-034 then marks the line). A hand-typed price is the operator's and stays.
  // A valid quantity asks again through `prefill`.
  const setQuantity = (key: string, quantityInput: string): void => {
    const row = lines.find((r) => r.key === key);
    const invalid = parsePositiveInt(quantityInput) === null;
    setLines((prev) =>
      prev.map((r) => {
        if (r.key !== key) return r;
        return invalid && r.priceSource === 'resolved'
          ? { ...r, quantityInput, agreedUnitPrice: '', priceSource: 'none' }
          : { ...r, quantityInput };
      }),
    );
    if (row) prefill({ ...row, quantityInput }, customer);
  };

  // Typing a price makes it the operator's: it is never prefilled again (FR-033).
  const setPrice = (key: string, agreedUnitPrice: string): void => {
    setLines((prev) =>
      prev.map((r) => (r.key === key ? { ...r, agreedUnitPrice, priceSource: 'manual' } : r)),
    );
    queueRef.current?.forget(key);
    markResolving(key, false);
    markPriceFailed(key, false);
  };

  const removeLine = (key: string): void => {
    setLines((prev) => prev.filter((r) => r.key !== key));
    queueRef.current?.forget(key);
    markResolving(key, false);
    markPriceFailed(key, false);
  };

  /**
   * Issue #3742 — *Try again* on a line whose price could not be loaded: the line asks afresh.
   * The button gives way to the loading note, so focus moves to the line's price field — where
   * the operator may also type the price instead.
   */
  const retryPrice = (key: string, priceFieldId: string): void => {
    const row = linesRef.current.find((r) => r.key === key);
    if (row) prefill(row, customer);
    document.getElementById(priceFieldId)?.focus();
  };
  // One confirm per opening of the browser (see `appendLines`).
  const browserConfirmed = useRef(false);
  const openBrowser = (target: string | null): void => {
    browserConfirmed.current = false;
    setAddTarget(target);
    setBrowserOpen(true);
  };

  // Every line is sent; a line with an invalid quantity or a price that is not
  // one blocks both actions rather than being dropped from the request
  // (FR-034). `specs/192-quote-request-draft-share/` (FR-013) — a line with no
  // price yet may be saved; only sharing needs every price (FR-026).
  const parsedLines = lines.map((row) => ({
    row,
    quantity: parsePositiveInt(row.quantityInput),
    price: parsePrice(row.agreedUnitPrice),
    priceInvalid: row.agreedUnitPrice.trim() !== '' && parsePrice(row.agreedUnitPrice) === null,
  }));
  const parsedByKey = new Map(parsedLines.map((l) => [l.row.key, l]));
  const linesSavable = parsedLines.every((l) => l.quantity !== null && !l.priceInvalid);
  const allPriced = parsedLines.every((l) => l.price !== null);
  // Issue #3742 — the unpriced lines whose price could not be loaded, as the gate and the status say.
  const failedPriceCount = parsedLines.filter((l) => l.price === null && priceFailed.has(l.row.key)).length;
  // R3-R1: no preset (several payer links) means no save until the operator picks the payer.
  const partiesChosen = customer !== null && chosenPayer !== null;
  // Exact decimal arithmetic (issue #417).
  const total = Number(
    quoteNet(
      parsedLines.flatMap((l) => (l.quantity !== null && l.price !== null ? [{ price: l.price, quantity: l.quantity }] : [])),
    ),
  );
  // Issue #2001 — the currency the server stamps on every line of the request: the chosen
  // channel's default (`line-currency.ts`). Until a channel is chosen there is none to say,
  // and the amount is said alone, as the section summaries say it.
  // `specs/219-quote-base-document/` — on the base's own channel, the base's currency (research R-08).
  const currency = channelCurrency;
  const money = (amount: number): string => (currency === null ? format.amount(amount) : format.money(amount, currency));
  // Feature 159 — every group needs a name before the request can be created.
  const groupsNamed = groups.every((group) => group.name.trim() !== '');
  const channelChosen = !channelsLoading && !channelsFailed && channelOptions !== null && chosenChannelId !== '';
  const daysInvalid = validity.input.kind === 'invalid';
  // Until the default is known the question could not name the validity the share writes.
  const defaultPending = defaultDays.status === 'loading' && !validityTouched;
  const refusedOnForm = lines.some((row) => refusedKeys.has(row.key));
  // `specs/219-quote-base-document/` — opened with a base: nothing is saved before its draft is in.
  const baseSettled = baseDraft.status === 'none' || baseDraft.status === 'ready';
  const canSave =
    baseSettled &&
    partiesChosen &&
    lines.length > 0 &&
    linesSavable &&
    groupsNamed &&
    channelChosen &&
    !daysInvalid &&
    !refusedOnForm &&
    busy === null &&
    !created;
  const canShare = canSave && allPriced && !defaultPending;
  /** What the create sends as `expiresInDays`; absent = the store's default, applied by the server. */
  const daysPayload = validity.payload;
  // In display order: each group's lines, then the ungrouped ones.
  const knownGroups = new Set(groups.map((group) => group.key));
  const orderedLines = [
    ...groups.flatMap((group) => parsedLines.filter((l) => l.row.groupKey === group.key)),
    ...parsedLines.filter((l) => l.row.groupKey === null || !knownGroups.has(l.row.groupKey)),
  ];

  /**
   * `specs/219-quote-base-document/` — the carried separators as the create sends them: before the
   * line each is anchored to, counted within that line's section; one whose line was removed goes to
   * the end of its own section, and one of a group no longer on the form is dropped.
   */
  const sectionOf = (groupKey: string | null): string | null => (groupKey !== null && knownGroups.has(groupKey) ? groupKey : null);
  const separatorsPayload = separators.flatMap((separator) => {
    const anchor = separator.beforeLineKey === null ? undefined : orderedLines.find((l) => l.row.key === separator.beforeLineKey);
    const groupKey = anchor ? sectionOf(anchor.row.groupKey) : separator.groupKey;
    if (groupKey !== null && !knownGroups.has(groupKey)) return [];
    const section = orderedLines.filter((l) => sectionOf(l.row.groupKey) === groupKey);
    const lineIndex = anchor ? section.indexOf(anchor) : section.length;
    return [{ title: separator.title, groupKey, lineIndex }];
  });
  /** The separators drawn at the end of a section: anchored there, or to a line no longer on it. */
  const trailingSeparators = (groupKey: string | null): CarriedSeparator[] =>
    separators.filter(
      (separator) =>
        (separator.beforeLineKey === null || !lines.some((row) => row.key === separator.beforeLineKey)) &&
        (separator.groupKey === groupKey || (groupKey === null && separator.groupKey !== null && !knownGroups.has(separator.groupKey))),
    );
  const removeSeparator = (key: string): void => setSeparators((prev) => prev.filter((separator) => separator.key !== key));
  /** The base's outcome, as one more sentence of the share question (`null`: nothing to say). */
  const baseShareSentence =
    draftReady === null
      ? null
      : baseQuoteShareSentence(tGroups, (status) => rfqStatusLabels.label(t, status as never), {
          baseQuote: draftReady.baseQuote,
          choice: baseChoice,
        });

  /** Where the screen goes once the request exists. */
  const leaveFor = (id: string): void => {
    if (openedWith.returnTo) {
      navigate(openedWith.returnTo, { state: { createdDocument: { id } } });
    } else {
      navigate(`/quote-requests/${id}`);
    }
  };

  /**
   * `specs/192-quote-request-draft-share/` (FR-020, US2 #7) — the quote exists
   * but its share was refused: the operator lands on it, an unshared quote, with the
   * refusal said there once. The opener's way back stays on its address.
   */
  const leaveRefused = (id: string, refusal: ShareRefusal): void => {
    const target = `/quote-requests/${id}`;
    const state: RfqDetailArrival = { shareRefusal: refusal, afterCreate: true };
    navigate(openedWith.returnTo ? withReturnTo(target, openedWith.returnTo) : target, { state });
  };

  /**
   * The question before a share — who is told, and the validity written. Before
   * *Create and share* it asks about a quote still to be created; after a create
   * that warned (`existing`), about the quote that now exists, as the detail does.
   */
  const confirmShare = (days: number | null | undefined, existing?: { reference: string }): Promise<boolean> =>
    confirm({
      title: existing ? tGroups('share.confirm.title', { id: existing.reference }) : tGroups('create.confirm.title'),
      // `specs/219-quote-base-document/` — what happens to the base, in a paragraph of its own.
      message: (
        <>
          <p>
            {days === undefined
          ? tGroups('share.confirm.message', {
              customer: shareCustomerName(tGroups, customer),
              validity: tGroups('share.confirm.validityDefault'),
            })
          : shareConfirmMessage(tGroups, (key, count, params) => tPlural('quote_requests', key, count, params), {
              customer: shareCustomerName(tGroups, customer),
              days,
              now: new Date(),
              language,
            })}
          </p>
          {baseShareSentence !== null ? <p className="mt-2">{baseShareSentence}</p> : null}
        </>
      ),
      confirmLabel: existing ? tGroups('share.action') : tGroups('create.share'),
    });

  /** Shares a quote just created; lands on it either way. */
  const shareCreated = async (id: string, version: number): Promise<void> => {
    try {
      await apiClient.post(
        `/api/v1/admin/quote-requests/${id}/share`,
        // `specs/219-quote-base-document/` (FR-055) — the base's status as the question showed it.
        draftReady !== null ? { confirmedBaseQuoteStatus: draftReady.baseQuote.status } : {},
        { headers: { 'If-Match': `"${version}"` } },
      );
      leaveFor(id);
    } catch (err) {
      const refusal = shareRefusalOf(err);
      if (refusal === null) {
        // No envelope to show: the operator gets a sentence, the console the whole failure.
        console.error('[quote_requests] share after create failed without an API refusal', { quoteRequestId: id, error: err });
      }
      leaveRefused(id, refusal ?? { code: SHARE_FAILED_CODE, message: tGroups('share.error'), lines: [] });
    }
  };

  /** Runs `work` once at a time: a click while it runs is dropped. */
  const once = async (work: () => Promise<void>): Promise<void> => {
    if (started.current) return;
    started.current = true;
    try {
      await work();
    } finally {
      started.current = false;
    }
  };

  // `specs/219-quote-base-document/` — the base's stored values, then what the operator changed.
  const sentCustomFields = { ...(draftReady?.customFieldValues ?? {}), ...customFieldValues };
  const submit = (mode: 'save' | 'share'): Promise<void> => once(() => submitNow(mode));
  const submitNow = async (mode: 'save' | 'share'): Promise<void> => {
    if (!customer?.organizationId || !(mode === 'share' ? canShare : canSave)) return;
    if (mode === 'share' && !(await confirmShare(validity.confirmDays))) return;
    setBusy(mode);
    setError(null);
    setCustomFieldErrors({});
    setRefusedKeys(new Set());
    setRefusalMessage(null);
    // The lines in the order `items` sends them: a refusal names them by that index.
    const sentKeys = orderedLines.map((l) => l.row.key);
    try {
      const res = await apiClient.post<{ data: { id: string; businessId?: string; version: number }; warnings?: AdminQuoteRequestWarning[] }>('/api/v1/admin/quote-requests', {
        organizationId: customer.organizationId,
        customerAccountId: customer.id,
        // Always named, the preset included: the payer the operator saw is the one stored.
        ...(chosenPayer !== null ? { payerOrganizationId: chosenPayer.organizationId } : {}),
        salesChannelId: chosenChannelId,
        ...(headerNote.trim() ? { headerNote: headerNote.trim() } : {}),
        ...(daysPayload !== undefined ? { expiresInDays: daysPayload } : {}),
        // Sent only when there is a group: a request without one is unchanged.
        ...(groups.length > 0 ? { groups: groups.map((group) => ({ key: group.key, name: group.name.trim() })) } : {}),
        items: orderedLines.map((l) => ({
          productId: l.row.productId,
          quantity: l.quantity ?? 0,
          // No price yet: the key is left out, never sent as 0 (FR-013).
          ...(l.price !== null ? { agreedUnitPrice: l.price } : {}),
          ...(groups.length > 0
            ? { groupKey: l.row.groupKey !== null && knownGroups.has(l.row.groupKey) ? l.row.groupKey : null }
            : {}),
          // `specs/219-quote-base-document/` (FR-004) — a carried line names the line it came from,
          // and keeps its note and description.
          ...(l.row.carried
            ? {
                baseLineId: l.row.carried.baseLineId,
                ...(l.row.carried.lineNote !== null ? { lineNote: l.row.carried.lineNote } : {}),
                ...(l.row.carried.lineDescription !== null ? { lineDescription: l.row.carried.lineDescription } : {}),
              }
            : {}),
        })),
        ...(separatorsPayload.length > 0 ? { separators: separatorsPayload } : {}),
        ...(draftReady !== null
          ? { baseQuoteRequestId: draftReady.baseQuote.id, ...(baseChoice !== null ? { baseQuoteOnShare: baseChoice } : {}) }
          : {}),
        ...(openedWith.origin ? { origin: openedWith.origin } : {}),
        ...(canSeeCustomFields && Object.keys(sentCustomFields).length > 0 ? { customFieldValues: sentCustomFields } : {}),
      });
      const createdQuote = { id: res.data.id, businessId: res.data.businessId, version: res.data.version };
      // Feature 163 (FR-018) — accepted, but some lines are not available to
      // the customer on the chosen channel: named here before the operator
      // leaves. `specs/192` (OQ-7) — and nothing is shared on the operator's behalf.
      if (res.warnings && res.warnings.length > 0) {
        setCreated({ ...createdQuote, warnings: res.warnings, viaShare: mode === 'share', confirmDays: validity.confirmDays });
      } else if (mode === 'share') {
        await shareCreated(createdQuote.id, createdQuote.version);
      } else {
        leaveFor(createdQuote.id);
      }
    } catch (err) {
      // Only the create can land here: a refused share leaves for the quote.
      setCustomFieldErrors(customFieldErrorsOf(err) ?? {});
      const refusal = productVisibilityLineRefusalOf(err);
      const keys = refusal === null ? new Set<string>() : refusedLineKeys(refusal, sentKeys);
      if (refusal !== null && keys.size > 0) {
        setRefusalMessage(refusal.message);
        setRefusedKeys(keys);
        setFocusLineKey(sentKeys.find((key) => keys.has(key)) ?? null);
      } else {
        // Any other refusal — or one naming no line this screen sent — is said as it is.
        setError(err instanceof ApiError ? err.envelope.error.message : t('rfqCreate.error'));
      }
      // Follow-up to #2291 — the payer list went stale between the read and the save (a link
      // revoked meanwhile): read it again, so the operator picks from what is true now. A payer
      // the new answer drops is reset and said to be, as on a channel change.
      if (err instanceof ApiError && err.envelope.error.code === ERROR_CODES.RFQ_PAYER_NOT_CANDIDATE) candidates.retry();
    } finally {
      setBusy(null);
    }
  };

  // A refused create takes the operator to the first marked line, once the form is usable again.
  useEffect(() => {
    if (focusLineKey === null || busy !== null) return;
    document.getElementById(`${itemsId}-${focusLineKey}-qty`)?.focus();
    setFocusLineKey(null);
  }, [focusLineKey, busy, itemsId]);

  /** *Share with customer* after a create that warned (US2 #8). */
  const shareAfterWarnings = (): Promise<void> => once(shareAfterWarningsNow);
  const shareAfterWarningsNow = async (): Promise<void> => {
    if (!created || busy !== null) return;
    if (!(await confirmShare(created.confirmDays, { reference: created.businessId ?? created.id.slice(0, 8) }))) return;
    setBusy('share');
    try {
      await shareCreated(created.id, created.version);
    } finally {
      setBusy(null);
    }
  };

  const back = openedWith.returnTo
    ? // Opened from elsewhere: the way back leads there, and says only "Back".
      { label: t('common.action.back'), to: openedWith.returnTo }
    : { label: t('rfq.list.title'), to: '/quote-requests' };

  // `specs/219-quote-base-document/` (contracts/ui.md §2) — an unknown base, or one out of reach (one
  // answer): said once, and no form.
  if (baseDraft.status === 'notFound') {
    return (
      <div className="mx-auto max-w-3xl">
        <PageHeader title={t('rfqCreate.title')} back={back} />
        <Alert variant="destructive">
          <AlertDescription>{tGroups('base.create.notFound')}</AlertDescription>
        </Alert>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title={draftReady !== null ? tGroups('base.create.title', { id: draftReady.baseQuote.businessId }) : t('rfqCreate.title')}
        back={back}
      />
      {draftReady !== null ? (
        <div className="mb-4 space-y-3">
          <Alert live="polite">
            <AlertDescription>
              {/* The number is a real link to the base quote (ui.md §3). */}
              <p>
                <LinkedSentence sentence={tGroups('base.create.banner', { id: LINK_MARK })} quote={draftReady.baseQuote} />
              </p>
              {/* What the share will do to the base, following the choice below (final review, item 8). */}
              <p className="mt-1 font-medium">
                {tGroups(
                  baseChoice === 'close'
                    ? 'base.create.onShare.close'
                    : baseChoice === 'keep_open'
                      ? 'base.create.onShare.keep'
                      : // No choice offered: closed already, or open but not this share's to close (review round 4).
                        baseIsOpen(draftReady.baseQuote.status)
                        ? 'base.share.unchanged'
                        : 'base.create.onShare.closed',
                  { id: draftReady.baseQuote.businessId },
                )}
              </p>
            </AlertDescription>
          </Alert>
          {draftReady.leftOutLines.length > 0 ? (
            <Alert variant="warning" live="polite">
              <AlertDescription>
                {tGroups('base.create.leftOut', {
                  names: draftReady.leftOutLines
                    .map((line) => (line.variantLabel ? `${line.productName} (${line.variantLabel})` : line.productName))
                    .join(', '),
                })}
              </AlertDescription>
            </Alert>
          ) : null}
        </div>
      ) : baseDraft.status === 'failed' ? (
        <Alert variant="destructive" className="mb-4">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>{t('rfq.detail.error.load')}</span>
            <Button className="min-h-11 sm:min-h-8" variant="outline" size="sm" onClick={(): void => setBaseAttempt((n) => n + 1)}>
              {t('rfq.detail.history.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {originZoneProps ? (
        <div className="mb-4 empty:hidden">
          <AdminZone name="quote_request.create.origin" props={originZoneProps} chrome="card" />
        </div>
      ) : null}

      {/* Review round 4 — while a base loads (or failed to), the form takes no input: the arriving
          draft would replace early edits, and early custom field values would be sent though the
          remounted panel shows the base's. A disabled fieldset holds every control at once. */}
      <fieldset disabled={!baseSettled} className="m-0 min-w-0 border-0 p-0">
      <Card className="mb-4">
        <CardHeader>
          {/* The card holds the buyer, the payer and the contact: the quote's parties, this module's own words (owner manual test 2026-12-04). */}
          <CardTitle>{tGroups('parties.section')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          <FormField
            label={tGroups('parties.branch')}
            id="organizationId"
            // `specs/219-quote-base-document/` (FR-009) — a quote based on another one keeps its buyer:
            // a neutral hint (review round 4); the refusal's sentence is kept for a refusal.
            description={openedWith.baseQuoteId !== '' ? tGroups('base.create.buyerFromBase') : undefined}
          >
            {(control) => (
              <BranchPicker
                id={control.id}
                value={branch}
                onChange={chooseBranch}
                ariaDescribedBy={control['aria-describedby']}
                disabled={busy !== null || created !== null || openedWith.baseQuoteId !== ''}
              />
            )}
          </FormField>
          {openedWithoutOrg && branch === null ? (
            <Alert variant="destructive">
              <AlertDescription>{t('rfqCreate.noOrgWarning')}</AlertDescription>
            </Alert>
          ) : null}
          {/* Mounted before it has text, so the read is announced (WCAG 4.1.3). */}
          <p role="status" className="text-sm text-muted-foreground empty:hidden">
            {candidates.status === 'loading'
              ? tGroups('parties.candidates.loading')
              : partiesNotices.map((key) => (
                  <span key={key} className="block">
                    {tGroups(key)}
                  </span>
                ))}
          </p>
          {candidates.status === 'failed' ? (
            // Not read, so no payer rule to judge and nothing sent: said, with a way back.
            <Alert variant="destructive">
              <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
                <span>{tGroups('parties.candidates.error')}</span>
                <Button className="min-h-11 sm:min-h-8" variant="outline" size="sm" onClick={candidates.retry}>
                  {tGroups('parties.retry')}
                </Button>
              </AlertDescription>
            </Alert>
          ) : null}
          {shown !== null ? (
            // One column, as the buyer and channel fields: a half-width select cut a head-office
            // contact's "— Head-office account" note when closed (QA re-walk nit 9).
            <div className="grid gap-4 pt-2" aria-busy={ready === null || undefined}>
              <div className="space-y-1">
                <Label htmlFor="customerAccountId">{tGroups('parties.contact')}</Label>
                <ContactSelect
                  id="customerAccountId"
                  candidates={shown}
                  value={contactId}
                  onChange={pickContact}
                  onBlur={(): void => setContactTouched(true)}
                  mode="create"
                  shared={false}
                  ariaDescribedBy={`${partiesId}-contact-hint`}
                  invalid={contactTouched && contactId === ''}
                  disabled={busy !== null || created !== null}
                />
                <p id={`${partiesId}-contact-hint`} className="text-xs text-muted-foreground">
                  {shownContact?.eligibility === 'no_rollup'
                    ? tGroups('parties.contact.noRollupHint')
                    : contactId === ''
                      ? tGroups(contactMissingText)
                      : null}
                </p>
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${partiesId}-payer`}>{tGroups('parties.payer')}</Label>
                <PayerSelect
                  id={`${partiesId}-payer`}
                  candidates={shown}
                  value={payerId}
                  onChange={pickPayer}
                  ariaDescribedBy={`${partiesId}-payer-hint`}
                  invalid={shownPayer === null}
                  disabled={busy !== null || created !== null}
                />
                {shownPayer === null ? (
                  // R3-R1: several payer links and no preset — said at the field, not only by a disabled save.
                  <p id={`${partiesId}-payer-hint`} className="text-xs text-destructive">
                    {tGroups('parties.payer.required')}
                  </p>
                ) : (
                  <PayerSummary id={`${partiesId}-payer-hint`} payer={shownPayer} />
                )}
              </div>
            </div>
          ) : null}
          {channelsFailed ? (
            // Not read, so nothing to offer and nothing sent: said, with a way back.
            <Alert variant="destructive">
              <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
                <span>{tGroups('parties.create.channelsLoadError')}</span>
                <Button
                  className="min-h-11 sm:min-h-8"
                  variant="outline"
                  size="sm"
                  disabled={channelsLoading}
                  onClick={(): void => setChannelsAttempt((n) => n + 1)}
                >
                  {t('common.action.retry')}
                </Button>
              </AlertDescription>
            </Alert>
          ) : channelOptions !== null && channelOptions.length === 0 ? (
            // Nothing the API would accept (security review M1): said, never papered over.
            <Alert variant="destructive">
              <AlertDescription>{tGroups('parties.create.noChannelWarning')}</AlertDescription>
            </Alert>
          ) : channelOptions !== null ? (
            <div className="space-y-1 pt-2">
              <Label htmlFor="salesChannelId">{t('rfqCreate.field.salesChannel')}</Label>
              <Combobox<string>
                id="salesChannelId"
                ariaLabel={t('rfqCreate.field.salesChannel')}
                options={channelOptions.map((c) => ({
                  value: c.id,
                  label: adminName(c.name, c.code),
                  // 199 FR-021 — the currency the quote is priced in on this channel, beside it.
                  description: c.defaultCurrency
                    ? t('rfqCreate.channelOption', { code: c.code, currency: c.defaultCurrency })
                    : c.code,
                }))}
                value={salesChannelId === '' ? null : salesChannelId}
                onChange={(next): void => setSalesChannelId(next ?? '')}
                placeholder={t('rfqCreate.placeholder.salesChannel')}
                emptyMessage={t('rfqCreate.empty.salesChannels')}
              />
              <p className="text-xs text-muted-foreground">{t('rfqCreate.hint.salesChannel')}</p>
              {/* 199 FR-021 — the currency the quote is priced in: the chosen channel's default one. */}
              {currency !== null ? (
                <p className="text-xs text-muted-foreground">
                  {t('rfqCreate.hint.salesChannelCurrency', { currency })}
                </p>
              ) : null}
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card className="mb-4">
        <CardHeader>
          <CardTitle>{t('rfqCreate.section.items')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <ProductBrowserTrigger onOpen={(): void => openBrowser(null)} />
            <div className="min-w-64 flex-1 space-y-1">
              <Label htmlFor={`${itemsId}-quick-search`}>{t('rfqCreate.items.quickSearch')}</Label>
              <ProductPicker
                mode="select"
                id={`${itemsId}-quick-search`}
                ariaLabel={t('rfqCreate.items.quickSearch')}
                value={null}
                onChange={(): void => {}}
                onPickProduct={(item): void => appendLines([item])}
                rules={RFQ_PRODUCT_RULES}
                includeArchived
                placeholder={t('rfqCreate.placeholder.product')}
                showNoFixedPriceMarker
              />
            </div>
          </div>
          <ProductBrowserDialog
            open={browserOpen}
            title={t('rfqCreate.items.browse')}
            rules={RFQ_PRODUCT_RULES}
            alreadyAddedIds={NO_IDS}
            showNoFixedPriceMarker
            onConfirm={(picked): void => {
              if (browserConfirmed.current) return;
              browserConfirmed.current = true;
              appendLines(picked, addTarget);
              setBrowserOpen(false);
              setAddTarget(null);
            }}
            onCancel={(): void => {
              setBrowserOpen(false);
              setAddTarget(null);
            }}
          />

          {baseDraft.status === 'loading' ? (
            // The base's lines are being read: said, and the form waits for them.
            <div className="space-y-2" aria-hidden={false}>
              <p role="status" className="text-sm text-muted-foreground">
                {t('rfqCreate.loading')}
              </p>
              <div className="h-10 animate-pulse rounded-md bg-muted motion-reduce:animate-none" />
              <div className="h-10 animate-pulse rounded-md bg-muted motion-reduce:animate-none" />
            </div>
          ) : lines.length === 0 && groups.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('rfqCreate.items.empty')}</p>
          ) : (
            <LineGroupsEditor<LineRow>
              layout="table"
              columnCount={4}
              tableHeader={
                <TableRow>
                  <TableHead>{t('rfqCreate.field.product')}</TableHead>
                  <TableHead id={`${itemsId}-qty`} className="w-28">
                    {t('rfqCreate.field.quantity')}
                  </TableHead>
                  <TableHead id={`${itemsId}-price`} className="w-40">
                    {t('rfqCreate.field.agreedUnitPrice')}
                  </TableHead>
                  <TableHead className="w-12">
                    <span className="sr-only">{t('common.action.delete')}</span>
                  </TableHead>
                </TableRow>
              }
              groups={groups}
              lines={lines}
              disabled={busy !== null}
              labels={groupLabels}
              createGroupKey={(): string => {
                // A carried group keeps the base's key: never hand out one already on the form.
                let key = `group-${(groupCounter.current += 1)}`;
                while (groups.some((group) => group.key === key)) key = `group-${(groupCounter.current += 1)}`;
                return key;
              }}
              getLineLabel={(row): string => row.name}
              onChange={(next): void => {
                setGroups(next.groups);
                linesRef.current = next.lines;
                setLines(next.lines);
              }}
              renderSummary={(sectionLines): ReactNode => (
                <SectionSummary
                  text={summaryText(
                    sectionTotals(
                      sectionLines.map((row) => {
                        const parsed = parsedByKey.get(row.key);
                        return {
                          net:
                            parsed && parsed.quantity !== null && parsed.price !== null ? Number(lineAmountHalfUp(parsed.price, parsed.quantity)) : null,
                          reference: null,
                        };
                      }),
                      null,
                    ),
                    currency,
                  )}
                />
              )}
              renderSectionFooter={(section): ReactNode => {
                const trailing = trailingSeparators(section.kind === 'group' ? section.key : null);
                const add =
                  section.kind === 'group' && section.key !== null ? (
                    <Button variant="ghost" size="sm" onClick={(): void => openBrowser(section.key)}>
                      {tGroups('lineGroups.addProduct')}
                    </Button>
                  ) : null;
                if (trailing.length === 0) return add;
                return (
                  <div className="space-y-2">
                    {trailing.map((separator) => (
                      <SeparatorHeading key={separator.key} separator={separator} onRemove={removeSeparator} disabled={busy !== null} />
                    ))}
                    {add}
                  </div>
                );
              }}
              renderLine={(row, slots): ReactNode => {
                  const { quantity, price, priceInvalid } = parsedByKey.get(row.key)!;
                  const rowId = `${itemsId}-${row.key}`;
                  const isResolving = resolving.has(row.key);
                  // Issue #3742 — a price that could not be loaded is not "no price yet": said as a failure.
                  const priceLoadFailed = price === null && !priceInvalid && !isResolving && priceFailed.has(row.key);
                  // No price yet is allowed on an unshared quote (FR-013): said, not flagged as an error.
                  const priceMissing = price === null && !priceInvalid && !isResolving && !priceLoadFailed;
                  const priceNoteShown = priceMissing || priceInvalid || priceLoadFailed;
                  // `specs/202-product-visibility-rules/` (FR-041) — refused: said in words with an
                  // icon, never by colour alone, and tied to the line's first field.
                  const refused = refusedKeys.has(row.key);
                  const qtyDescribedBy = [quantity === null ? `${rowId}-qty-reason` : null, refused ? `${rowId}-refused` : null]
                    .filter((id): id is string => id !== null)
                    .join(' ');
                  const headings = separators.filter((separator) => separator.beforeLineKey === row.key);
                  return (
                    <>
                      <TableCell>
                        {headings.map((separator) => (
                          <SeparatorHeading key={separator.key} separator={separator} onRemove={removeSeparator} disabled={busy !== null} />
                        ))}
                        <div id={`${rowId}-name`} data-line-name className="font-medium">
                          {row.name}
                        </div>
                        {row.sku !== '' ? <div className="font-mono text-xs text-muted-foreground">{row.sku}</div> : null}
                        {row.carried ? <CarriedLineFacts carried={row.carried} /> : null}
                        {showsNoFixedPrice(row, price) ? <NoFixedPriceMarker className="mt-1" /> : null}
                        {refused ? (
                          <p
                            id={`${rowId}-refused`}
                            data-visibility-refused=""
                            className="mt-1 flex items-start gap-1 text-xs font-medium text-destructive"
                          >
                            <EyeOff className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                            <span>{tGroups('visibility.line.outside')}</span>
                          </p>
                        ) : null}
                      </TableCell>
                      <TableCell className="align-top">
                        <SeparatorSpacer count={headings.length} />
                        <Input
                          id={`${rowId}-qty`}
                          // A refused create focuses this field: it clears the sticky bar (WCAG 2.4.11).
                          className="scroll-mb-32"
                          type="text"
                          inputMode="numeric"
                          aria-labelledby={`${itemsId}-qty ${rowId}-name`}
                          aria-invalid={quantity === null || refused || undefined}
                          aria-describedby={qtyDescribedBy === '' ? undefined : qtyDescribedBy}
                          value={row.quantityInput}
                          onChange={(e): void => setQuantity(row.key, e.target.value)}
                        />
                        {quantity === null ? (
                          <p id={`${rowId}-qty-reason`} className="mt-1 text-xs text-destructive">
                            {t('rfqCreate.line.quantityInvalid')}
                          </p>
                        ) : null}
                      </TableCell>
                      <TableCell className="align-top">
                        <SeparatorSpacer count={headings.length} />
                        <Input
                          id={`${rowId}-price`}
                          type="number"
                          min={0}
                          step="0.0001"
                          aria-labelledby={`${itemsId}-price ${rowId}-name`}
                          aria-invalid={priceInvalid || undefined}
                          aria-describedby={priceNoteShown ? `${rowId}-price-reason` : undefined}
                          aria-busy={isResolving || undefined}
                          value={row.agreedUnitPrice}
                          onChange={(e): void => setPrice(row.key, e.target.value)}
                        />
                        {isResolving ? (
                          <p className="mt-1 text-xs text-muted-foreground">{t('rfqCreate.loading')}</p>
                        ) : priceInvalid ? (
                          <p id={`${rowId}-price-reason`} className="mt-1 text-xs text-destructive">
                            {tGroups('create.line.priceInvalid')}
                          </p>
                        ) : priceLoadFailed ? (
                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                            {/* Words and an icon, never colour alone (WCAG 1.4.1). */}
                            <p id={`${rowId}-price-reason`} className="flex items-start gap-1 text-xs font-medium text-destructive">
                              <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                              <span>{tGroups('create.line.priceFailed')}</span>
                            </p>
                            <Button
                              variant="ghost"
                              size="sm"
                              // Named with the line, as its remove button is: one *Try again* per failed row.
                              aria-labelledby={`${rowId}-retry ${rowId}-name`}
                              onClick={(): void => retryPrice(row.key, `${rowId}-price`)}
                            >
                              <RotateCw aria-hidden="true" />
                              <span id={`${rowId}-retry`}>{tGroups('create.line.priceRetry')}</span>
                            </Button>
                          </div>
                        ) : priceMissing ? (
                          <p id={`${rowId}-price-reason`} className="mt-1 text-xs text-muted-foreground">
                            {t('rfqCreate.line.priceMissing')}
                          </p>
                        ) : null}
                      </TableCell>
                      <TableCell className="align-top">
                        <SeparatorSpacer count={headings.length} />
                        <div className="flex items-center gap-1">
                        {slots.handle}
                        {slots.moveMenu}
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-labelledby={`${rowId}-remove ${rowId}-name`}
                          onClick={(): void => removeLine(row.key)}
                        >
                          <Trash2 aria-hidden="true" />
                          <span id={`${rowId}-remove`} className="sr-only">
                            {t('common.action.delete')}
                          </span>
                        </Button>
                        </div>
                      </TableCell>
                    </>
                  );
                }}
            />
          )}
          {/* Issue #3742 — the prices that could not be loaded, said once for the screen reader.
              Mounted before it has text, so the failure is announced (WCAG 4.1.3). */}
          <p role="status" className="text-sm text-muted-foreground empty:hidden">
            {failedPriceCount > 0
              ? tPlural('quote_requests', 'create.line.pricesFailed', failedPriceCount, { count: failedPriceCount })
              : null}
          </p>
          {/* Mounted before it has text, so the clearing is announced (WCAG 4.1.3). */}
          {draftReady !== null ? (
            <p role="status" className="text-sm text-muted-foreground empty:hidden">
              {pricesCleared ? tGroups('base.create.pricesCleared') : null}
            </p>
          ) : null}
          <div className="flex justify-end pt-2 text-sm font-medium">
            {t('rfqCreate.total')}: {money(total)}
          </div>
        </CardContent>
      </Card>

      <Card className="mb-4">
        <CardHeader>
          <CardTitle>{t('rfqCreate.section.options')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="headerNote">{t('rfqCreate.field.headerNote')}</Label>
            <Textarea
              id="headerNote"
              rows={3}
              value={headerNote}
              placeholder={t('rfqCreate.placeholder.headerNote')}
              onChange={(e): void => setHeaderNote(e.target.value)}
            />
          </div>
          {/* `specs/192-quote-request-draft-share/` (FR-031) — the days count from
              sharing, so the store's default can be shown here without committing
              the customer to a date. */}
          <div className="space-y-1">
            <Label htmlFor="expiresInDays">{tGroups('validity.unshared.field')}</Label>
            <Input
              id="expiresInDays"
              className="w-40 tabular-nums"
              type="number"
              min={0}
              max={QUOTE_VALIDITY_DAYS_MAX}
              step={1}
              inputMode="numeric"
              value={validity.value}
              placeholder={
                validity.wording === 'storeDefault'
                  ? tGroups('create.validity.storeDefault.placeholder')
                  : t('rfqCreate.placeholder.expiresInDays')
              }
              aria-invalid={daysInvalid || undefined}
              aria-describedby="expiresInDays-help"
              aria-busy={defaultPending || undefined}
              onChange={(e): void => {
                setValidityTouched(true);
                setExpiresInDays(e.target.value);
              }}
            />
            <p
              id="expiresInDays-help"
              className={daysInvalid ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}
            >
              {daysInvalid
                ? t('rfq.detail.validity.error.days')
                : validity.wording === 'storeDefault'
                  ? tGroups('create.validity.storeDefault.hint', { max: QUOTE_VALIDITY_DAYS_MAX })
                  : tGroups('create.validity.hint', { max: QUOTE_VALIDITY_DAYS_MAX })}
            </p>
          </div>
        </CardContent>
      </Card>

      {canSeeCustomFields ? (
        <div className="mb-4">
          <CustomFieldValuesPanel
            // The base's values arrive with its draft: the panel starts from them once they are in.
            key={draftReady !== null ? 'base' : 'new'}
            chrome="card"
            entityType="quote_request"
            values={draftReady?.customFieldValues ?? EMPTY_VALUES}
            onChange={setCustomFieldValues}
            fieldErrors={customFieldErrors}
            language={language}
          />
        </div>
      ) : null}

      {/* `specs/219-quote-base-document/` (FR-052) — what this quote's share does to its base: chosen
          here when the base is open, its default preselected from the draft; a closed base is said. */}
      {draftReady !== null ? (
        <Card className="mb-4">
          <CardContent>
            {baseChoice !== null ? (
              <BaseQuoteChoice
                baseNumber={draftReady.baseQuote.businessId}
                value={baseChoice}
                onChange={setBaseChoice}
                disabled={busy !== null || created !== null}
              />
            ) : baseIsOpen(draftReady.baseQuote.status) ? (
              <p className="text-sm">{tGroups('base.share.unchanged', { id: draftReady.baseQuote.businessId })}</p>
            ) : (
              <p className="text-sm">
                {tGroups('base.choice.closed', {
                  id: draftReady.baseQuote.businessId,
                  status: rfqStatusLabels.label(t, draftReady.baseQuote.status),
                })}
              </p>
            )}
          </CardContent>
        </Card>
      ) : null}
      </fieldset>

      {created ? (
        <Alert variant="warning" live="assertive" className="mb-4">
          <AlertTitle>{t('rfqCreate.warnings.title')}</AlertTitle>
          <AlertDescription>
            <p>{t('rfqCreate.warnings.description')}</p>
            {created.viaShare ? <p className="mt-1 font-medium">{tGroups('create.warnings.notShared')}</p> : null}
            <ul className="mt-2 list-disc pl-5">
              {created.warnings.map((warning) => (
                <li key={warning.productId}>
                  {lines.find((row) => row.productId === warning.productId)?.name ?? warning.productId}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}

      {/* Issue #1449 (DS-19) — the one action stays in view over a long list of lines; a refused
          create is said beside it, and so is why it is disabled (the order create screen's gate
          hint), as the note that describes it. */}
      {/* Issue #1449 (DS-19) — the actions stay in view over a long list of lines; a refused
          create is said beside them, and so is why *Create and share* is disabled, as the note
          that describes it. `specs/192-quote-request-draft-share/` — *Save without sharing* is the
          outlined secondary, *Create and share* the one filled primary (Von Restorff); sharing
          tells the customer, so it is asked first. */}
      <StickyFormActions
        desktop="sticky"
        error={error ?? (refusedOnForm ? refusalMessage : null)}
        // The refusal's reason holds both create buttons back, so it describes *Save without
        // sharing* too (never a Cancel).
        noteDescribes={refusedOnForm ? 'primary-and-disabled' : 'primary'}
        note={
          created
            ? null
            : refusedOnForm
              ? tGroups('visibility.refused.hint')
              : // Checkpoint B nit: before any branch, the gate says what comes first.
                branch === null
                ? tGroups('parties.branch.required')
                : !channelChosen && (channelOptions?.length ?? 0) > 0
                  ? t('rfqCreate.gate.missingChannel')
                  : // `specs/199-quote-request-parties/` — why Save waits on the parties, beside it too.
                    candidates.status === 'failed'
                    ? tGroups('parties.candidates.error')
                    : ready !== null && chosenContact === null
                      ? tGroups(contactMissingText)
                      : ready !== null && chosenPayer === null
                        ? tGroups('parties.payer.required')
                        : canSave && !allPriced
                          ? tGroups(failedPriceCount > 0 ? 'create.gate.pricesFailed' : 'create.gate.prices')
                          : canSave && defaultPending
                            ? tGroups('create.gate.defaults')
                            : null
        }
        secondary={
          created ? (
            created.viaShare ? (
              <Button variant="outline" disabled={busy !== null} onClick={(): void => leaveFor(created.id)}>
                {t('rfqCreate.warnings.open')}
              </Button>
            ) : null
          ) : (
            <Button
              variant="outline"
              disabled={!canSave}
              aria-busy={busy === 'save' || undefined}
              onClick={(): void => void submit('save')}
            >
              {busy === 'save' ? t('rfqCreate.submitting') : t('rfqCreate.submit')}
            </Button>
          )
        }
        primary={
          created ? (
            created.viaShare ? (
              <Button
                disabled={busy !== null}
                aria-busy={busy === 'share' || undefined}
                onClick={(): void => void shareAfterWarnings()}
              >
                {busy === 'share' ? tGroups('create.sharing') : tGroups('share.action')}
              </Button>
            ) : (
              <Button onClick={(): void => leaveFor(created.id)}>{t('rfqCreate.warnings.open')}</Button>
            )
          ) : (
            <Button
              disabled={!canShare}
              aria-busy={busy === 'share' || undefined}
              onClick={(): void => void submit('share')}
            >
              {busy === 'share' ? tGroups('create.sharing') : tGroups('create.share')}
            </Button>
          )
        }
      />
      {/* Below 1024 px the bar is fixed over the end of the form; this keeps that end reachable. */}
      <StickyFormActionsRoom />
      {confirmDialog}
    </div>
  );
}

/**
 * `specs/219-quote-base-document/` (FR-004) — what a carried line keeps from the base quote, read-only:
 * its variant, its packaging, the customer's note and the representative's description.
 */
function CarriedLineFacts(props: { carried: CarriedLine }): ReactNode {
  const t = useTranslation('quote_requests');
  const { carried } = props;
  return (
    <div className="mt-1 space-y-0.5 text-xs text-muted-foreground">
      {carried.variantLabel !== null ? <div>({carried.variantLabel})</div> : null}
      {carried.packagingUnitName !== null ? (
        <div>
          {t('base.create.packaging', {
            name: carried.packagingUnitName,
            quantity: carried.packagingUnitBaseQuantity ?? '',
          })}
        </div>
      ) : null}
      {carried.lineNote !== null ? <div>{carried.lineNote}</div> : null}
      {carried.lineDescription !== null ? <div className="whitespace-pre-line">{carried.lineDescription}</div> : null}
    </div>
  );
}

/**
 * The height of one carried heading inside a line's first cell; the line's other cells start that much
 * lower, so the quantity and the price sit beside the product, not beside its heading.
 */
const SEPARATOR_BLOCK = 'mb-2 h-14 sm:h-11';

/** Pushes a line's other cells down past the headings drawn above its product. */
function SeparatorSpacer(props: { count: number }): ReactNode {
  return (
    <>
      {Array.from({ length: props.count }, (_, index) => (
        <div key={index} aria-hidden="true" className={SEPARATOR_BLOCK} />
      ))}
    </>
  );
}

/** A separator carried from the base quote: its title as a heading row, and a way to remove it. */
function SeparatorHeading(props: { separator: CarriedSeparator; onRemove: (key: string) => void; disabled: boolean }): ReactNode {
  const t = useTranslation('quote_requests');
  const { separator } = props;
  return (
    <div data-separator="" className={`${SEPARATOR_BLOCK} flex items-center justify-between gap-2 border-b border-border`}>
      <p className="text-sm font-semibold">
        <span className="sr-only">{t('base.create.separator')}: </span>
        {separator.title}
      </p>
      <Button
        variant="ghost"
        size="sm"
        className="min-h-11 sm:min-h-8"
        disabled={props.disabled}
        aria-label={t('base.create.separatorRemove', { title: separator.title })}
        onClick={(): void => props.onRemove(separator.key)}
      >
        <Trash2 aria-hidden="true" />
      </Button>
    </div>
  );
}

/**
 * The registry loads a route component through a dynamic-import factory and
 * reads its default export (feature 091, FR-013). The named export stays: it is
 * the spelling this module's own code and its tests use.
 */
export default RfqCreatePage;
