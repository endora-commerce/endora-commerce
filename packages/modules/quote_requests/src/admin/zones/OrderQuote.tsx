import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { AdminZoneProps } from '@endora-commerce/contracts';
import { apiClient } from '@endora-commerce/admin-kit/lib';
import { EditorSection } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';

interface QuoteRow {
  readonly id: string;
  readonly businessId?: string | null;
}

/** This module's contribution to `order.detail.sidebar`: the quote the order was placed from. */
export function OrderQuote({ orderId }: AdminZoneProps<'order.detail.sidebar'>): ReactNode {
  const t = useTranslation('quote_requests');
  const [state, setState] = useState<{ orderId: string; quote: QuoteRow | null } | 'failed' | null>(null);

  useEffect(() => {
    let live = true;
    setState(null);
    apiClient
      .get<{ data: QuoteRow[] }>(`/api/v1/admin/quote-requests?convertedOrderId=${orderId}&pageSize=1`)
      .then(
        (res) => {
          if (live) setState({ orderId, quote: res.data[0] ?? null });
        },
        () => {
          if (live) setState('failed');
        },
      );
    return (): void => {
      live = false;
    };
  }, [orderId]);

  if (state === null) return null;
  return (
    <EditorSection title={t('orderQuote.title')} contentClassName="text-sm">
      {state === 'failed' ? (
        <p role="alert">{t('orderQuote.failed')}</p>
      ) : state.quote === null ? (
        <p className="text-muted-foreground">{t('orderQuote.none')}</p>
      ) : (
        <Link to={`/quote-requests/${state.quote.id}`} className="underline underline-offset-2">
          {state.quote.businessId ?? state.quote.id.slice(0, 8)}
        </Link>
      )}
    </EditorSection>
  );
}

/** The default export the zone declaration's dynamic-import factory resolves. */
export default OrderQuote;
