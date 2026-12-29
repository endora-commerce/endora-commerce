import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Alert, AlertDescription } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';

/** Everything on the order was given back and the order is still open: only cancelling it releases its goods. */
export function OrderToCancelNote({ orderHref }: { orderHref: string | null }): ReactNode {
  const tr = useTranslation('returns');
  return (
    <Alert variant="warning">
      <AlertDescription>
        {tr('detail.orderToCancel')}
        {orderHref && (
          <>
            {' '}
            <Link to={orderHref} className="underline underline-offset-2">
              {tr('detail.paymentMissing.openOrder')}
            </Link>
          </>
        )}
      </AlertDescription>
    </Alert>
  );
}
