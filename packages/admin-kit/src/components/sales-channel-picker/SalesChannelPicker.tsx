import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { SalesChannelListResponse } from '@endora-commerce/contracts';
// `apiClient` comes through the kit's published `lib` **barrel** rather than
// through `../../lib/api-client.js`, which is what the kit's five older
// data-fetching components do. `vi.mock` keys on a resolved module id, so the
// barrel is the only spelling an admin test can name: it resolves to the same
// file as `@endora-commerce/admin-kit/lib`, the seam every packaged screen's
// test already mocks. A deep import is unreachable from outside the package —
// the `exports` map declares no such subpath — which is why the five older ones
// have no tests. Nothing else changes: it is the same module record either way,
// which `admin/test/kit/admin-kit-identity.test.ts` asserts by reference.
import { ApiError, apiClient } from '../../lib/index.js';
import { useTranslation } from '../../i18n/useTranslation.js';
import { useAdminName } from '../../lib/admin-name.js';
import { Combobox, type ComboboxOption } from '../../ui/combobox.js';

/**
 * Single-select sales-channel picker.
 *
 * Channels are few and unpaged in practice, so the first (large) page is
 * fetched on mount and the <Combobox> filters client-side. The committed
 * value is the channel `id` (UUID) — the identifier persisted on
 * channel-scoped records. Labels are in the admin language, as
 * `useAdminName()` picks a name (#2597: any admin language, then English, then
 * any name, then the code); the channel `code` is shown as the secondary line.
 *
 * **The request is built here** (feature 091, P2). Until this component moved
 * into the kit it called `sales_channels`' own admin API client, which is a
 * reach out of the platform's frontend into a module's admin code — one of the
 * ten keys `backend/scripts/ledgers/cross-module-imports/host.ts` opened with.
 * The exit is the one batches three and five took for a module screen: name the
 * endpoint and the published response type, which both sides already compile,
 * and depend on no module's code. `SalesChannelListResponse` is
 * `@endora-commerce/contracts`', so nothing about the shape is duplicated —
 * only the one `GET` the picker needs out of that client's ten methods.
 */

const PICKER_PAGE_SIZE = 200;

/**
 * Always the whole list, never `activeOnly=true` (#912): a narrowed read would
 * leave a stored inactive channel out of the response, and the field would then
 * show nothing and offer no Clear. `activeOnly` narrows the options instead —
 * the rule the CRM's `SalesChannelSelect` follows.
 */
function listSalesChannels(): Promise<SalesChannelListResponse> {
  const qs = new URLSearchParams();
  qs.set('pageSize', String(PICKER_PAGE_SIZE));
  qs.set('activeOnly', 'false');
  return apiClient.get<SalesChannelListResponse>(`/api/v1/admin/sales-channels?${qs.toString()}`);
}

/** What the picker reads of a channel — all a caller-supplied loader has to answer. */
export type SalesChannelPickerChannel = Pick<SalesChannelListResponse['items'][number], 'id' | 'code' | 'name' | 'active'>;

/** The default loader: the sales-channels admin list's items. */
async function listSalesChannelItems(): Promise<readonly SalesChannelPickerChannel[]> {
  return (await listSalesChannels()).items;
}

export interface SalesChannelPickerProps {
  value: string | null;
  onChange: (salesChannelId: string | null) => void;
  /**
   * Offer only channels that are switched on as new choices. A stored value
   * stays among the options, active or not, so it can be seen, cleared or
   * replaced; it is marked inactive like any other inactive channel.
   */
  activeOnly?: boolean;
  /**
   * Where the channels come from, when not `GET /api/v1/admin/sales-channels`.
   * A screen whose readers are not expected to hold that route's permission
   * serves the list from a route of its own (spec 206: the Translations
   * screen's Scope picker, under `translations:read`). Read once, on mount;
   * every channel, inactive ones included — `activeOnly` narrows them here.
   */
  loadChannels?: () => Promise<readonly SalesChannelPickerChannel[]>;
  placeholder?: string;
  emptyMessage?: string;
  clearable?: boolean;
  disabled?: boolean;
  ariaLabel?: string;
  id?: string;
  className?: string;
}

export function SalesChannelPicker(props: SalesChannelPickerProps): ReactNode {
  const adminName = useAdminName();
  const t = useTranslation('core');
  const [channels, setChannels] = useState<readonly SalesChannelPickerChannel[]>([]);
  const [loading, setLoading] = useState(true);
  // The server's sentence when it sent one, `null` for a failure it did not
  // explain — translated at render, so the load effect does not depend on `t`.
  const [error, setError] = useState<{ message: string | null } | null>(null);

  const activeOnly = props.activeOnly ?? false;
  const value = props.value;
  // Read once, on mount: held in a ref so a caller passing an inline function
  // does not re-read the list on every render.
  const loadChannels = useRef(props.loadChannels ?? listSalesChannelItems);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    loadChannels
      .current()
      .then((items) => {
        if (!alive) return;
        // Checked here, inside the load: a body with no list fails into the
        // `.catch` below as a failed load. Held in state, it would throw at
        // render instead, outside every handler.
        if (!Array.isArray(items)) throw new TypeError('The sales channel list has no items.');
        setChannels(items);
      })
      .catch((err: unknown) => {
        if (!alive) return;
        setError({ message: err instanceof ApiError ? err.envelope.error.message : null });
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return (): void => {
      alive = false;
    };
  }, []);

  const options = useMemo<ComboboxOption<string>[]>(() => {
    // Names are keyed by tag (`pl-PL`), the admin language by its primary
    // subtag (`pl`): `useAdminName` matches one to the other (#562, #2597).
    return (
      channels
        // A value already stored stays selectable, active or not.
        .filter((ch) => !activeOnly || ch.active || ch.id === value)
        .map((ch) => ({
          value: ch.id,
          label: adminName(ch.name, ch.code),
          description: ch.active ? ch.code : t('salesChannelPicker.inactive', { code: ch.code }),
        }))
    );
  }, [activeOnly, adminName, channels, t, value]);

  // A failure outranks the caller's empty message: otherwise it reads as
  // "there are no channels".
  const errorMessage = error === null ? null : (error.message ?? t('salesChannelPicker.loadError'));
  const emptyMessage = errorMessage ?? props.emptyMessage ?? t('salesChannelPicker.empty');

  return (
    <Combobox<string>
      options={options}
      value={props.value}
      onChange={props.onChange}
      loading={loading}
      clearable={props.clearable ?? true}
      disabled={props.disabled ?? false}
      placeholder={props.placeholder ?? t('salesChannelPicker.placeholder')}
      emptyMessage={emptyMessage}
      ariaLabel={props.ariaLabel ?? t('salesChannelPicker.ariaLabel')}
      id={props.id ?? ''}
      className={props.className ?? ''}
    />
  );
}
