import { useEffect, useState } from 'react';
import type { SeoDirectiveStatus } from '@endora-commerce/contracts';
import { listScopeSalesChannels } from '@endora-commerce/admin-kit/components';
import { useAdminName, useAuth } from '@endora-commerce/admin-kit/lib';

/**
 * `specs/220-page-robots-canonical/` — the sales channels' names for the directive status list, by
 * id. `null` while the list loads, so a host shows no channel id in the meantime; a list that could
 * not be read, or that the administrator may not read (`sales_channels:read`), answers an empty map,
 * and {@link channelLabelOf} falls back to the code the status carries.
 */
export function useChannelNames(): ReadonlyMap<string, string> | null {
  const adminName = useAdminName();
  const { hasPermission } = useAuth();
  const mayList = hasPermission('sales_channels:read');
  const [names, setNames] = useState<ReadonlyMap<string, string> | null>(null);
  useEffect(() => {
    if (!mayList) {
      setNames(new Map());
      return undefined;
    }
    let live = true;
    listScopeSalesChannels()
      .then((res) => {
        if (live) setNames(new Map(res.items.map((channel) => [channel.id, adminName(channel.name, channel.code)])));
      })
      .catch(() => {
        if (live) setNames(new Map());
      });
    return (): void => {
      live = false;
    };
  }, [adminName, mayList]);
  return names;
}

/** A channel as the status list writes it: its name, else its code, else its id. */
export function channelLabelOf(names: ReadonlyMap<string, string> | null, status: readonly SeoDirectiveStatus[]): (channelId: string) => string {
  return (channelId) => names?.get(channelId) ?? status.find((element) => element.channelId === channelId)?.channelCode ?? channelId;
}
