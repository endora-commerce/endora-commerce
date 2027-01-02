import { useContext, useEffect, useId, useState, type ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';
import type { AdminZoneProps } from '@endora-commerce/contracts';
import { AppLanguageContext, useTranslation } from '@endora-commerce/admin-kit/i18n';
import { apiClient } from '@endora-commerce/admin-kit/lib';
import { Button, Select } from '@endora-commerce/admin-kit/ui';
import { orderStatusName, type OrderStatusNames } from '@endora-commerce/contracts';

/**
 * `orders`' contribution to `settings.setting.input` (`specs/208-quote-line-editing/` Q-11, Q-17):
 * the list of a reference setting whose source is `orders.status` (issue #3133). The value is one
 * status **code**; the operator sees the configured statuses by name, in their configured order.
 *
 * - It reports through `onChange` and never saves: the row's draft and the page's Save do.
 * - A stored code no status has stays the selected entry, shown as unknown and never as the code,
 *   until another status is chosen. That is said only once the statuses have loaded.
 * - While they load, or when they cannot be read, the stored value is left alone and nothing can be
 *   chosen; a failure offers a retry.
 *
 * What the status starts is the owning setting's to say, not this list's.
 */

type Statuses =
  | { readonly state: 'loading' }
  | { readonly state: 'failed' }
  | { readonly state: 'ready'; readonly statuses: readonly OrderStatusNames[] };

export default function OrderStatusReferenceInput(props: AdminZoneProps<'settings.setting.input'>): ReactNode {
  const { value, onChange, readOnly, describedById } = props;
  const t = useTranslation('orders');
  const language = useContext(AppLanguageContext)?.language ?? 'en';
  const unknownId = useId();
  const [statuses, setStatuses] = useState<Statuses>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    setStatuses({ state: 'loading' });
    apiClient
      .get<{ data: { statuses: OrderStatusNames[] } }>('/api/v1/admin/orders/statuses')
      .then((res) => {
        if (live) setStatuses({ state: 'ready', statuses: res.data.statuses });
      })
      .catch(() => {
        if (live) setStatuses({ state: 'failed' });
      });
    return () => {
      live = false;
    };
  }, [attempt]);

  if (statuses.state === 'loading') {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {t('settingsStatusInput.loading')}
      </p>
    );
  }
  if (statuses.state === 'failed') {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <p role="status" className="text-sm text-muted-foreground">
          {t('settingsStatusInput.loadFailed')}
        </p>
        <Button type="button" variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>
          {t('settingsStatusInput.retry')}
        </Button>
      </div>
    );
  }

  const code = typeof value === 'string' ? value : '';
  const stored = statuses.statuses.find((status) => status.code === code);
  const unknown = code !== '' && stored === undefined;
  const warning = unknown ? (
    <p id={unknownId} className="flex gap-1.5 text-sm text-[var(--warn-soft-fg)]">
      <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
      <span>{t('settingsStatusInput.unknownHint')}</span>
    </p>
  ) : null;

  if (readOnly) {
    return (
      <div className="space-y-1">
        <p className="text-sm">
          {stored ? orderStatusName(stored, language) : t(unknown ? 'settingsStatusInput.unknown' : 'settingsStatusInput.none')}
        </p>
        {warning}
      </div>
    );
  }

  return (
    <div className="space-y-1">
      <Select
        className="max-w-sm"
        aria-label={t('settingsStatusInput.label')}
        aria-describedby={[describedById, unknown ? unknownId : undefined].filter(Boolean).join(' ') || undefined}
        value={code}
        onChange={(event) => onChange(event.target.value)}
      >
        {code === '' ? <option value="">{t('settingsStatusInput.none')}</option> : null}
        {unknown ? <option value={code}>{t('settingsStatusInput.unknown')}</option> : null}
        {statuses.statuses.map((status) => (
          <option key={status.code} value={status.code}>
            {orderStatusName(status, language)}
          </option>
        ))}
      </Select>
      {warning}
    </div>
  );
}
