import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Copy, EyeOff, Info, Split, Trash2 } from 'lucide-react';
import type {
  AdminOrderPreviewMessageCode,
  OrganizationSalesChannelOption,
  OrganizationSalesChannelsResponse,
} from '@endora-commerce/contracts';
import {
  ApiError,
  ApiNetworkError,
  apiClient,
  productVisibilityLineRefusalOf,
  readReturnTo,
  refusedLineKeys,
  useAdminName,
  useAuth,
  useUnsavedChangesPrompt,
  formatMoney,
} from '@endora-commerce/admin-kit/lib';
import {
  Alert,
  AlertDescription,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  Input,
  Label,
  Separator,
  PageHeader,
  Textarea,
  Combobox,
  FormField,
  TableCell,
  TableHead,
  TableRow,
} from '@endora-commerce/admin-kit/ui';
import type { ComboboxOption } from '@endora-commerce/admin-kit/ui';
import {
  CountrySelect,
  CustomFieldValuesPanel,
  customFieldErrorsOf,
  LineGroupsEditor,
  ProductBrowserDialog,
  ProductBrowserTrigger,
  ProductPicker,
  SplitLineDialog,
  canSplitLine,
  parsePositiveInt,
  productDisplayName,
  splitLineInto,
  StickyFormActions,
  type ProductBrowserItem,
  type ProductBrowserRules,
} from '@endora-commerce/admin-kit/components';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { RouteTabsZone } from '@endora-commerce/admin-kit/zones';
import {
  OrderSectionSummary,
  orderSectionTotals,
  useOrderLineGroupLabels,
  useOrderSectionSummaryText,
  useOrderSplitLineLabels,
} from '../line-groups.js';
import { orderTotalRows, type OrderAmounts } from '../order-total-rows.js';
import { OrderLineVariantSelect } from '../components/OrderLineVariantSelect.js';
import { isUuidShape } from '@endora-commerce/contracts';

/**
 * One order line (feature 145, FR-022). Keyed by its own `key`: one product may be
 * on several lines — in different groups, or twice in one (feature 159, research
 * N-31) — so the picker and the quick search offer a product already a line again.
 * `quantityInput` is what the operator typed — kept as text so an invalid entry
 * stays on screen, marked, instead of being coerced away.
 */
interface ItemRow {
  /** The line's identity — the grouping editor's, the preview lookup's and the row's DOM ids. */
  key: string;
  /** Feature 159 — the group (a group draft's `key`) the line is in; `null` = ungrouped. */
  groupKey: string | null;
  productId: string;
  sku: string;
  name: string;
  quantityInput: string;
  /** Issue #3558 — sold in variants: the line cannot be ordered before one is chosen. */
  needsVariant: boolean;
  variantId: string | null;
}

/** The order's selectability rules for the picker and the quick search (Clarifications). */
/**
 * An archived product cannot be ordered whatever its status,
 * so it is refused on its own, beside `inactive`.
 */
const ORDER_PRODUCT_RULES: ProductBrowserRules = {
  initialStatus: 'active',
  blockedTypes: ['grouped', 'bundle'],
  blockedStatuses: ['inactive'],
  blockArchived: true,
};

// Members of `ADMIN_ORDER_PREVIEW_MESSAGE_PRECEDENCE`, named rather than taken by
// position: a renamed code then fails to compile instead of remapping a reason.
const ARCHIVED_CODE: AdminOrderPreviewMessageCode = 'PRODUCT_ARCHIVED';
const NOT_VISIBLE_CODE: AdminOrderPreviewMessageCode = 'PRODUCT_NOT_VISIBLE_TO_CUSTOMER';
const NOT_IN_CHANNEL_CODE: AdminOrderPreviewMessageCode = 'PRODUCT_NOT_IN_SALES_CHANNEL';
const BELOW_MINIMUM_CODE: AdminOrderPreviewMessageCode = 'BELOW_MINIMUM_QUANTITY';

/** One preview message, as `messages[]` carries it (`minimum` on `BELOW_MINIMUM_QUANTITY` only). */
interface PreviewMessage {
  productId: string;
  code: string;
  minimum?: number;
}

/**
 * The line reason for a preview message
 * (`contracts/order-preview-unavailability.md` § Consumer mapping): the two
 * assortment/visibility codes carry their own reason, and so does
 * `PRODUCT_ARCHIVED` (issue #829) — the operator can restore the product; feature 155's
 * `BELOW_MINIMUM_QUANTITY` names the minimum it missed (FR-009) — the operator
 * can fix that one by raising the quantity, so it must not read as **No price**;
 * `PRODUCT_NOT_FOUND`, `QUOTE_ONLY` and any code this client does not know read
 * **No price**.
 */
function unavailableReason(message: PreviewMessage | undefined): {
  key: string;
  params?: Record<string, number>;
} {
  if (message?.code === ARCHIVED_CODE) return { key: 'orderCreate.line.archived' };
  if (message?.code === NOT_VISIBLE_CODE) return { key: 'orderCreate.line.notVisible' };
  if (message?.code === NOT_IN_CHANNEL_CODE) return { key: 'orderCreate.line.notInChannel' };
  if (message?.code === BELOW_MINIMUM_CODE) {
    return message.minimum !== undefined
      ? { key: 'orderCreate.line.belowMinimum', params: { minimum: message.minimum } }
      : { key: 'orderCreate.line.belowMinimumUnknown' };
  }
  return { key: 'orderCreate.line.unavailable' };
}

/** Feature 159 (research N-31) — nothing is "already added": a product may be a line twice. */
const NO_IDS: readonly string[] = [];

function productLine(item: ProductBrowserItem, groupKey: string | null, key: string): ItemRow {
  return {
    key,
    groupKey,
    productId: item.id,
    sku: item.sku,
    name: productDisplayName(item),
    quantityInput: '1',
    needsVariant: item.type === 'configurable',
    variantId: null,
  };
}

interface MethodSummary {
  id: string;
  code: string;
  name: Record<string, string>;
  status: string;
  additionalPrice?: number;
  currency?: string | null;
  /** The channels the method is restricted to; empty means every channel. */
  salesChannelIds?: string[];
}

/**
 * The methods an order on `salesChannelId` may use: those bound to that channel
 * and those bound to none, which are offered in every channel. With no channel
 * chosen yet nothing is narrowed — the operator has not said where the order
 * is, and an empty select would read as "this shop has no methods".
 *
 * The server refuses an out-of-channel method on preview and on create; this is
 * what keeps the operator from being offered one in the first place.
 */
export function methodsOfferedInChannel<M extends { salesChannelIds?: string[] }>(
  methods: readonly M[],
  salesChannelId: string,
): M[] {
  if (!salesChannelId) return [...methods];
  return methods.filter((m) => {
    const restrictedTo = m.salesChannelIds ?? [];
    return restrictedTo.length === 0 || restrictedTo.includes(salesChannelId);
  });
}

/**
 * Issue #515 — the channels an operator may place the customer's order on:
 * exactly the set the API accepts (`POST /api/v1/admin/orders` refuses anything
 * else with `422 ORDER_SALES_CHANNEL_NOT_ALLOWED`), the customer's
 * Organization's own active channels. Never another active channel, nor the
 * system default: an Organization with no active channel of its own gets an
 * empty list, and the screen says so and sends nothing.
 *
 * The preselection is the channel the page was opened with when it is one of
 * them, else the only choice when there is one, else none — the operator
 * chooses. A channel handed over in the link that is not allowed is dropped
 * rather than sent blind.
 */
export function orderChannelChoices(
  assignment: Pick<OrganizationSalesChannelsResponse['data'], 'assignedSalesChannelIds' | 'options'>,
  requested: string,
): { options: OrganizationSalesChannelOption[]; preselected: string } {
  const assigned = new Set(assignment.assignedSalesChannelIds);
  const options = assignment.options.filter((c) => c.active && assigned.has(c.id));
  if (requested && options.some((c) => c.id === requested)) return { options, preselected: requested };
  return { options, preselected: options.length === 1 ? options[0]!.id : '' };
}

function toMethodOptions(methods: readonly MethodSummary[], name: AdminName): ComboboxOption<string>[] {
  return methods.map((m) => ({
    value: m.id,
    label: name(m.name, m.code),
    description: m.code,
  }));
}

/**
 * Sales-channel / method names are localized maps, named in the admin's language, any enabled
 * one (`useAdminName`, issue #2602) — not `en-US` first whatever the admin reads.
 */
type AdminName = ReturnType<typeof useAdminName>;

interface AdminCustomerListItem {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  organizationName: string | null;
  /** The customer's Organization — whose channels the order may be placed on (issue #515). */
  organizationId?: string | null;
}

interface AddressSummary {
  id: string;
  recipientName: string;
  street: string;
  city: string;
  postalCode: string;
  country: string;
  isDefault: boolean;
}

/** A new address typed inline on the form. */
interface InlineAddressFields {
  recipientName: string;
  street: string;
  city: string;
  postalCode: string;
  country: string;
  phone: string;
}

/** Per address side: either an existing org address id, or a new inline one. */
type AddressChoice =
  | { mode: 'existing'; id: string }
  | { mode: 'new'; fields: InlineAddressFields; save: boolean };

const EMPTY_INLINE: InlineAddressFields = {
  recipientName: '',
  street: '',
  city: '',
  postalCode: '',
  country: '',
  phone: '',
};

function inlineComplete(f: InlineAddressFields): boolean {
  return (
    f.recipientName.trim().length > 0 &&
    f.street.trim().length > 0 &&
    f.city.trim().length > 0 &&
    f.postalCode.trim().length > 0 &&
    f.country.trim().length === 2
  );
}

function addressComplete(c: AddressChoice): boolean {
  return c.mode === 'existing' ? c.id.trim().length > 0 : inlineComplete(c.fields);
}

/** True when the choice carries something worth copying to the other side. */
function addressHasContent(c: AddressChoice): boolean {
  return c.mode === 'existing'
    ? c.id.trim().length > 0
    : Object.values(c.fields).some((v) => v.trim().length > 0);
}

/** Deep copy of an address choice so the two sides don't share mutable state. */
function cloneAddressChoice(c: AddressChoice): AddressChoice {
  return c.mode === 'existing'
    ? { mode: 'existing', id: c.id }
    : { mode: 'new', fields: { ...c.fields }, save: c.save };
}

interface PreviewLine {
  productId: string;
  variantId?: string | null;
  quantity: number;
  unitPrice: string;
  currency: string;
  lineTotal: number;
  /** Feature 159 — the rate the line is taxed at; a group's VAT is summed from it. */
  taxRate?: number;
  unavailable?: boolean;
}

interface PreviewResponse {
  lines: PreviewLine[];
  summary: OrderAmounts & { currency: string };
  messages: PreviewMessage[];
}

/**
 * What another screen may hand this one in the query string when it opens it
 * (feature 143, US10) — all of it optional, and none of it interpreted:
 *
 * - `originType` + `originId`: where the order is being created from. Sent on
 *   the create request as `origin` and otherwise unread. A pair that is not
 *   well-formed is dropped rather than sent, because the request would be
 *   refused for it.
 * - `organizationId`, `customerAccountId`, `salesChannelId`: what to preselect.
 *   The organization narrows the customer search; the other two arrive chosen.
 * - `returnTo`: a path inside this application to go back to — from the Back
 *   button, and after the order is created, when the id of the new order is
 *   handed over in the navigation state as `createdDocument`.
 */
interface OpenedWith {
  origin: { type: string; id: string } | null;
  organizationId: string;
  customerAccountId: string;
  salesChannelId: string;
  returnTo: string | null;
}

const ORIGIN_TYPE = /^[a-z][a-z0-9_]{0,63}$/;

function readOpenedWith(params: URLSearchParams): OpenedWith {
  const type = params.get('originType') ?? '';
  const id = params.get('originId') ?? '';
  return {
    origin: ORIGIN_TYPE.test(type) && isUuidShape(id) ? { type, id } : null,
    organizationId: params.get('organizationId') ?? '',
    customerAccountId: params.get('customerAccountId') ?? '',
    salesChannelId: params.get('salesChannelId') ?? '',
    // A path of this application only, by the kit's one rule (`readReturnTo`).
    returnTo: readReturnTo(params),
  };
}

const CUSTOMER_SEARCH_DEBOUNCE_MS = 250;
const PREVIEW_DEBOUNCE_MS = 250;

function customerLabel(c: AdminCustomerListItem): string {
  const name = `${c.firstName} ${c.lastName}`.trim();
  return name.length > 0 ? name : c.email;
}

/**
 * Debounced, server-side customer picker. Mirrors the catalog ProductPicker
 * pattern: searches `GET /api/v1/admin/customers?q=…` with a 250 ms debounce,
 * discards stale responses by sequence id, and caches seen rows so the closed
 * input keeps showing the selected customer once the dropdown paginates away.
 */
function CustomerPicker(props: {
  /** The input's id — `FormField`'s, so its label names the picker. */
  id: string;
  value: string | null;
  onChange: (next: string | null) => void;
  /** Narrows the search to one organization's customers, and offers them at once. */
  organizationId?: string;
  /**
   * The chosen customer's Organization, once its row is known — `''` while it
   * is not (issue #515: the order's channels are that Organization's).
   */
  onOrganizationChange: (organizationId: string) => void;
}): ReactNode {
  const t = useTranslation('core');
  const [options, setOptions] = useState<ComboboxOption<string>[]>([]);
  const [cache, setCache] = useState<Map<string, AdminCustomerListItem>>(() => new Map());
  const [searching, setSearching] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seqRef = useRef(0);
  const organizationId = props.organizationId ?? '';

  useEffect(
    () => (): void => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    },
    [],
  );

  const runSearch = useCallback(
    async (query: string, seq: number): Promise<void> => {
      setSearching(true);
      try {
        const params = new URLSearchParams({ page: '1', pageSize: '20', status: 'active' });
        const trimmed = query.trim();
        if (trimmed.length > 0) params.set('q', trimmed);
        if (organizationId) params.set('organizationId', organizationId);
        const res = await apiClient.get<{ data: AdminCustomerListItem[] }>(
          `/api/v1/admin/customers?${params.toString()}`,
        );
        if (seq !== seqRef.current) return;
        setCache((prev) => {
          const next = new Map(prev);
          for (const c of res.data) next.set(c.id, c);
          return next;
        });
        setOptions(
          res.data.map((c) => ({
            value: c.id,
            label: customerLabel(c),
            description: c.organizationName ? `${c.email} · ${c.organizationName}` : c.email,
          })),
        );
      } catch {
        if (seq !== seqRef.current) return;
        setOptions([]);
      } finally {
        if (seq === seqRef.current) setSearching(false);
      }
    },
    [organizationId],
  );

  // Opened with an organization: its customers are offered before anything is typed.
  useEffect(() => {
    if (organizationId) void runSearch('', ++seqRef.current);
  }, [organizationId, runSearch]);

  // Opened with a customer already chosen: read it once, for its name.
  const initialValue = useRef(props.value);
  useEffect(() => {
    const id = initialValue.current;
    if (!id) return;
    let alive = true;
    void apiClient
      .get<{ data: AdminCustomerListItem }>(`/api/v1/admin/customers/${id}`)
      .then((res) => {
        if (alive) setCache((prev) => new Map(prev).set(res.data.id, res.data));
      })
      .catch(() => {
        // Left without a name; the search still finds the customer.
      });
    return (): void => {
      alive = false;
    };
  }, []);

  const handleSearchChange = useCallback(
    (query: string): void => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      const seq = ++seqRef.current;
      timerRef.current = setTimeout(() => void runSearch(query, seq), CUSTOMER_SEARCH_DEBOUNCE_MS);
    },
    [runSearch],
  );

  const selected = props.value ? cache.get(props.value) : undefined;
  const selectedOrganizationId = selected?.organizationId ?? '';
  const { onOrganizationChange } = props;
  useEffect(() => {
    onOrganizationChange(selectedOrganizationId);
  }, [selectedOrganizationId, onOrganizationChange]);

  return (
    <Combobox<string>
      id={props.id}
      options={options}
      value={props.value}
      selectedLabel={selected ? customerLabel(selected) : ''}
      onChange={props.onChange}
      onSearchChange={handleSearchChange}
      manualFilter
      loading={searching}
      placeholder={t('orderCreate.placeholder.customer')}
      emptyMessage={searching ? t('orderCreate.loading') : t('orderCreate.empty.customers')}
    />
  );
}

/**
 * One address side (delivery or billing): toggle between picking an existing
 * org address and typing a brand-new one (with an opt-in "save to address
 * book" checkbox). The new address is always snapshotted onto the order; the
 * checkbox controls whether it is also persisted to the org book for reuse.
 */
function AddressPicker(props: {
  idPrefix: string;
  heading: string;
  choice: AddressChoice;
  onChange: (next: AddressChoice) => void;
  options: ComboboxOption<string>[];
  disabled: boolean;
  loading: boolean;
  emptyMessage: string;
  copy?: { label: string; disabled: boolean; onCopy: () => void };
}): ReactNode {
  const t = useTranslation('core');
  const { choice, onChange, idPrefix } = props;

  const setField = (key: keyof InlineAddressFields, value: string): void => {
    if (choice.mode !== 'new') return;
    onChange({ ...choice, fields: { ...choice.fields, [key]: value } });
  };

  // Named by its own label; the address it belongs to comes from the group
  // around it, so the delivery and the billing street are told apart without
  // an id read aloud as their name (issue #1475).
  const inlineField = (key: keyof InlineAddressFields, label: string, required = true): ReactNode => (
    <FormField label={label}>
      <Input
        id={`${idPrefix}-${key}`}
        required={required}
        value={choice.mode === 'new' ? choice.fields[key] : ''}
        onChange={(e): void => setField(key, e.target.value)}
      />
    </FormField>
  );

  const headingId = `${idPrefix}-heading`;
  return (
    <div className="space-y-2" role="group" aria-labelledby={headingId}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* Names the group, and the saved-address picker while that is what the side shows. */}
        <Label
          id={headingId}
          {...(choice.mode === 'existing' ? { htmlFor: `${idPrefix}-existing` } : {})}
        >
          {props.heading}
        </Label>
        {/* Issue #1600 — two toggle buttons in a named group, the pressed one
            saying which source is chosen (as the kit's ViewModeToggle). Pressing
            the source already chosen changes nothing, so a typed address or a
            picked one is never wiped by a second press. */}
        <div className="flex flex-wrap gap-1" role="group" aria-label={t('orderCreate.address.mode.label')}>
          <Button
            type="button"
            size="sm"
            variant={choice.mode === 'existing' ? 'default' : 'outline'}
            aria-pressed={choice.mode === 'existing'}
            disabled={props.disabled}
            onClick={(): void => {
              if (choice.mode !== 'existing') onChange({ mode: 'existing', id: '' });
            }}
          >
            {t('orderCreate.address.mode.existing')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant={choice.mode === 'new' ? 'default' : 'outline'}
            aria-pressed={choice.mode === 'new'}
            onClick={(): void => {
              if (choice.mode !== 'new') onChange({ mode: 'new', fields: { ...EMPTY_INLINE }, save: true });
            }}
          >
            {t('orderCreate.address.mode.new')}
          </Button>
        </div>
      </div>

      {props.copy ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-auto px-0 text-xs"
          disabled={props.copy.disabled}
          onClick={props.copy.onCopy}
        >
          <Copy className="size-3" />
          {props.copy.label}
        </Button>
      ) : null}

      {choice.mode === 'existing' ? (
        <Combobox<string>
          id={`${idPrefix}-existing`}
          options={props.options}
          value={choice.id === '' ? null : choice.id}
          onChange={(next): void => onChange({ mode: 'existing', id: next ?? '' })}
          placeholder={t('orderCreate.placeholder.address')}
          disabled={props.disabled}
          loading={props.loading}
          emptyMessage={props.emptyMessage}
        />
      ) : (
        // No frame of its own: the fields belong to the address group above
        // them, inside the Parties card (Common Region, issue #1498).
        <div className="space-y-3">
          {inlineField('recipientName', t('orderCreate.address.field.recipientName'))}
          {inlineField('street', t('orderCreate.address.field.street'))}
          <div className="grid grid-cols-2 gap-3">
            {inlineField('postalCode', t('orderCreate.address.field.postalCode'))}
            {inlineField('city', t('orderCreate.address.field.city'))}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <FormField label={t('orderCreate.address.field.country')} id={`${idPrefix}-country`}>
              {(control) => (
                <CountrySelect
                  id={control.id}
                  value={choice.mode === 'new' ? choice.fields.country : null}
                  onChange={(code): void => setField('country', code ?? '')}
                />
              )}
            </FormField>
            {inlineField('phone', t('orderCreate.address.field.phone'), false)}
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={choice.save}
              onChange={(e): void => onChange({ ...choice, save: e.target.checked })}
            />
            {t('orderCreate.address.saveToBook')}
          </label>
        </div>
      )}
    </div>
  );
}

/**
 * OrderCreatePage — feature 038 (US3).
 *
 * Lets a sales rep / admin build an order for a customer: pick the customer,
 * sales channel, payment + delivery method, delivery + billing address (pick an
 * existing one or type a new one), and add line items. A live price summary —
 * computed from the chosen customer + channel via the pricing engine — mirrors
 * the cart/checkout totals. On submit the backend creates the order on-behalf
 * and notifies the customer to pay it.
 */
/** The panel's starting bag: a new order has none. */
const EMPTY_VALUES: Record<string, unknown> = {};

export function OrderCreatePage(): ReactNode {
  const t = useTranslation('core');
  const { language } = useTranslationContext();
  const adminName = useAdminName();
  // Feature 175 (FR-017, FR-039) — the order's custom fields, embedded in the
  // form: their bag travels as `customFieldValues` in the create and a refusal
  // is said at the field it names. Their definitions are `custom_fields:read`'s,
  // so without that code the panel is not shown and the create carries none.
  const { hasPermission } = useAuth();
  const canSeeCustomFields = hasPermission('custom_fields:read');
  const [customFieldValues, setCustomFieldValues] = useState<Record<string, unknown>>({});
  const [customFieldErrors, setCustomFieldErrors] = useState<Record<string, string>>({});
  const tGroups = useTranslation('orders');
  const groupLabels = useOrderLineGroupLabels();
  const splitLabels = useOrderSplitLineLabels();
  const summaryText = useOrderSectionSummaryText();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  // Read once: what the page was opened with does not change under the form.
  const [openedWith] = useState(() => readOpenedWith(searchParams));

  const [customerAccountId, setCustomerAccountId] = useState(openedWith.customerAccountId);
  const [organizationId, setOrganizationId] = useState('');
  // Issue #515 — the order's channel, chosen among the customer's
  // Organization's active channels once they are read. Until they are, no
  // channel is chosen: not even the one the link named, which is kept only if
  // it is one of them.
  const [salesChannelId, setSalesChannelId] = useState('');
  const [deliveryMethodId, setDeliveryMethodId] = useState('');
  const [paymentMethodId, setPaymentMethodId] = useState('');
  const [deliveryChoice, setDeliveryChoice] = useState<AddressChoice>({ mode: 'existing', id: '' });
  const [billingChoice, setBillingChoice] = useState<AddressChoice>({ mode: 'existing', id: '' });
  const [customerNote, setCustomerNote] = useState('');
  // In display order: each group's lines, then the ungrouped ones (feature 159).
  const [items, setItems] = useState<ItemRow[]>([]);
  const [browserOpen, setBrowserOpen] = useState(false);
  // Feature 159 — the order's groups, and where the browser's products go (a
  // group's *Add product* opens it for that group; everything else adds to
  // Ungrouped).
  const [groups, setGroups] = useState<Array<{ key: string; name: string }>>([]);
  const [addTarget, setAddTarget] = useState<string | null>(null);
  const groupCounter = useRef(0);
  const lineCounter = useRef(0);
  const newLineKey = (): string => `line-${(lineCounter.current += 1)}`;
  // One confirm per opening of the browser: two confirms landing in one tick
  // must not add their products twice now that a product may be a line twice.
  const browserConfirmed = useRef(false);
  const openBrowser = (target: string | null): void => {
    browserConfirmed.current = false;
    setAddTarget(target);
    setBrowserOpen(true);
  };
  // Feature 159 (research N-33) — the line whose *Split line* dialog is open.
  const [splitting, setSplitting] = useState<string | null>(null);
  const itemsId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);

  // The address the page chose by itself for a customer it was opened with —
  // a selection nobody made is not a draft to warn about.
  const arrivedAddressId = useRef('');
  // The same for the channel: the one the page chose (from the link, or the
  // only one offered), so dropping a link's channel that is not allowed is not
  // a change the operator made either.
  const arrivedChannelId = useRef('');
  const addressIsDraft = (c: AddressChoice): boolean =>
    addressHasContent(c) && !(c.mode === 'existing' && c.id === arrivedAddressId.current);

  // Warn before leaving with a partially-filled order draft. The lines count
  // whether or not **Items** is shown: hiding it (FR-025) keeps them.
  const dirty =
    !submitted &&
    (customerAccountId !== openedWith.customerAccountId ||
      salesChannelId !== arrivedChannelId.current ||
      deliveryMethodId !== '' ||
      paymentMethodId !== '' ||
      customerNote !== '' ||
      addressIsDraft(deliveryChoice) ||
      addressIsDraft(billingChoice) ||
      items.length > 0 ||
      groups.length > 0 ||
      Object.keys(customFieldValues).length > 0);
  useUnsavedChangesPrompt(dirty);

  // Issue #515 — the customer's Organization's channels. `null` while there is
  // no Organization or its channels are being read; empty when it has no
  // active channel, which the screen says, sending nothing. A failed read says
  // so with a retry, and nothing is sent either: the server would only refuse.
  const [channelChoices, setChannelChoices] = useState<OrganizationSalesChannelOption[] | null>(null);
  const [channelsLoading, setChannelsLoading] = useState(false);
  const [channelsFailed, setChannelsFailed] = useState(false);
  const [channelsAttempt, setChannelsAttempt] = useState(0);
  const channelsReadFor = useRef('');
  useEffect(() => {
    // A retry keeps the failure on screen until it is answered; a new Organization starts afresh.
    if (channelsReadFor.current !== organizationId) {
      channelsReadFor.current = organizationId;
      setChannelsFailed(false);
    }
    setChannelChoices(null);
    setSalesChannelId('');
    arrivedChannelId.current = '';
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
        const { options, preselected } = orderChannelChoices(res.data, openedWith.salesChannelId);
        setChannelsFailed(false);
        setChannelChoices(options);
        arrivedChannelId.current = preselected;
        setSalesChannelId(preselected);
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
  }, [organizationId, channelsAttempt, openedWith.salesChannelId]);
  const channelOptions = useMemo<ComboboxOption<string>[]>(
    () =>
      (channelChoices ?? []).map((c) => ({ value: c.id, label: adminName(c.name, c.code), description: c.code })),
    [channelChoices, adminName],
  );
  // The active methods as loaded; the two selects offer the ones the chosen
  // channel offers, so the lists follow the channel select.
  const [paymentMethods, setPaymentMethods] = useState<MethodSummary[]>([]);
  const [deliveryMethods, setDeliveryMethods] = useState<MethodSummary[]>([]);
  const [rejectedPayment, setRejectedPayment] = useState<{ channelId: string; methodId: string } | null>(null);
  const orderCurrency = channelChoices?.find((channel) => channel.id === salesChannelId)?.defaultCurrency;
  const paymentOptions = useMemo(
    () => toMethodOptions(methodsOfferedInChannel(paymentMethods, salesChannelId).filter((method) =>
      !(rejectedPayment?.channelId === salesChannelId && rejectedPayment.methodId === method.id) &&
      (!salesChannelId || Number(method.additionalPrice ?? 0) === 0 ||
      (orderCurrency !== undefined && method.currency === orderCurrency))), adminName),
    [paymentMethods, salesChannelId, orderCurrency, rejectedPayment, adminName],
  );
  const deliveryOptions = useMemo(
    () => toMethodOptions(methodsOfferedInChannel(deliveryMethods, salesChannelId), adminName),
    [deliveryMethods, salesChannelId, adminName],
  );
  // Changing the channel can take the chosen method out of the list. Clear it
  // then, so the form does not go on submitting a method the select no longer
  // shows — the required-field check asks the operator to choose again.
  useEffect(() => {
    if (paymentMethodId && !paymentOptions.some((o) => o.value === paymentMethodId)) {
      setPaymentMethodId('');
    }
  }, [paymentOptions, paymentMethodId]);
  useEffect(() => {
    if (deliveryMethodId && !deliveryOptions.some((o) => o.value === deliveryMethodId)) {
      setDeliveryMethodId('');
    }
  }, [deliveryOptions, deliveryMethodId]);

  // Address lists, refetched whenever the customer changes.
  const [addressOptions, setAddressOptions] = useState<ComboboxOption<string>[]>([]);
  const [addressesLoading, setAddressesLoading] = useState(false);

  // Live pricing preview.
  const [pricedReply, setPricedReply] = useState<{ key: string; value: PreviewResponse } | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewUnavailableKey, setPreviewUnavailableKey] = useState<string | null>(null);
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const [previewCurrencyMismatch, setPreviewCurrencyMismatch] = useState(false);
  const [paymentCurrencyNotice, setPaymentCurrencyNotice] = useState(false);
  const [deliveryCurrencyNotice, setDeliveryCurrencyNotice] = useState(false);
  /**
   * `specs/202-product-visibility-rules/` (FR-037, FR-039) — the lines the preview or the create
   * was refused for (`PRODUCT_NOT_IN_VISIBILITY_CATEGORY`), by key, with the server's sentence.
   * One state, so the sentence is said once: beside the summary for a preview, in the actions'
   * bar for a create. The next preview answer replaces it.
   */
  const [visibilityRefusal, setVisibilityRefusal] = useState<{
    source: 'preview' | 'create';
    message: string;
    keys: ReadonlySet<string>;
  } | null>(null);
  /** The line whose quantity field takes the focus once a refused create has settled. */
  const [focusLineKey, setFocusLineKey] = useState<string | null>(null);
  /** The keys of the lines the next preview sends, in the order it sends them. */
  const pricedKeysRef = useRef<string[]>([]);

  useEffect(() => {
    let alive = true;
    void (async (): Promise<void> => {
      try {
        const [payments, deliveries] = await Promise.all([
          apiClient.get<{ data: MethodSummary[] }>('/api/v1/admin/payment-methods'),
          apiClient.get<{ data: MethodSummary[] }>('/api/v1/admin/delivery-methods'),
        ]);
        if (!alive) return;
        setPaymentMethods(payments.data.filter((m) => m.status === 'active'));
        setDeliveryMethods(deliveries.data.filter((m) => m.status === 'active'));
      } catch (err) {
        if (!alive) return;
        setError(err instanceof ApiError ? err.envelope.error.message : t('orderCreate.loadError'));
      }
    })();
    return (): void => {
      alive = false;
    };
  }, [t]);

  // Load the selected customer's addresses; reset any prior address choices.
  useEffect(() => {
    setDeliveryChoice({ mode: 'existing', id: '' });
    setBillingChoice({ mode: 'existing', id: '' });
    setAddressOptions([]);
    if (!customerAccountId) return;
    let alive = true;
    setAddressesLoading(true);
    void (async (): Promise<void> => {
      try {
        const res = await apiClient.get<{
          data: { organization: AddressSummary[] };
        }>(`/api/v1/admin/customers/${customerAccountId}/addresses`);
        if (!alive) return;
        const toOption = (a: AddressSummary, group: string): ComboboxOption<string> => ({
          value: a.id,
          label: a.isDefault ? `${a.recipientName} ★` : a.recipientName,
          description: `${group} · ${a.street}, ${a.postalCode} ${a.city}, ${a.country}`,
        });
        // The customer's Organization book is the one book an order is placed
        // to (the order service resolves the id against it); the personal
        // address book is gone (`specs/173-b2c-address-book-merge/` release 2).
        const opts = res.data.organization.map((a) =>
          toOption(a, t('orderCreate.address.group.organization')),
        );
        setAddressOptions(opts);
        // Pre-select the org's default (or first) address for both sides.
        const preferred =
          res.data.organization.find((a) => a.isDefault)?.id ?? opts[0]?.value ?? '';
        if (preferred) {
          if (customerAccountId === openedWith.customerAccountId) arrivedAddressId.current = preferred;
          setDeliveryChoice({ mode: 'existing', id: preferred });
          setBillingChoice({ mode: 'existing', id: preferred });
        }
      } catch {
        if (!alive) return;
        setAddressOptions([]);
      } finally {
        if (alive) setAddressesLoading(false);
      }
    })();
    return (): void => {
      alive = false;
    };
  }, [customerAccountId, openedWith.customerAccountId, t]);

  // The lines that may be priced and sent: an invalid quantity keeps its line on
  // screen, marked, and out of both requests (FR-022, FR-026). The preview is
  // asked about the lines only, so moving a line between groups does not
  // re-price; its order is the display order.
  // Keyed on what pricing reads, so a regroup that leaves it unchanged asks
  // the preview nothing. One request line per screen line, a repeated product
  // included (feature 159, research N-31): the preview answers one line each.
  // In display order — each group's lines, then the ungrouped ones — whatever
  // order an edit left the list in.
  const knownGroupKeys = new Set(groups.map((group) => group.key));
  const displayItems = [
    ...groups.flatMap((group) => items.filter((it) => it.groupKey === group.key)),
    ...items.filter((it) => it.groupKey === null || !knownGroupKeys.has(it.groupKey)),
  ];
  const pricedRows = displayItems.flatMap((it) => {
    const quantity = parsePositiveInt(it.quantityInput);
    return quantity === null ? [] : [{ row: it, quantity }];
  });
  const pricingKey = JSON.stringify(
    pricedRows.map(({ row, quantity }) => ({
      productId: row.productId,
      ...(row.variantId !== null ? { variantId: row.variantId } : {}),
      quantity,
    })),
  );
  const validItems = useMemo(
    () => JSON.parse(pricingKey) as Array<{ productId: string; variantId?: string; quantity: number }>,
    [pricingKey],
  );
  const previewKey = JSON.stringify({ customerAccountId, salesChannelId, deliveryMethodId, paymentMethodId, pricingKey });
  const preview = pricedReply?.key === previewKey ? pricedReply.value : null;

  // Runs before the preview's effect in the same commit, so the preview reads the keys of
  // exactly the lines it sends.
  useEffect(() => {
    pricedKeysRef.current = pricedRows.map(({ row }) => row.key);
  });

  // Live pricing preview — debounced; fires whenever the priced inputs change
  // (FR-023: lines, quantities, customer, channel, delivery and payment method).
  useEffect(() => {
    setPricedReply(null);
    setPreviewError(null);
    setPreviewUnavailableKey(null);
    if (!customerAccountId || !salesChannelId || validItems.length === 0) {
      setPreviewLoading(false);
      setPreviewCurrencyMismatch(false);
      setVisibilityRefusal(null);
      return;
    }
    let alive = true;
    const sentKeys = pricedKeysRef.current;
    // Create must wait for the current prices, including during the debounce.
    setPreviewLoading(true);
    const handle = setTimeout(() => {
      void apiClient
        .post<{ data: PreviewResponse }>('/api/v1/admin/orders/preview', {
          customerAccountId,
          salesChannelId,
          ...(deliveryMethodId ? { deliveryMethodId } : {}),
          ...(paymentMethodId ? { paymentMethodId } : {}),
          items: validItems,
        })
        .then((res) => {
          if (!alive) return;
          setPricedReply({ key: previewKey, value: res.data });
          setPreviewCurrencyMismatch(false);
          setVisibilityRefusal(null);
        })
        .catch((err: unknown) => {
          if (!alive) return;
          // A line outside the category (FR-039): the lines are marked and the form stays as it
          // is — a background answer moves no focus.
          const refusal = productVisibilityLineRefusalOf(err);
          if (refusal !== null) {
            setPreviewCurrencyMismatch(false);
            setVisibilityRefusal({ source: 'preview', message: refusal.message, keys: refusedLineKeys(refusal, sentKeys) });
            return;
          }
          setVisibilityRefusal(null);
          // Only a transport failure or a 5xx means the preview was unavailable.
          // A 4xx refusal (including auth) and an unrecognised exception keep Create blocked.
          if (err instanceof ApiNetworkError || (err instanceof ApiError && err.status >= 500 && err.status < 600)) {
            setPreviewUnavailableKey(previewKey);
          }
          const currencyMismatch = err instanceof ApiError && err.envelope.error.code === 'ORDER_CURRENCY_MISMATCH';
          const details = err instanceof ApiError ? err.envelope.error.details as {
            code?: unknown; methodType?: unknown; orderCurrency?: unknown; deliveryMethodCurrency?: unknown;
          } | undefined : undefined;
          const paymentMismatch = currencyMismatch &&
            (details?.code === 'payment_surcharge_currency_mismatch' || details?.methodType === 'payment');
          setPreviewCurrencyMismatch(currencyMismatch);
          setPreviewError(currencyMismatch ? tGroups(paymentMismatch
            ? 'admin.preview.paymentCurrencyMismatch' : 'admin.preview.currencyMismatch') : t('orderCreate.preview.error'));
          if (paymentMismatch && paymentMethodId) {
            setPaymentCurrencyNotice(true);
            setRejectedPayment({ channelId: salesChannelId, methodId: paymentMethodId });
            setPaymentMethodId('');
          } else if (currencyMismatch && details?.deliveryMethodCurrency &&
            details.deliveryMethodCurrency !== details.orderCurrency && deliveryMethodId) {
            setDeliveryCurrencyNotice(true);
            setDeliveryMethodId('');
          }
        })
        .finally(() => {
          if (alive) setPreviewLoading(false);
        });
    }, PREVIEW_DEBOUNCE_MS);
    return (): void => {
      alive = false;
      clearTimeout(handle);
    };
  }, [customerAccountId, salesChannelId, deliveryMethodId, paymentMethodId, validItems, previewKey, previewAttempt, t, tGroups]);

  /**
   * Append products as lines, in the order given — a product already a line
   * included: it becomes a line of its own (feature 159, research N-31) — at the
   * end of `groupKey`'s section (`null` = Ungrouped, which is last, so the end of
   * the list). Keys are made here, outside the updater StrictMode runs twice.
   */
  const appendLines = (products: readonly ProductBrowserItem[], groupKey: string | null = null): void => {
    const added = products.map((p) => productLine(p, groupKey, newLineKey()));
    if (added.length === 0) return;
    setItems((prev) => {
      if (groupKey === null) return [...prev, ...added];
      const lastOfGroup = prev.map((row) => row.groupKey).lastIndexOf(groupKey);
      const at = lastOfGroup >= 0 ? lastOfGroup + 1 : prev.findIndex((row) => row.groupKey === null);
      const index = at < 0 ? prev.length : at;
      return [...prev.slice(0, index), ...added, ...prev.slice(index)];
    });
  };
  const setQuantity = (key: string, quantityInput: string): void =>
    setItems((prev) => prev.map((row) => (row.key === key ? { ...row, quantityInput } : row)));
  const setVariant = (key: string, variantId: string | null): void =>
    setItems((prev) => prev.map((row) => (row.key === key ? { ...row, variantId } : row)));
  const removeLine = (key: string): void => setItems((prev) => prev.filter((row) => row.key !== key));

  // Per-line price lookup for the items table: the preview answers one line per
  // request line, in order, so a screen line reads the answer at its own index —
  // only while that answer is still about its product and quantity, so a line
  // whose quantity just changed shows nothing until its new price arrives.
  const splitRow = splitting !== null ? items.find((row) => row.key === splitting) : undefined;
  const previewIndexByKey = new Map(pricedRows.map(({ row }, index) => [row.key, index]));
  const previewLineOf = (row: ItemRow, quantity: number | null): PreviewLine | undefined => {
    if (quantity === null) return undefined;
    const index = previewIndexByKey.get(row.key);
    const line = index === undefined ? undefined : preview?.lines[index];
    return line && line.productId === row.productId && line.quantity === quantity ? line : undefined;
  };
  const messageByProduct = new Map<string, PreviewMessage>();
  for (const m of preview?.messages ?? []) messageByProduct.set(m.productId, m);
  const translateReason = (reason: ReturnType<typeof unavailableReason>): string =>
    t(reason.key, reason.params);
  // Only a message about a line still on the form blocks submit: a removed
  // line's message lingers until the next preview answers.
  const hasUnavailable = items.some((row) => messageByProduct.has(row.productId));
  // A line refused for the visibility category still on the form holds the create back too.
  const refusedOnForm = visibilityRefusal !== null && items.some((row) => visibilityRefusal.keys.has(row.key));
  // What the preview's alert says: its failure, or the sentence of a refused preview.
  const previewMessage = previewError ?? (visibilityRefusal?.source === 'preview' ? visibilityRefusal.message : null);
  const previewUnavailable = previewUnavailableKey === previewKey && previewError !== null;
  const allQuantitiesValid = validItems.length === items.length;
  const allVariantsChosen = items.every((row) => !row.needsVariant || row.variantId !== null);

  // Every group needs a name before the order can be created (FR-002).
  const groupsNamed = groups.every((group) => group.name.trim() !== '');

  const canSubmit =
    groupsNamed &&
    !!customerAccountId.trim() &&
    !!salesChannelId.trim() &&
    !!deliveryMethodId.trim() &&
    !!paymentMethodId.trim() &&
    addressComplete(deliveryChoice) &&
    addressComplete(billingChoice) &&
    items.length > 0 &&
    allQuantitiesValid &&
    allVariantsChosen &&
    !hasUnavailable &&
    !refusedOnForm &&
    !previewLoading &&
    (preview !== null || previewUnavailable) &&
    (previewError === null || previewUnavailable) &&
    !previewCurrencyMismatch;

  const addressPayload = (
    c: AddressChoice,
    idKey: 'deliveryAddressId' | 'billingAddressId',
    inlineKey: 'deliveryAddress' | 'billingAddress',
  ): Record<string, unknown> => {
    if (c.mode === 'existing') return { [idKey]: c.id.trim() };
    return {
      [inlineKey]: {
        recipientName: c.fields.recipientName.trim(),
        street: c.fields.street.trim(),
        city: c.fields.city.trim(),
        postalCode: c.fields.postalCode.trim(),
        country: c.fields.country.trim().toUpperCase(),
        ...(c.fields.phone.trim() ? { phone: c.fields.phone.trim() } : {}),
        saveToAddressBook: c.save,
      },
    };
  };

  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setCustomFieldErrors({});
    setVisibilityRefusal(null);
    // The lines in the order `items` sends them: a refusal names them by that index.
    const sentKeys = pricedRows.map(({ row }) => row.key);
    // Feature 159 — with groups, each line names its own group (the server
    // places the lines as sent, one order line each: each group's lines, then
    // the ungrouped ones); without, the request is the one it always was.
    const sentItems =
      groups.length > 0
        ? pricedRows.map(({ row, quantity }) => ({
            productId: row.productId,
            ...(row.variantId !== null ? { variantId: row.variantId } : {}),
            quantity,
            groupKey: row.groupKey !== null && knownGroupKeys.has(row.groupKey) ? row.groupKey : null,
          }))
        : validItems;
    try {
      const res = await apiClient.post<{ data: { id: string } }>('/api/v1/admin/orders', {
        customerAccountId: customerAccountId.trim(),
        salesChannelId: salesChannelId.trim(),
        deliveryMethodId: deliveryMethodId.trim(),
        paymentMethodId: paymentMethodId.trim(),
        ...addressPayload(deliveryChoice, 'deliveryAddressId', 'deliveryAddress'),
        ...addressPayload(billingChoice, 'billingAddressId', 'billingAddress'),
        ...(customerNote.trim() ? { customerNote: customerNote.trim() } : {}),
        ...(groups.length > 0 ? { groups: groups.map((group) => ({ key: group.key, name: group.name.trim() })) } : {}),
        items: sentItems,
        ...(openedWith.origin ? { origin: openedWith.origin } : {}),
        ...(canSeeCustomFields && Object.keys(customFieldValues).length > 0 ? { customFieldValues } : {}),
      });
      setSubmitted(true);
      if (openedWith.returnTo) {
        navigate(openedWith.returnTo, { state: { createdDocument: { id: res.data.id } } });
      } else {
        navigate(`/orders/${res.data.id}`);
      }
    } catch (err) {
      setCustomFieldErrors(customFieldErrorsOf(err) ?? {});
      const refusal = productVisibilityLineRefusalOf(err);
      if (refusal !== null) {
        // FR-037 — the sentence in the bar (from `visibilityRefusal`, once), the lines marked,
        // and the operator taken to the first of them.
        const keys = refusedLineKeys(refusal, sentKeys);
        setVisibilityRefusal({ source: 'create', message: refusal.message, keys });
        setFocusLineKey(sentKeys.find((key) => keys.has(key)) ?? null);
      } else {
        setError(err instanceof ApiError ? err.envelope.error.message : t('orderCreate.error'));
      }
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (focusLineKey === null || busy) return;
    document.getElementById(`${itemsId}-${focusLineKey}-qty`)?.focus();
    setFocusLineKey(null);
  }, [focusLineKey, busy, itemsId]);

  const selectField = (
    id: string,
    label: string,
    value: string,
    onChange: (v: string) => void,
    options: ComboboxOption<string>[],
    opts?: { placeholder?: string },
  ): ReactNode => (
    <FormField label={label} id={id}>
      {(control) => (
        <Combobox<string>
          id={control.id}
          options={options}
          value={value === '' ? null : value}
          onChange={(next): void => onChange(next ?? '')}
          placeholder={opts?.placeholder ?? t('orderCreate.placeholder.select')}
          emptyMessage={t('orderCreate.empty.options')}
        />
      )}
    </FormField>
  );

  const addressEmptyMessage = !customerAccountId
    ? t('orderCreate.address.selectCustomerFirst')
    : addressesLoading
      ? t('orderCreate.loading')
      : t('orderCreate.address.none');

  // Items and Order summary need the two inputs pricing needs (FR-021);
  // payment, delivery and addresses do not gate them.
  const canPrice = customerAccountId !== '' && salesChannelId !== '';
  // With the Organization's channels unreadable, or none of them active, the
  // alert beside the field says why; "choose a sales channel" would be wrong.
  const channelBlocked = channelsFailed || (channelChoices !== null && channelChoices.length === 0);
  const gateHint = canPrice || (customerAccountId !== '' && channelBlocked)
    ? null
    : customerAccountId === '' && salesChannelId === ''
      ? t('orderCreate.gate.missingBoth')
      : customerAccountId === ''
        ? t('orderCreate.gate.missingCustomer')
        : t('orderCreate.gate.missingChannel');

  const summaryRow = (label: string, value: number, currency: string, strong = false): ReactNode => (
    <div className={`flex justify-between text-sm ${strong ? 'font-semibold' : ''}`}>
      <span className={strong ? '' : 'text-muted-foreground'}>{label}</span>
      <span>{formatMoney(value, currency, language)}</span>
    </div>
  );

  return (
    <div>
      <PageHeader
        // Issue #1549 (SALES-27) — the way back is the header's back link, as on the order detail:
        // to where the form was opened from, else to the order list by name.
        back={
          openedWith.returnTo
            ? { label: t('common.action.back'), to: openedWith.returnTo }
            : { label: t('orders.page.title'), to: '/orders' }
        }
        title={t('orderCreate.title')}
      />

      <RouteTabsZone name="order.entry.tabs" props={{}} className="mb-4" />

      <Card className="mb-4">
        <CardHeader>
          <CardTitle>{t('orderCreate.section.parties')}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-2">
          <FormField label={t('orderCreate.field.customer')} id="customerAccountId">
            {(control) => (
              <CustomerPicker
                id={control.id}
                value={customerAccountId === '' ? null : customerAccountId}
                onChange={(next): void => setCustomerAccountId(next ?? '')}
                organizationId={openedWith.organizationId}
                onOrganizationChange={setOrganizationId}
              />
            )}
          </FormField>
          {channelsFailed ? (
            // Not read, so nothing to offer and nothing sent: said, with a way back.
            <Alert variant="destructive">
              <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
                <span>{t('orderCreate.channelsLoadError')}</span>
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
          ) : channelChoices !== null && channelChoices.length === 0 ? (
            // Nothing the API would accept: said, never papered over.
            <Alert variant="destructive">
              <AlertDescription>{t('orderCreate.noChannelWarning')}</AlertDescription>
            </Alert>
          ) : (
            <div className="space-y-1">
              {/* The note is two sentences, longer than a one-line hint, so it is
                  rendered here in full and linked through `describedBy`. */}
              <FormField
                label={t('orderCreate.field.salesChannel')}
                id="salesChannelId"
                describedBy="salesChannelId-note"
              >
                {(control) => (
                  <Combobox<string>
                    id={control.id}
                    ariaDescribedBy={control['aria-describedby']}
                    options={channelOptions}
                    value={salesChannelId === '' ? null : salesChannelId}
                    onChange={(next): void => setSalesChannelId(next ?? '')}
                    disabled={channelChoices === null}
                    placeholder={t('orderCreate.placeholder.select')}
                    emptyMessage={t('orderCreate.empty.options')}
                  />
                )}
              </FormField>
              <p id="salesChannelId-note" className="text-xs text-muted-foreground">
                {channelChoices === null
                  ? channelsLoading
                    ? t('orderCreate.loading')
                    : t('orderCreate.address.selectCustomerFirst')
                  : t('orderCreate.hint.salesChannel')}
              </p>
            </div>
          )}
          {selectField(
            'paymentMethodId',
            t('orderCreate.field.paymentMethod'),
            paymentMethodId,
            (id): void => { setPaymentMethodId(id); setPaymentCurrencyNotice(false); },
            paymentOptions,
          )}
          {paymentCurrencyNotice ? <p role="alert">{tGroups('admin.preview.paymentCurrencyMismatch')}</p> : null}
          {selectField(
            'deliveryMethodId',
            t('orderCreate.field.deliveryMethod'),
            deliveryMethodId,
            (id): void => { setDeliveryMethodId(id); setDeliveryCurrencyNotice(false); },
            deliveryOptions,
          )}
          {deliveryCurrencyNotice ? <p role="alert">{tGroups('admin.preview.deliveryCurrencyMismatch')}</p> : null}
          <AddressPicker
            idPrefix="deliveryAddress"
            heading={t('orderCreate.address.deliveryHeading')}
            choice={deliveryChoice}
            onChange={setDeliveryChoice}
            options={addressOptions}
            disabled={!customerAccountId}
            loading={addressesLoading}
            emptyMessage={addressEmptyMessage}
            copy={{
              label: t('orderCreate.address.copyFromBilling'),
              disabled: !addressHasContent(billingChoice),
              onCopy: (): void => setDeliveryChoice(cloneAddressChoice(billingChoice)),
            }}
          />
          <AddressPicker
            idPrefix="billingAddress"
            heading={t('orderCreate.address.billingHeading')}
            choice={billingChoice}
            onChange={setBillingChoice}
            options={addressOptions}
            disabled={!customerAccountId}
            loading={addressesLoading}
            emptyMessage={addressEmptyMessage}
            copy={{
              label: t('orderCreate.address.copyFromDelivery'),
              disabled: !addressHasContent(deliveryChoice),
              onCopy: (): void => setBillingChoice(cloneAddressChoice(deliveryChoice)),
            }}
          />
        </CardContent>
      </Card>

      {gateHint ? (
        <Card className="mb-4">
          <CardContent className="flex items-center gap-2 text-sm text-muted-foreground">
            <Info className="size-4 shrink-0" aria-hidden="true" />
            <p>{gateHint}</p>
          </CardContent>
        </Card>
      ) : null}

      {canPrice ? (
        <Card className="mb-4">
          <CardHeader>
            <CardTitle>{t('orderCreate.section.items')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex flex-wrap items-end gap-3">
              <ProductBrowserTrigger onOpen={(): void => openBrowser(null)} />
              <div className="min-w-64 flex-1 space-y-1">
                <Label htmlFor={`${itemsId}-quick-search`}>{t('orderCreate.items.quickSearch')}</Label>
                <ProductPicker
                  mode="select"
                  id={`${itemsId}-quick-search`}
                  ariaLabel={t('orderCreate.items.quickSearch')}
                  value={null}
                  onChange={(): void => {}}
                  onPickProduct={(item): void => appendLines([item])}
                  rules={ORDER_PRODUCT_RULES}
                  includeArchived
                  placeholder={t('orderCreate.placeholder.product')}
                />
              </div>
            </div>
            <ProductBrowserDialog
              open={browserOpen}
              title={t('orderCreate.items.browse')}
              rules={ORDER_PRODUCT_RULES}
              alreadyAddedIds={NO_IDS}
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

            {items.length === 0 && groups.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('orderCreate.items.empty')}</p>
            ) : (
              // Feature 159 — with no group the editor renders the table as it was (FR-033).
              <LineGroupsEditor<ItemRow>
                layout="table"
                columnCount={5}
                tableHeader={
                  <TableRow>
                    <TableHead>{t('orderCreate.field.product')}</TableHead>
                    <TableHead id={`${itemsId}-qty`} className="w-28">
                      {t('orderCreate.field.quantity')}
                    </TableHead>
                    <TableHead className="text-right">{t('orderCreate.line.unitPrice')}</TableHead>
                    <TableHead className="text-right">{t('orderCreate.line.lineTotal')}</TableHead>
                    <TableHead className="w-12">
                      <span className="sr-only">{t('common.action.delete')}</span>
                    </TableHead>
                  </TableRow>
                }
                groups={groups}
                lines={items}
                disabled={busy}
                labels={groupLabels}
                createGroupKey={(): string => `group-${(groupCounter.current += 1)}`}
                getLineLabel={(row): string => row.name}
                onChange={(next): void => {
                  setGroups(next.groups);
                  setItems(next.lines);
                }}
                renderSummary={(sectionLines): ReactNode => (
                  <OrderSectionSummary
                    text={summaryText(
                      orderSectionTotals(
                        sectionLines.map((row) => {
                          const line = previewLineOf(row, parsePositiveInt(row.quantityInput));
                          const priced = line !== undefined && !line.unavailable;
                          return {
                            net: priced ? line.lineTotal : null,
                            taxRate: priced ? (line.taxRate ?? null) : null,
                          };
                        }),
                      ),
                      preview?.summary.currency ?? '',
                    )}
                  />
                )}
                renderSectionFooter={(section): ReactNode =>
                  section.kind === 'group' && section.key !== null ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={(): void => openBrowser(section.key)}
                    >
                      {tGroups('lineGroups.addProduct')}
                    </Button>
                  ) : null
                }
                renderLine={(row, slots): ReactNode => {
                  const quantity = parsePositiveInt(row.quantityInput);
                  const line = previewLineOf(row, quantity);
                  const rowId = `${itemsId}-${row.key}`;
                  // `specs/202-product-visibility-rules/` (FR-037, FR-039) — in words with an icon,
                  // never by colour alone, and tied to the quantity field.
                  const refused = visibilityRefusal?.keys.has(row.key) === true;
                  const reason =
                    quantity === null
                      ? t('orderCreate.line.quantityInvalid')
                      : refused
                        ? null
                        : line?.unavailable
                        ? translateReason(unavailableReason(messageByProduct.get(row.productId)))
                        : null;
                  // Feature 159 (research N-33) — part of the line to a new line.
                  const splitButton =
                    quantity !== null && canSplitLine(quantity) ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        aria-label={splitLabels.action({ name: row.name })}
                        title={splitLabels.action({ name: row.name })}
                        disabled={busy}
                        onClick={(): void => setSplitting(row.key)}
                      >
                        <Split aria-hidden="true" />
                      </Button>
                    ) : null;
                  const removeButton = (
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
                  );
                  return (
                    <>
                      <TableCell>
                        <div id={`${rowId}-name`} data-line-name className="font-medium">
                          {row.name}
                        </div>
                        <div className="font-mono text-xs text-muted-foreground">{row.sku}</div>
                        {row.needsVariant ? (
                          <OrderLineVariantSelect
                            id={`${rowId}-variant`}
                            productId={row.productId}
                            productName={row.name}
                            value={row.variantId}
                            disabled={busy}
                            onChange={(variantId): void => setVariant(row.key, variantId)}
                          />
                        ) : null}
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
                      <TableCell>
                        <Input
                          id={`${rowId}-qty`}
                          // A refused create focuses this field: it clears the sticky bar (WCAG 2.4.11).
                          className="scroll-mb-32"
                          type="text"
                          inputMode="numeric"
                          aria-labelledby={`${itemsId}-qty ${rowId}-name`}
                          aria-invalid={quantity === null || refused || undefined}
                          aria-describedby={
                            reason !== null ? `${rowId}-reason` : refused ? `${rowId}-refused` : undefined
                          }
                          value={row.quantityInput}
                          onChange={(e): void => setQuantity(row.key, e.target.value)}
                        />
                      </TableCell>
                      {reason !== null ? (
                        <TableCell colSpan={2} className="text-right">
                          <span id={`${rowId}-reason`} className="text-sm text-destructive">
                            {reason}
                          </span>
                        </TableCell>
                      ) : (
                        <>
                          <TableCell className="text-right text-muted-foreground">
                            {line ? formatMoney(Number(line.unitPrice), line.currency, language, { unitPrice: true }) : null}
                          </TableCell>
                          <TableCell className="text-right font-medium">
                            {line ? formatMoney(line.lineTotal, line.currency, language) : null}
                          </TableCell>
                        </>
                      )}
                      <TableCell>
                        {slots.handle === null && slots.moveMenu === null && splitButton === null ? (
                          removeButton
                        ) : (
                          <div className="flex items-center gap-1">
                            {slots.handle}
                            {slots.moveMenu}
                            {splitButton}
                            {removeButton}
                          </div>
                        )}
                      </TableCell>
                    </>
                  );
                }}
              />
            )}
            {splitRow ? (
              <SplitLineDialog
                lineName={splitRow.name}
                quantity={Number(splitRow.quantityInput)}
                targets={[
                  ...groups.map((group) => ({ key: group.key, name: group.name.trim() || groupLabels.groupName })),
                  { key: null, name: groupLabels.ungrouped },
                ]}
                defaultTargetKey={
                  splitRow.groupKey !== null && groups.some((group) => group.key === splitRow.groupKey)
                    ? splitRow.groupKey
                    : null
                }
                labels={splitLabels}
                onConfirm={(split): void => {
                  setItems((prev) => [
                    ...splitLineInto(prev, splitRow.key, split, {
                      quantityOf: (row) => Number(row.quantityInput),
                      setQuantity: (row, quantity) => ({ ...row, quantityInput: String(quantity) }),
                      make: (source, quantity, groupKey) => ({
                        ...source,
                        key: newLineKey(),
                        groupKey,
                        quantityInput: String(quantity),
                      }),
                    }),
                  ]);
                  setSplitting(null);
                }}
                onClose={(): void => setSplitting(null)}
              />
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      {canPrice && preview ? (
        <Card className="mb-4">
          <CardHeader>
            <CardTitle>{t('orderCreate.summary.title')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {hasUnavailable ? (
              <Alert variant="destructive">
                <AlertDescription>{t('orderCreate.notice.unavailableLines')}</AlertDescription>
              </Alert>
            ) : null}
            {orderTotalRows(preview.summary, t, language).map((row) => (
              <Fragment key={row.key}>
                {row.key === 'total' ? <Separator /> : null}
                {summaryRow(row.label, row.amount, preview.summary.currency, row.key === 'total')}
              </Fragment>
            ))}
          </CardContent>
        </Card>
      ) : null}

      {/* The preview answers in the background while the operator types: a polite region, mounted
          empty from the first render so the text that arrives in it is announced (WCAG 4.1.3);
          the banner inside it is not a live region of its own. */}
      <div role="status" data-preview-message="">
        {previewMessage !== null ? (
          <Alert variant="destructive" live="off" className="mb-4">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
              <span>{previewMessage}</span>
              {previewUnavailable ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="min-h-11 sm:min-h-8"
                  disabled={previewLoading || busy}
                  onClick={(): void => {
                    if (previewLoading || busy) return;
                    setPreviewLoading(true);
                    setPreviewAttempt((attempt) => attempt + 1);
                  }}
                >
                  {t('common.action.retry')}
                </Button>
              ) : null}
            </AlertDescription>
          </Alert>
        ) : null}
      </div>

      {canSeeCustomFields ? (
        <div className="mb-4">
          <CustomFieldValuesPanel
            chrome="card"
            entityType="order"
            values={EMPTY_VALUES}
            onChange={setCustomFieldValues}
            fieldErrors={customFieldErrors}
            language={language}
          />
        </div>
      ) : null}

      <Card className="mb-4">
        <CardContent className="space-y-3">
          <FormField label={t('orderCreate.field.note')}>
            <Textarea
              id="customerNote"
              className="min-h-20"
              value={customerNote}
              onChange={(e): void => setCustomerNote(e.target.value)}
            />
          </FormField>
        </CardContent>
      </Card>

      {/* Issue #1449 (DS-19) — the form's actions in the kit's sticky bar, the page's last child:
          Cancel, then Create last, in view over a long list of lines, with a refused create
          said beside them rather than at the top of the page. */}
      <StickyFormActions
        desktop="sticky"
        error={error ?? (visibilityRefusal?.source === 'create' && refusedOnForm ? visibilityRefusal.message : null)}
        // While a marked line holds Create back, the note says why (always visible, describes it).
        note={refusedOnForm ? tGroups('visibility.refused.hint') : null}
        secondary={
          <Button asChild variant="outline" className="min-h-11 sm:min-h-9">
            <Link to={openedWith.returnTo ?? '/orders'}>{t('common.action.cancel')}</Link>
          </Button>
        }
        primary={
          <Button
            className="min-h-11 sm:min-h-9"
            disabled={!canSubmit || busy || previewLoading}
            aria-busy={busy || undefined}
            onClick={(): void => void submit()}
          >
            {t('orderCreate.submit')}
          </Button>
        }
      />
    </div>
  );
}

/**
 * The default export a route declaration's dynamic-import factory resolves
 * (feature 091, R6). The named export stays: it is the spelling this module's
 * own siblings and tests use.
 */
export default OrderCreatePage;
