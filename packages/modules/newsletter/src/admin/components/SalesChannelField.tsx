import type { ReactNode } from 'react';
import type { MethodSalesChannelOptions } from '@endora-commerce/admin-kit/components';
import type { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { FormField, Select } from '@endora-commerce/admin-kit/ui';

/** The name of a channel, also of one that is switched off or deleted since. */
export function salesChannelName(options: MethodSalesChannelOptions, channelId: string, t: ReturnType<typeof useTranslation>): string {
  const channel = options.channels.find((c) => c.id === channelId);
  if (!channel) return options.status === 'ready' ? t('campaign.field.salesChannel.missing') : channelId;
  return channel.active ? channel.label : t('campaign.field.salesChannel.inactive', { name: channel.label });
}

export interface SalesChannelFieldProps {
  options: MethodSalesChannelOptions;
  value: string | null;
  onChange: (next: string | null) => void;
  hint: string;
  disabled?: boolean;
  t: ReturnType<typeof useTranslation>;
}

/** The sales channel in whose name a campaign or an automation writes. A shop with one channel has nothing to choose. */
export function SalesChannelField({ options, value, onChange, hint, disabled = false, t }: SalesChannelFieldProps): ReactNode {
  if (options.channels.length < 2 && !value) return null;
  return (
    <FormField label={t('campaign.field.salesChannel')} hint={hint} className="max-w-md">
      <Select value={value ?? ''} onChange={(e) => onChange(e.target.value || null)} disabled={disabled}>
        <option value="">{t('campaign.field.salesChannel.none')}</option>
        {options.channels.map((channel) => (
          <option key={channel.id} value={channel.id}>
            {salesChannelName(options, channel.id, t)}
          </option>
        ))}
        {value && !options.channels.some((channel) => channel.id === value) ? (
          <option value={value}>{salesChannelName(options, value, t)}</option>
        ) : null}
      </Select>
    </FormField>
  );
}
