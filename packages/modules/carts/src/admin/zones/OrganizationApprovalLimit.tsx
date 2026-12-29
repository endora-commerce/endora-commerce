import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  cartApprovalLimitSchema,
  type AdminZoneProps,
  type CartApprovalLimit,
  type CartApprovalLimitView,
} from '@endora-commerce/contracts';
import { CurrencyPicker } from '@endora-commerce/admin-kit/components';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import {
  ApiError,
  apiClient,
  useSaveParticipant,
  type ParticipantIssues,
  type SaveParticipantHandlers,
} from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription, Button, EditorSection, FormField, Input } from '@endora-commerce/admin-kit/ui';

/**
 * The organization's cart approval limit (`specs/225-cart-approval-limit/`, FR-002):
 * up to what net value of goods its members' carts need no approval. An empty amount
 * is no limit.
 *
 * It is the part `cart-approval-limit` of the organization detail's one Save. The zone
 * renderer opens it to holders of `carts:approval_limit:write`, the code its two routes
 * enforce, so whoever sees it may write it.
 */
export type OrganizationApprovalLimitProps = AdminZoneProps<'organization.detail.after'>;

interface Draft {
  readonly amount: string;
  readonly currency: string;
}

const draftOf = (view: CartApprovalLimitView): Draft => ({
  amount: view.limit ? view.limit.amount.toFixed(2) : '',
  currency: view.limit?.currency ?? '',
});

/** The limit a draft names, `null` for none, or `undefined` when its amount or currency is not one. */
function limitOf(draft: Draft): CartApprovalLimit | null | undefined {
  const amount = draft.amount.replace(/\s/g, '').replace(',', '.');
  if (amount === '') return null;
  if (!/^\d+(\.\d{1,2})?$/.test(amount)) return undefined;
  const parsed = cartApprovalLimitSchema.safeParse({ amount: Number(amount), currency: draft.currency });
  return parsed.success ? parsed.data : undefined;
}

export function OrganizationApprovalLimit({ organizationId, saveSession }: OrganizationApprovalLimitProps): ReactNode {
  const t = useTranslation('carts');
  const route = `/api/v1/admin/organizations/${encodeURIComponent(organizationId)}/cart-approval-limit`;
  const [loaded, setLoaded] = useState<Draft | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoaded(null);
    setLoadError(null);
    apiClient
      .get<{ data: CartApprovalLimitView }>(route)
      .then((res) => {
        if (!cancelled) setLoaded(draftOf(res.data));
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setLoadError(err instanceof ApiError ? err.envelope.error.message : t('approvalLimit.loadError'));
        }
      });
    return (): void => {
      cancelled = true;
    };
  }, [route, attempt, t]);

  const handlers = useMemo<SaveParticipantHandlers<Draft>>(
    () => ({
      changeCount: (draft, baseline) =>
        JSON.stringify(limitOf(draft)) === JSON.stringify(limitOf(baseline)) ? 0 : 1,
      validate: async (draft): Promise<ParticipantIssues> => {
        if (limitOf(draft) !== undefined) return { fields: {} };
        const amount = limitOf({ ...draft, currency: 'EUR' }) === undefined;
        return { fields: amount ? { amount: t('approvalLimit.amountInvalid') } : { currency: t('approvalLimit.currencyRequired') } };
      },
      save: async (draft): Promise<Draft> =>
        draftOf((await apiClient.put<{ data: CartApprovalLimitView }>(route, { limit: limitOf(draft) })).data),
    }),
    [route, t],
  );
  const part = useSaveParticipant<Draft>(
    saveSession,
    { key: 'cart-approval-limit', label: t('approvalLimit.title'), writable: true, loaded },
    handlers,
  );
  const draft = part.draft ?? loaded;
  const disabled = draft === null || part.status === 'saving';
  const saveError = part.error ?? part.issues?.message ?? null;
  const edit = (change: Partial<Draft>): void => {
    if (draft) part.setDraft({ ...draft, ...change });
  };

  return (
    <EditorSection
      title={t('approvalLimit.title')}
      description={t('approvalLimit.description')}
      aria-busy={disabled && !loadError}
    >
      {loadError ? (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center gap-3">
            <span>{loadError}</span>
            <Button type="button" variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>
              {t('approvalLimit.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 md:max-w-md">
          <FormField
            label={t('approvalLimit.amount')}
            hint={t('approvalLimit.amountHint')}
            error={part.issues?.fields['amount']}
          >
            <Input
              inputMode="decimal"
              autoComplete="off"
              value={draft?.amount ?? ''}
              disabled={disabled}
              onChange={(e) => edit({ amount: e.target.value })}
            />
          </FormField>
          <FormField label={t('approvalLimit.currency')} error={part.issues?.fields['currency']}>
            <CurrencyPicker
              includeBlank
              value={draft?.currency ?? ''}
              disabled={disabled}
              onChange={(e) => edit({ currency: e.target.value })}
            />
          </FormField>
        </div>
      )}
      {saveError ? (
        <Alert variant="destructive">
          <AlertDescription>{saveError}</AlertDescription>
        </Alert>
      ) : null}
    </EditorSection>
  );
}

/** The default export the zone declaration's dynamic-import factory resolves. */
export default OrganizationApprovalLimit;
