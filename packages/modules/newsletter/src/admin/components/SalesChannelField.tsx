import { useId, type ReactNode } from 'react';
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
  /** The option of no channel; `null` for none, once one is chosen. */
  empty: string | null;
  /** Who gets no e-mail in this channel's name, said below the field: a hint is cut to one line. */
  note?: string;
  disabled?: boolean;
  t: ReturnType<typeof useTranslation>;
}

/** Whether the shop has more than one channel switched on. */
export const severalChannels = (options: MethodSalesChannelOptions): boolean =>
  options.channels.filter((channel) => channel.active).length > 1;

/**
 * What an automation without a sales channel does in a shop with several: it
 * writes for the default one, and holds the others until a channel is chosen.
 */
export function channelMissingNotice(options: MethodSalesChannelOptions, value: string | null, t: ReturnType<typeof useTranslation>): string | null {
  const standard = options.channels.find((channel) => channel.systemDefault);
  if (value || !standard || !severalChannels(options)) return null;
  return t('automation.salesChannel.missing', { channel: standard.label });
}

/** The sales channel in whose name a campaign or an automation writes. */
export function SalesChannelField({ options, value, onChange, empty, note, disabled = false, t }: SalesChannelFieldProps): ReactNode {
  const noteId = useId();
  const field = (
    <FormField label={t('campaign.field.salesChannel')} hint={t('campaign.field.salesChannel.hint')} {...(note ? { describedBy: noteId } : {})} className="max-w-md">
      <Select value={value ?? ''} onChange={(e) => onChange(e.target.value || null)} disabled={disabled}>
        {empty === null ? null : <option value="">{empty}</option>}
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
  if (!note) return field;
  return (
    <div className="space-y-1">
      {field}
      <p id={noteId} className="max-w-md text-xs text-muted-foreground">{note}</p>
    </div>
  );
}
