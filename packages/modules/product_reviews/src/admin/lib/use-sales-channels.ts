import { useEffect, useMemo, useState } from 'react';
import { pickLocalized } from '@endora-commerce/contracts';
import { useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { productReviewsClient } from '../api/product-reviews-client.js';

export interface SalesChannelNames {
  /** The channels in the order the API lists them, for the filter. */
  readonly options: ReadonlyArray<{ readonly id: string; readonly label: string }>;
  /** The channel's name in the reader's language, else its code; the id itself while unknown. */
  readonly nameOf: (id: string) => string;
}

/**
 * The sales channels' names, read once per screen. A review names its channel by id; an operator who
 * may not read the channel list still sees every review, with the channel as its id — the names are a
 * convenience, never a reason for the list to fail.
 */
export function useSalesChannelNames(): SalesChannelNames {
  const { language } = useTranslationContext();
  const [channels, setChannels] = useState<ReadonlyArray<{ id: string; code: string; name: Record<string, string> }>>([]);

  useEffect(() => {
    let alive = true;
    productReviewsClient
      .salesChannels()
      .then((response) => {
        if (alive) setChannels(response.items);
      })
      .catch(() => {
        // Names stay ids; see above.
      });
    return (): void => {
      alive = false;
    };
  }, []);

  return useMemo(() => {
    const options = channels.map((channel) => ({ id: channel.id, label: pickLocalized(channel.name, language) || channel.code }));
    const byId = new Map(options.map((option) => [option.id, option.label]));
    return { options, nameOf: (id: string): string => byId.get(id) ?? id };
  }, [channels, language]);
}
