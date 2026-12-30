import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { AdminReturnRow, AdminZoneProps, ReturnStatusDto } from '@endora-commerce/contracts';
import { EditorSection } from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { returnsClient } from '../api/returns-client.js';
import { returnStatusName } from '../labels.js';

/** `returns`' contribution to `order.detail.sidebar`: the order's returns and complaints. */
export function OrderReturns({ orderId }: AdminZoneProps<'order.detail.sidebar'>): ReactNode {
  const tr = useTranslation('returns');
  const { language } = useTranslationContext();
  const [rows, setRows] = useState<AdminReturnRow[] | null>(null);
  const [statuses, setStatuses] = useState<ReturnStatusDto[]>([]);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    setRows(null);
    setFailed(false);
    Promise.all([
      returnsClient.list(`?q=${encodeURIComponent(orderId)}&pageSize=200`),
      returnsClient.statuses().then(
        (graph) => graph.statuses,
        () => [],
      ),
    ]).then(
      ([list, names]) => {
        if (!live) return;
        setRows(list.rows);
        setStatuses(names);
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return (): void => {
      live = false;
    };
  }, [orderId]);

  if (!failed && rows === null) return null;
  const statusOf = (row: AdminReturnRow): string => {
    const status = statuses.find((s) => s.code === row.statusCode);
    return status ? returnStatusName(status, language) : row.statusLabel;
  };

  return (
    <EditorSection title={tr('orderReturns.title')} contentClassName="space-y-2 text-sm">
      {failed ? <p role="alert">{tr('orderReturns.failed')}</p> : null}
      {rows?.length === 0 ? <p className="text-muted-foreground">{tr('orderReturns.none')}</p> : null}
      {rows && rows.length > 0 ? (
        <ul className="space-y-1">
          {rows.map((row) => (
            <li key={row.id} className="[overflow-wrap:anywhere]">
              <Link to={`/returns/${row.id}`} className="underline underline-offset-2">
                {row.reference}
              </Link>{' '}
              <span className="text-muted-foreground">
                {tr(`orderReturns.kind.${row.kind}`)} · {statusOf(row)}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </EditorSection>
  );
}

/** The default export the zone declaration's dynamic-import factory resolves. */
export default OrderReturns;
