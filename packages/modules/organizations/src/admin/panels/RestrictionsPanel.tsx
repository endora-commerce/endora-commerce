import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { DEFAULT_WAREHOUSE_ID, type OrganizationSalesChannelOption } from '@endora-commerce/contracts';
import { ApiError, apiClient, useAdminName } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription, EditorSection, EditorSectionWork } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { organizationSalesChannelsClient } from '../api/sales-channels.js';
import { channelLabel } from '../components/SalesChannelChecklist.js';

interface MethodOption {
  id: string;
  code: string;
  /** The stored per-language name, named in the admin's language when drawn (issue #2602). */
  name: Record<string, string> | undefined;
}

interface WarehouseOption {
  id: string;
  label: string;
}

interface ChannelWarehouses {
  channel: OrganizationSalesChannelOption;
  warehouseIds: string[];
}

/** The active channels the organization buys on, each with the warehouses bound to it. */
async function warehousesOfChannels(organizationId: string): Promise<ChannelWarehouses[]> {
  const { data } = await organizationSalesChannelsClient.get(organizationId);
  const channels = data.options.filter((option) => option.active && data.assignedSalesChannelIds.includes(option.id));
  return Promise.all(
    channels.map(async (channel) => {
      const { items } = await apiClient.get<{ items: Array<{ warehouseId: string }> }>(
        `/api/v1/admin/sales-channels/${encodeURIComponent(channel.id)}/warehouses`,
      );
      return { channel, warehouseIds: items.map((item) => item.warehouseId) };
    }),
  );
}

interface RestrictionsRead {
  organizationId: string;
  paymentMethodIds: string[];
  deliveryMethodIds: string[];
  warehouseIds: string[];
  version: number;
}

/** The three allow-lists, as the restrictions `PUT` takes them. */
export interface RestrictionsSelection {
  readonly paymentMethodIds: readonly string[];
  readonly deliveryMethodIds: readonly string[];
  readonly warehouseIds: readonly string[];
}

/**
 * What one part of the panel may choose from. `off` — the module that owns the options is switched
 * off or not installed: its part is left out, and its stored list stays as it is.
 */
type Part<T> = { status: 'loading' } | { status: 'ready'; options: T[] } | { status: 'failed'; message: string } | { status: 'off' };

/** One part's read. It never rejects, so a part that cannot be read costs the panel only that part. */
async function readPart<T>(read: Promise<T[]>, failed: string): Promise<Part<T>> {
  try {
    return { status: 'ready', options: await read };
  } catch (err) {
    if (!(err instanceof ApiError)) return { status: 'failed', message: failed };
    // A module switched off answers `MODULE_DISABLED`; one not installed has no route at all.
    if (err.envelope.error.code === 'MODULE_DISABLED' || err.status === 404) return { status: 'off' };
    return { status: 'failed', message: err.envelope.error.message };
  }
}

const LISTS = ['paymentMethodIds', 'deliveryMethodIds', 'warehouseIds'] as const;

/** How many of the three lists differ — order within a list does not count. */
export function changedRestrictionLists(draft: RestrictionsSelection, stored: RestrictionsSelection): number {
  return LISTS.filter((list) => {
    const before = new Set(stored[list]);
    return draft[list].length !== before.size || draft[list].some((id) => !before.has(id));
  }).length;
}

export interface RestrictionsPanelProps {
  organizationId: string;
  /** The host's draft of the lists; `null` shows what is stored. */
  value: RestrictionsSelection | null;
  onChange: (next: RestrictionsSelection) => void;
  /** Told the stored lists each time they are read. */
  onLoaded: (stored: RestrictionsSelection) => void;
  /** A new value re-reads the stored lists (after a save, after a reload). */
  reloadKey: number;
  /** While the page's Save runs. */
  disabled?: boolean;
  /** The last Save's write of the lists was refused: a folded section opens on it. */
  refused?: boolean;
}

/**
 * Per-Organization allow-list editor for payment methods, delivery
 * methods, and assigned warehouses (feature 026 US4).
 *
 * Empty list = "platform defaults apply" — the panel makes this
 * explicit via an inline hint underneath each section. A warehouse list that
 * leaves nothing to order on one of the Organization's channels says so.
 *
 * Each part reads its options on its own: one that cannot be read says so in its place, and the
 * part of a module that is off is left out, the whole section when all three are.
 *
 * **A section of the organization detail's one Save** (feature 180, WP-7;
 * `specs/180-one-save-zone-editors/contracts/other-editors-save-ui.md` §2). The
 * panel reads the options and the stored lists and shows the host's draft; it
 * has no Save or Cancel of its own any more. The page's Save writes the lists
 * in its host part, after the organization `PATCH`, through the same
 * `PUT …/restrictions` gated by the Organization's `version` — the version that
 * `PATCH` answered, so the two writes of one Save do not race each other.
 */
export function RestrictionsPanel(props: RestrictionsPanelProps): ReactNode {
  const t = useTranslation('core');
  const own = useTranslation('organizations');
  const adminName = useAdminName();
  const { organizationId, value, onChange, onLoaded, reloadKey, disabled = false, refused = false } = props;

  const [paymentMethods, setPaymentMethods] = useState<Part<MethodOption>>({ status: 'loading' });
  const [deliveryMethods, setDeliveryMethods] = useState<Part<MethodOption>>({ status: 'loading' });
  const [warehouses, setWarehouses] = useState<Part<WarehouseOption>>({ status: 'loading' });
  const [stored, setStored] = useState<RestrictionsSelection | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // The host's callback, read when a load answers rather than re-running the load.
  const onLoadedRef = useRef(onLoaded);
  onLoadedRef.current = onLoaded;

  const loadAll = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    const methods = async (path: string): Promise<MethodOption[]> => {
      const { data } = await apiClient.get<{ data: Array<{ id: string; name: Record<string, string>; code: string }> }>(path);
      return (data ?? []).map((m) => ({ id: m.id, code: m.code, name: m.name }));
    };
    const activeWarehousesRead = async (): Promise<WarehouseOption[]> => {
      const { items } = await apiClient.get<{ items: Array<{ id: string; name: string; code: string }> }>(
        '/api/v1/admin/warehouses?pageSize=200&activeOnly=true',
      );
      return (items ?? []).map((w) => ({ id: w.id, label: w.name || w.code }));
    };
    const failed = t('organizations.restrictions.error.load');
    try {
      const [pms, dms, whs, current] = await Promise.all([
        readPart(methods('/api/v1/admin/payment-methods?pageSize=200'), failed),
        readPart(methods('/api/v1/admin/delivery-methods?pageSize=200'), failed),
        readPart(activeWarehousesRead(), failed),
        apiClient.get<{ data: RestrictionsRead }>(
          `/api/v1/admin/organizations/${organizationId}/restrictions`,
        ),
      ]);
      setPaymentMethods(pms);
      setDeliveryMethods(dms);
      setWarehouses(whs);
      const lists: RestrictionsSelection = {
        paymentMethodIds: current.data.paymentMethodIds,
        deliveryMethodIds: current.data.deliveryMethodIds,
        warehouseIds: current.data.warehouseIds,
      };
      setStored(lists);
      onLoadedRef.current(lists);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.envelope.error.message
          : t('organizations.restrictions.error.load'),
      );
    } finally {
      setLoading(false);
    }
  }, [organizationId, t]);

  useEffect((): void => {
    void loadAll();
  }, [loadAll, reloadKey]);

  const shown = value ?? stored;

  // Issue #3840 — asked only while a list is set: without one every channel keeps its warehouses.
  const hasWarehouseList = warehouses.status === 'ready' && (shown?.warehouseIds.length ?? 0) > 0;
  const [ofChannels, setOfChannels] = useState<ChannelWarehouses[]>([]);
  useEffect(() => {
    if (!hasWarehouseList) return undefined;
    let cancelled = false;
    warehousesOfChannels(organizationId).then(
      (read) => {
        if (!cancelled) setOfChannels(read);
      },
      // The warning is a help beside the list; the list itself stays usable without it.
      () => {
        if (!cancelled) setOfChannels([]);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [organizationId, hasWarehouseList, reloadKey]);
  const activeWarehouses = new Set(warehouses.status === 'ready' ? warehouses.options.map((warehouse) => warehouse.id) : []);
  const channelsLeftWithNothing = !hasWarehouseList || loading
    ? []
    : ofChannels.filter(({ warehouseIds }) => {
        const active = warehouseIds.filter((id) => activeWarehouses.has(id));
        // A channel with no active warehouse sells from the default one, as order placement does.
        const candidates = active.length > 0 ? active : [DEFAULT_WAREHOUSE_ID];
        return !candidates.some((id) => shown?.warehouseIds.includes(id));
      });
  const toggle = (list: (typeof LISTS)[number], id: string): void => {
    if (shown === null || disabled) return;
    const current = shown[list];
    onChange({
      ...shown,
      [list]: current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id],
    });
  };

  const methodOption = (m: MethodOption): SectionOption => ({ id: m.id, label: adminName(m.name, m.code) });

  if ([paymentMethods, deliveryMethods, warehouses].every((part) => part.status === 'off')) return null;

  return (
    // Issue #1515 — a section of the Commerce tab's card, not a card of its own.
    <EditorSection title={t('organizations.restrictions.title')} contentClassName="space-y-4">
        {/* A folded section says it holds the draft the page's Save has not sent. */}
        <EditorSectionWork
          dirty={value !== null && stored !== null && changedRestrictionLists(value, stored) > 0}
          invalid={refused}
        />
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}

        {loading && shown === null ? (
          <p className="text-sm text-muted-foreground">{t('common.state.loading')}</p>
        ) : shown === null ? null : (
          <>
            <Section
              title={t('organizations.restrictions.paymentMethods.title')}
              emptyHint={t('organizations.restrictions.emptyHint')}
              part={paymentMethods}
              option={methodOption}
              selected={shown.paymentMethodIds}
              disabled={disabled}
              onToggle={(id): void => toggle('paymentMethodIds', id)}
            />
            <Section
              title={t('organizations.restrictions.deliveryMethods.title')}
              emptyHint={t('organizations.restrictions.emptyHint')}
              part={deliveryMethods}
              option={methodOption}
              selected={shown.deliveryMethodIds}
              disabled={disabled}
              onToggle={(id): void => toggle('deliveryMethodIds', id)}
            />
            <Section
              title={t('organizations.restrictions.warehouses.title')}
              emptyHint={t('organizations.restrictions.warehousesEmptyHint')}
              part={warehouses}
              option={(warehouse) => warehouse}
              selected={shown.warehouseIds}
              disabled={disabled}
              onToggle={(id): void => toggle('warehouseIds', id)}
            />
            {channelsLeftWithNothing.length > 0 ? (
              <Alert
                variant="warning"
                live="polite"
                data-warehouses-leave-nothing={channelsLeftWithNothing.map(({ channel }) => channel.id).join(',')}
              >
                <AlertDescription>
                  {own('restrictions.warehousesLeaveNothing', {
                    channels: channelsLeftWithNothing.map(({ channel }) => channelLabel(channel, adminName)).join(', '),
                  })}
                </AlertDescription>
              </Alert>
            ) : null}
          </>
        )}
    </EditorSection>
  );
}

interface SectionOption {
  id: string;
  label: string;
}

interface SectionProps<T> {
  title: string;
  emptyHint: string;
  part: Part<T>;
  option: (entry: T) => SectionOption;
  selected: readonly string[];
  disabled: boolean;
  onToggle: (id: string) => void;
}

function Section<T>(props: SectionProps<T>): ReactNode {
  const own = useTranslation('organizations');
  const { part } = props;
  if (part.status === 'off' || part.status === 'loading') return null;
  if (part.status === 'failed') {
    return (
      <div>
        <h3 className="mb-2 text-sm font-medium">{props.title}</h3>
        <Alert variant="destructive">
          <AlertDescription>{part.message}</AlertDescription>
        </Alert>
      </div>
    );
  }
  const options = part.options.map(props.option);
  return (
    <div>
      <h3 className="mb-2 text-sm font-medium">{props.title}</h3>
      {options.length === 0 ? (
        <p className="text-xs text-muted-foreground">{own('restrictions.noneConfigured')}</p>
      ) : (
        <div className="grid grid-cols-1 gap-1 md:max-w-2xl md:grid-cols-2">
          {options.map((opt) => (
            <label key={opt.id} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={props.selected.includes(opt.id)}
                disabled={props.disabled}
                onChange={(): void => props.onToggle(opt.id)}
              />
              <span>{opt.label}</span>
            </label>
          ))}
        </div>
      )}
      {props.selected.length === 0 ? (
        <p className="mt-1 text-xs text-muted-foreground">{props.emptyHint}</p>
      ) : null}
    </div>
  );
}
