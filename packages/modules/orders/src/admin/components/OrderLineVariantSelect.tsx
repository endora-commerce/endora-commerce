import { useEffect, useState, type ReactNode } from 'react';
import { apiClient } from '@endora-commerce/admin-kit/lib';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { Button, Select } from '@endora-commerce/admin-kit/ui';

interface AdminVariant {
  id: string;
  sku: string;
  variantAttributeValues?: Record<string, unknown> | null;
}

/**
 * Issue #3558 — the variant of an order line whose product is sold in variants. The line cannot be
 * ordered before one is chosen, so nothing is preselected: a wrong variant ships the wrong goods.
 */
export function OrderLineVariantSelect(props: {
  id: string;
  productId: string;
  productName: string;
  value: string | null;
  disabled: boolean;
  onChange: (variantId: string | null) => void;
}): ReactNode {
  const { productId } = props;
  const t = useTranslation('orders');
  const [variants, setVariants] = useState<'loading' | 'failed' | readonly AdminVariant[]>('loading');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    setVariants('loading');
    apiClient.get<{ data: AdminVariant[] }>(`/api/v1/admin/catalog/products/${productId}/variants`).then(
      (answer) => {
        if (current) setVariants(answer.data);
      },
      () => {
        if (current) setVariants('failed');
      },
    );
    return () => {
      current = false;
    };
  }, [productId, attempt]);

  if (variants === 'loading') {
    return <p className="mt-1 text-xs text-muted-foreground">{t('admin.create.variant.loading')}</p>;
  }
  if (variants === 'failed') {
    return (
      <div role="alert" className="mt-1 flex flex-wrap items-center gap-2 text-xs text-destructive">
        {t('admin.create.variant.error')}
        <Button variant="outline" size="sm" onClick={(): void => setAttempt((n) => n + 1)}>
          {t('admin.create.variant.retry')}
        </Button>
      </div>
    );
  }
  if (variants.length === 0) {
    return <p className="mt-1 text-xs text-destructive">{t('admin.create.variant.none')}</p>;
  }
  return (
    <Select
      id={props.id}
      className="mt-1"
      aria-label={t('admin.create.variant.label', { product: props.productName })}
      aria-required
      value={props.value ?? ''}
      disabled={props.disabled}
      onChange={(event): void => props.onChange(event.target.value === '' ? null : event.target.value)}
    >
      <option value="">{t('admin.create.variant.choose')}</option>
      {variants.map((variant) => {
        const label = Object.values(variant.variantAttributeValues ?? {})
          .filter((value) => value !== null && value !== '')
          .map(String)
          .join(', ');
        return (
          <option key={variant.id} value={variant.id}>
            {label === '' ? variant.sku : t('admin.create.variant.option', { label, sku: variant.sku })}
          </option>
        );
      })}
    </Select>
  );
}
