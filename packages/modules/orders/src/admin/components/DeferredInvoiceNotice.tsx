import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { DeferredInvoice, DeferredInvoiceResponse } from '@endora-commerce/contracts';
import { Alert, AlertDescription } from '@endora-commerce/admin-kit/ui';
import { apiClient, useAuth, useModulePresence } from '@endora-commerce/admin-kit/lib';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';

/**
 * The order's automatic VAT invoice waits for a return to be settled (issue
 * #2903): the operator is told which return to finish, and that the invoice
 * then follows by itself. Asked only while the order has no VAT invoice, and
 * only where invoices are present and may be read.
 */
export function DeferredInvoiceNotice({ orderId, awaitingInvoice }: { orderId: string; awaitingInvoice: boolean }): ReactNode {
  const t = useTranslation('orders');
  const { hasPermission } = useAuth();
  const { isPresent } = useModulePresence();
  const [waiting, setWaiting] = useState<DeferredInvoice | null>(null);
  const asks = awaitingInvoice && isPresent('invoices') && hasPermission('invoices:read');

  useEffect(() => {
    let current = true;
    setWaiting(null);
    if (!asks) return undefined;
    // The notice is an addition to the page: without an answer the page stands as it was.
    apiClient
      .get<DeferredInvoiceResponse>(`/api/v1/admin/orders/${orderId}/deferred-invoice`)
      .then((res) => {
        if (current && res.data && 'since' in res.data) setWaiting(res.data);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [orderId, asks]);

  if (!waiting) return null;
  const { returnCaseId, returnReference } = waiting;
  return (
    <Alert variant="warning" className="mb-4">
      <AlertDescription>
        {returnReference ? t('deferredInvoice.waits', { reference: returnReference }) : t('deferredInvoice.waitsUnnamed')}
        {returnCaseId && returnReference && isPresent('returns') && hasPermission('returns:read') ? (
          <>
            {' '}
            <Link to={`/returns/${returnCaseId}`} className="font-medium underline">
              {t('deferredInvoice.openReturn', { reference: returnReference })}
            </Link>
          </>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
