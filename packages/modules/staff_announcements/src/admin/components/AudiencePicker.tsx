import { useId, type ReactNode } from 'react';
import { AlertCircle } from 'lucide-react';
import type { StaffAnnouncementAudienceOptions } from '@endora-commerce/contracts';
import { Checkbox, FormField, Skeleton } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';

export type AudienceMode = 'everyone' | 'roles';

export interface AudiencePickerProps {
  /** `null` until the author chooses: a new announcement goes to nobody by default. */
  mode: AudienceMode | null;
  roleIds: readonly string[];
  onModeChange: (mode: AudienceMode) => void;
  onRoleIdsChange: (roleIds: string[]) => void;
  /** `GET /audience-options`; `null` while it loads. */
  options: StaffAnnouncementAudienceOptions | null;
  /** The options failed to load — the roles cannot be offered. */
  optionsFailed?: boolean;
  error?: ReactNode;
  disabled?: boolean;
}

/**
 * Who receives an announcement (`contracts/admin-ui.md` §3.2, FR-002): *Everyone*
 * or *Selected roles*, each role offered with its active member count so the
 * author sees, before publishing, how many people a choice reaches — and that a
 * role with nobody active reaches no one (edge case).
 *
 * Native radios and checkboxes, each inside its `<label>` so the whole row is
 * the target (Fitts, Jakob). The roles are a list rather than a dropdown: an
 * instance has a handful, and each needs its count beside it.
 */
export function AudiencePicker(props: AudiencePickerProps): ReactNode {
  const t = useTranslation('staff_announcements');
  const name = useId();
  const rolesGroup = useId();
  const rolesError = useId();
  // A `group` field passes no `aria-invalid` down. The refused choice carries it,
  // because a refused submit focuses the first invalid control.
  const invalid = props.error ? true : undefined;
  const known = new Set((props.options?.roles ?? []).map((role) => role.id));
  // A draft may still hold a role deleted since: shown, ticked, so it can be removed.
  const missing = props.roleIds.filter((id) => props.options !== null && !known.has(id));
  const toggle = (id: string, on: boolean): void =>
    props.onRoleIdsChange(on ? [...props.roleIds, id] : props.roleIds.filter((roleId) => roleId !== id));

  return (
    <FormField label={t('field.audience')} group required error={props.mode === 'roles' ? undefined : props.error}>
      {() => (
        <div className="space-y-2">
          <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-md py-1 sm:min-h-9">
            <input
              type="radio"
              name={name}
              value="everyone"
              className="mt-1 size-4 accent-primary"
              checked={props.mode === 'everyone'}
              disabled={props.disabled}
              aria-invalid={props.mode === 'roles' ? undefined : invalid}
              onChange={(): void => props.onModeChange('everyone')}
            />
            <span className="space-y-0.5">
              <span className="block text-sm font-medium">{t('field.audience.everyone')}</span>
              {props.options ? (
                <span className="block text-xs text-muted-foreground">
                  {t('field.audience.everyoneCount', { count: props.options.everyone.activeMemberCount })}
                </span>
              ) : null}
            </span>
          </label>
          <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md py-1 sm:min-h-9">
            <input
              type="radio"
              name={name}
              value="roles"
              className="size-4 accent-primary"
              checked={props.mode === 'roles'}
              disabled={props.disabled}
              aria-invalid={props.mode === 'roles' ? invalid : undefined}
              aria-controls={rolesGroup}
              aria-describedby={props.mode === 'roles' && props.error ? rolesError : undefined}
              onChange={(): void => props.onModeChange('roles')}
            />
            <span className="text-sm font-medium">{t('field.audience.roles')}</span>
          </label>
          {/* Above the list, not in the field's own error line under it: a long list
              would push the message behind the sticky action bar. Mounted while
              empty, so a screen reader announces the message when it arrives. */}
          {props.mode === 'roles' ? (
            <div id={rolesError} aria-live="polite" className="ml-7">
              {props.error ? (
                <p className="flex items-start gap-1 text-xs font-medium text-destructive">
                  <AlertCircle aria-hidden="true" className="mt-px size-3.5 shrink-0" />
                  <span>{props.error}</span>
                </p>
              ) : null}
            </div>
          ) : null}
          {props.mode === 'roles' ? (
            <div
              id={rolesGroup}
              role="group"
              aria-label={t('field.audience.roleList')}
              className="ml-7 max-h-72 space-y-1 overflow-y-auto border-l pl-4"
            >
              {props.options === null && !props.optionsFailed ? (
                <div aria-hidden="true" className="space-y-2 py-1">
                  <Skeleton className="h-5 w-48" />
                  <Skeleton className="h-5 w-40" />
                </div>
              ) : null}
              {props.optionsFailed ? <p className="text-sm text-destructive">{t('field.audience.optionsError')}</p> : null}
              {props.options !== null && props.options.roles.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t('field.audience.noRoles')}</p>
              ) : null}
              {(props.options?.roles ?? []).map((role) => (
                <label key={role.id} className="flex min-h-11 cursor-pointer items-center gap-3 sm:min-h-8">
                  <Checkbox
                    checked={props.roleIds.includes(role.id)}
                    disabled={props.disabled}
                    onChange={(event): void => toggle(role.id, event.target.checked)}
                  />
                  <span className="text-sm">{t('field.audience.roleOption', { name: role.name, count: role.activeMemberCount })}</span>
                </label>
              ))}
              {missing.map((id) => (
                <label key={id} className="flex min-h-11 cursor-pointer items-center gap-3 sm:min-h-8">
                  <Checkbox checked disabled={props.disabled} onChange={(): void => toggle(id, false)} />
                  <span className="text-sm italic text-muted-foreground">{t('field.audience.deletedRole')}</span>
                </label>
              ))}
            </div>
          ) : null}
        </div>
      )}
    </FormField>
  );
}
