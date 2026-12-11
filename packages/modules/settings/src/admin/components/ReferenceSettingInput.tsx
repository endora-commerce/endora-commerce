import { useCallback, useId, useMemo, type ReactNode } from 'react';
import type { AdminZoneProps, SettingDto } from '@endora-commerce/contracts';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { useAuth } from '@endora-commerce/admin-kit/lib';
import { AdminZone, useAdminZone } from '@endora-commerce/admin-kit/zones';

/** A `string` or `string_list` setting whose manifest declares `referenceSource`. */
export function isReferenceSetting(setting: SettingDto): boolean {
  return (
    Boolean(setting.referenceSource) &&
    (setting.valueType === 'string' || setting.valueType === 'string_list')
  );
}

/** The keys a reference list's draft holds: its JSON array text, or none. */
export function referenceKeysOf(text: string): string[] {
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : [];
  } catch {
    return [];
  }
}

const ignore = (): void => {};

/**
 * Whether a contribution renders for this reference setting — the host's probe
 * (`useAdminZone`, the `ProjectDetail.tsx` precedent).
 */
function useReferenceInputContributed(setting: SettingDto): boolean {
  const probe = useMemo<AdminZoneProps<'settings.setting.input'>>(
    () => ({
      settingCode: setting.code,
      ownerModule: setting.ownerModule,
      referenceSource: setting.referenceSource ?? '',
      referenceFilter: setting.referenceFilter ?? null,
      multiple: setting.valueType === 'string_list',
      value: '',
      onChange: ignore,
      readOnly: true,
      describedById: undefined,
    }),
    [setting.code, setting.ownerModule, setting.referenceSource, setting.referenceFilter, setting.valueType],
  );
  const contributions = useAdminZone('settings.setting.input', probe);
  return isReferenceSetting(setting) && contributions.length > 0;
}

interface Props {
  setting: SettingDto;
  /** The row's draft text: a key (`''` = none), or a list's JSON array text. */
  draftText: string;
  /** `null` for the all-channels view, else the sales channel being viewed. */
  channelContext: string | null;
  /** The row is read-only for its own reasons (owner switched off, owner's write permission). */
  readOnly: boolean;
  describedById: string | undefined;
  onChange: (text: string) => void;
}

/**
 * The control of a reference setting (`specs/208-quote-line-editing/` Q-11,
 * Q-17): the source module's contribution to `settings.setting.input`, which
 * reports the next value and never saves; the row's draft and the page's one
 * Save do. `settings` names no contributor and knows nothing of the source.
 *
 * Read-only without `settings:write`, and in a sales-channel view: a reference
 * setting is edited for all sales channels only (N-03), because its owner reads
 * the platform-wide value and a per-channel one would be silently ignored.
 *
 * With nothing contributed — the source module off, or an admin without the
 * contribution's permission — the row shows how many keys are stored and why
 * the list is not available, and no editable field. A stored key is never
 * shown: it is data, not a label.
 */
export function ReferenceSettingInput({
  setting,
  draftText,
  channelContext,
  readOnly,
  describedById,
  onChange,
}: Props): ReactNode {
  const t = useTranslation('settings');
  const { hasPermission } = useAuth();
  const multiple = setting.valueType === 'string_list';
  const allChannelsOnly = channelContext !== null;
  const noWrite = !hasPermission('settings:write');
  const effectiveReadOnly = readOnly || allChannelsOnly || noWrite;
  const reasonId = useId();
  // The reasons the control is read-only, said beside it and read with it.
  const reasonShown = allChannelsOnly || noWrite;
  const controlDescribedBy =
    [describedById, reasonShown ? reasonId : undefined].filter(Boolean).join(' ') || undefined;
  const keys = useMemo(() => (multiple ? referenceKeysOf(draftText) : []), [multiple, draftText]);

  const report = useCallback(
    (next: string | readonly string[]) => {
      if (effectiveReadOnly) return;
      onChange(typeof next === 'string' ? next : JSON.stringify(next));
    },
    [effectiveReadOnly, onChange],
  );

  const props = useMemo<AdminZoneProps<'settings.setting.input'>>(
    () => ({
      settingCode: setting.code,
      ownerModule: setting.ownerModule,
      referenceSource: setting.referenceSource ?? '',
      referenceFilter: setting.referenceFilter ?? null,
      multiple,
      value: multiple ? keys : draftText,
      onChange: report,
      readOnly: effectiveReadOnly,
      describedById: controlDescribedBy,
    }),
    [
      setting.code,
      setting.ownerModule,
      setting.referenceSource,
      setting.referenceFilter,
      multiple,
      keys,
      draftText,
      report,
      effectiveReadOnly,
      controlDescribedBy,
    ],
  );
  const contributed = useReferenceInputContributed(setting);
  const count = multiple ? keys.length : draftText === '' ? 0 : 1;

  return (
    <div className="space-y-1">
      {contributed ? (
        <AdminZone name="settings.setting.input" props={props} />
      ) : (
        <>
          <p data-reference-count="" className="text-sm">
            {count === 0 ? t('settingReference.none') : t('settingReference.count', { count })}
          </p>
          <p className="text-xs text-muted-foreground">{t('settingReference.unavailableReason')}</p>
        </>
      )}
      {reasonShown ? (
        <div id={reasonId} className="text-xs text-muted-foreground">
          {allChannelsOnly ? <p data-reference-all-channels="">{t('settingReference.allChannelsOnly')}</p> : null}
          {noWrite ? <p data-reference-no-write="">{t('settingReference.readOnlyNoWrite')}</p> : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * The row's Reset, for a reference setting: offered only where the setting can
 * be edited — in the all-channels view, with a picker to edit it with.
 */
export function ReferenceResetAction({
  setting,
  channelContext,
  children,
}: {
  setting: SettingDto;
  channelContext: string | null;
  children: ReactNode;
}): ReactNode {
  const contributed = useReferenceInputContributed(setting);
  return channelContext === null && contributed ? children : null;
}
