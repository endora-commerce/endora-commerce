import { useEffect, useState } from 'react';
import { listScopeSalesChannels } from '@endora-commerce/admin-kit/components';
import { useAdminName } from '@endora-commerce/admin-kit/lib';

/**
 * `specs/220-page-robots-canonical/` — the sales channels' names for the directive status list, by
 * id. `null` while the list loads, so a host shows no channel id in the meantime; a list that could
 * not be read answers an empty map, and the host falls back to the id.
 */
export function useChannelNames(): ReadonlyMap<string, string> | null {
  const adminName = useAdminName();
  const [names, setNames] = useState<ReadonlyMap<string, string> | null>(null);
  useEffect(() => {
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
  }, [adminName]);
  return names;
}
