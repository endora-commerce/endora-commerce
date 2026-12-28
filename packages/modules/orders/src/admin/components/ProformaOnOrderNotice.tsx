import { useEffect, useState, type ReactNode } from 'react';
import type { ProformaMissingData, ProformaOnOrderResponse } from '@endora-commerce/contracts';
import { Alert, AlertDescription } from '@endora-commerce/admin-kit/ui';
import { apiClient, useAuth, useModulePresence } from '@endora-commerce/admin-kit/lib';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';

/**
 * The shop issues proformas by itself and issued none for this order, because the seller's data is
 * not complete (issue #3448): the operator is told what is missing. Asked only while the order has
 * no proforma and no VAT invoice, and only where invoices are present and may be read.
 */
export function ProformaOnOrderNotice({ orderId, awaitingProforma }: { orderId: string; awaitingProforma: boolean }): ReactNode {
  const t = useTranslation('orders');
  const { hasPermission } = useAuth();
  const { isPresent } = useModulePresence();
  const [missing, setMissing] = useState<readonly ProformaMissingData[]>([]);
  const asks = awaitingProforma && isPresent('invoices') && hasPermission('invoices:read');

  useEffect(() => {
    let current = true;
    setMissing([]);
    if (!asks) return undefined;
    // The notice is an addition to the page: without an answer the page stands as it was.
    apiClient
      .get<ProformaOnOrderResponse>(`/api/v1/admin/orders/${orderId}/proforma-on-order`)
      .then((res) => {
        if (current && res.data && 'missing' in res.data) setMissing(res.data.missing);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [orderId, asks]);

  if (missing.length === 0) return null;
  return (
    <Alert variant="warning" className="mb-4">
      <AlertDescription>
        {t('proformaOnOrder.missing', { missing: missing.map((item) => t(`proformaOnOrder.missing.${item}`)).join(', ') })}
      </AlertDescription>
    </Alert>
  );
}
