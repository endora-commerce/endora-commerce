import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import {
  SALES_CHANNEL_TIME_ZONE_SETTING,
  isIanaTimeZone,
  salesChannelTimeZoneOf,
  type EditorSaveSessionHandle,
  type SettingDto,
} from '@endora-commerce/contracts';
import {
  ApiError,
  apiClient,
  useAuth,
  useSaveParticipant,
  type ParticipantIssues,
  type SaveParticipantHandlers,
} from '@endora-commerce/admin-kit/lib';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { EditorSection, Label, Select } from '@endora-commerce/admin-kit/ui';

const SETTING_URL = `/api/v1/admin/settings/${encodeURIComponent(SALES_CHANNEL_TIME_ZONE_SETTING)}`;

/** Every zone the runtime knows, UTC, and the stored one — the server validates the same way (`isIanaTimeZone`). */
function knownTimeZones(current: string | null): string[] {
  const zones = new Set<string>(['UTC', ...Intl.supportedValuesOf('timeZone')]);
  if (current !== null) zones.add(current);
  return [...zones].sort((a, b) => a.localeCompare(b));
}

/** The zone in force on the channel: its own value, else the one for all channels, else the default. */
function zoneOnChannel(setting: SettingDto, channelCode: string): string {
  const own = setting.valuesByChannel.find((row) => row.salesChannelCode === channelCode);
  return salesChannelTimeZoneOf(own ? own.value : (setting.globalValue ?? setting.defaultValue));
}

/**
 * The channel's time zone (issue #2991), in which its pages, e-mails and documents show dates.
 *
 * The value is the setting `sales_channels.time_zone`, so it is read and written through the
 * settings API with that API's permissions: nothing is drawn without `settings:read`, and the zone
 * is a plain text without `settings:write`. It is a part of the channel editor's one Save.
 */
export function ChannelTimeZone(props: {
  channelCode: string;
  saveSession: EditorSaveSessionHandle;
}): ReactNode {
  return useAuth().hasPermission('settings:read') ? <TimeZoneSection {...props} /> : null;
}

function TimeZoneSection({
  channelCode,
  saveSession,
}: {
  channelCode: string;
  saveSession: EditorSaveSessionHandle;
}): ReactNode {
  const t = useTranslation('sales_channels');
  const mayWrite = useAuth().hasPermission('settings:write');
  const [setting, setSetting] = useState<SettingDto | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const selectId = useId();

  useEffect(() => {
    let cancelled = false;
    setSetting(null);
    setLoadFailed(false);
    apiClient
      .get<SettingDto>(SETTING_URL)
      .then((answer) => {
        if (!cancelled) setSetting(answer);
      })
      .catch(() => {
        if (!cancelled) setLoadFailed(true);
      });
    return (): void => {
      cancelled = true;
    };
  }, [channelCode]);

  const loaded = useMemo(() => (setting ? zoneOnChannel(setting, channelCode) : null), [setting, channelCode]);
  const zones = useMemo(() => knownTimeZones(loaded), [loaded]);
  const writable = mayWrite && setting?.editable !== false;

  const handlers = useMemo<SaveParticipantHandlers<string>>(
    () => ({
      changeCount: (draft, baseline) => (draft === baseline ? 0 : 1),
      validate: async (draft): Promise<ParticipantIssues> =>
        isIanaTimeZone(draft) ? { fields: {} } : { fields: {}, message: t('timeZone.error.save') },
      save: async (draft): Promise<string> => {
        try {
          await apiClient.put(`${SETTING_URL}/value`, {
            scope: 'subset',
            salesChannelCodes: [channelCode],
            value: draft,
          });
        } catch (error) {
          throw error instanceof ApiError ? error : new Error(t('timeZone.error.save'), { cause: error });
        }
        return draft;
      },
    }),
    [channelCode, t],
  );
  const participant = useSaveParticipant<string>(
    saveSession,
    { key: 'time-zone', label: t('timeZone.title'), writable, loaded },
    handlers,
  );

  const zone = participant.draft ?? loaded;
  const error =
    participant.error ?? participant.issues?.message ?? (loadFailed ? t('timeZone.error.load') : null);
  const helpId = `${selectId}-help`;
  const errorId = `${selectId}-error`;

  return (
    <EditorSection title={t('timeZone.title')} chrome="card" className="mb-6">
      <div className="flex max-w-md flex-col gap-1">
        {writable ? (
          <>
            <Label htmlFor={selectId}>{t('timeZone.label')}</Label>
            <Select
              id={selectId}
              value={zone ?? ''}
              disabled={loaded === null || participant.status === 'saving'}
              aria-invalid={error !== null ? true : undefined}
              aria-describedby={error !== null ? `${errorId} ${helpId}` : helpId}
              onChange={(event): void => participant.setDraft(event.target.value)}
            >
              {zone === null ? <option value="" /> : null}
              {zones.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </Select>
          </>
        ) : (
          <p className="m-0 text-sm">{zone ?? '…'}</p>
        )}
        <p id={helpId} className="m-0 text-xs text-muted-foreground">
          {t('timeZone.help')}
        </p>
        {error !== null ? (
          <p id={errorId} role="alert" className="m-0 text-xs text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </EditorSection>
  );
}
