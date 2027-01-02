import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Check, ListChecks } from 'lucide-react';
import {
  KNOWN_STOCK_SETTLEMENT_REASONS,
  type StockSettlement,
  type StockSettlementItem,
  type StockSettlementOutcome,
} from '@endora-commerce/contracts';
import { ApiError, formatNumber } from '@endora-commerce/admin-kit/lib';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Checkbox,
  EmptyState,
  Label,
  Select,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { stockSettlementApi } from './api.js';

const OUTCOMES: readonly StockSettlementOutcome[] = ['consume', 'free', 'left_to_run', 'listed'];
const KNOWN_REASONS: ReadonlySet<string> = new Set(KNOWN_STOCK_SETTLEMENT_REASONS);
const PAGE = 50;

type Translate = ReturnType<typeof useTranslation>;

/**
 * A line's state. A line that was never to be written — listed and not confirmed, or left to the ERP —
 * ends `skipped`, as an item that is no longer open does, and the stored state does not tell whether it
 * still holds its reservation. So it says only that the settlement left it as it was.
 */
function stateLabel(t: Translate, item: StockSettlementItem): string {
  const kept = item.state === 'skipped' && (item.outcome === 'listed' || item.outcome === 'left_to_run');
  return t(`stockSettlement.state.${kept ? 'kept' : item.state}`);
}

/** A reason's label; a reason a later release adds reads as its code rather than as nothing. */
export function reasonLabel(t: Translate, reason: string): string {
  return KNOWN_REASONS.has(reason) ? t(`stockSettlement.reason.${reason}`) : reason;
}

function productLabel(t: Translate, item: StockSettlementItem): string {
  return item.productName ?? t('stockSettlement.unknownProduct');
}

/**
 * What tells the line's article apart: a variant's line its variant's SKU — never the product's, which
 * every variant shares and which would read as the line's own — and any other line the product's.
 */
function skuLabel(t: Translate, item: StockSettlementItem): string | null {
  return item.variantId === null ? item.productSku : (item.variantSku ?? t('stockSettlement.unknownVariant'));
}

/**
 * Issue #3898, part 3 — a settlement's lines, a page at a time.
 *
 * `mode="all"` filters by outcome and by reason. `mode="listed"` shows the lines left to the operator:
 * those still waiting while the settlement is previewed, and those nobody confirmed once it is not, with "On hand is now the shelf count: free the reservation" per line and for a
 * selection; it is offered only while the settlement is previewed (`canConfirm`). An order is named
 * only when the server names it, which it does for a reader who may read orders.
 */
export function SettlementItems({
  settlement,
  mode,
  canConfirm,
  onConfirmed,
}: {
  settlement: StockSettlement;
  mode: 'all' | 'listed';
  canConfirm: boolean;
  onConfirmed: (next: StockSettlement, confirmed: number) => void;
}): ReactNode {
  const t = useTranslation('orders');
  const { language } = useTranslationContext();
  const core = useTranslation('core');
  const idBase = useId();
  const [outcome, setOutcome] = useState<StockSettlementOutcome | ''>('');
  const [reason, setReason] = useState('');
  const [items, setItems] = useState<StockSettlementItem[] | null>(null);
  const [total, setTotal] = useState(0);
  const [cursor, setCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const request = useRef(0);

  const load = useCallback(
    async (after: string | null): Promise<void> => {
      const mine = ++request.current;
      setLoading(true);
      setError(null);
      try {
        const filter =
          mode === 'listed'
            ? { outcome: 'listed' as const, state: canConfirm ? ('pending' as const) : undefined }
            : { outcome: outcome || undefined, reason: reason || undefined };
        const page = await stockSettlementApi.readItems(settlement.id, { ...filter, cursor: after, limit: PAGE });
        if (mine !== request.current) return;
        setItems((previous) => (after === null || previous === null ? page.lines : [...previous, ...page.lines]));
        setTotal(page.total);
        setCursor(page.cursor);
        setHasMore(page.hasMore);
      } catch (err) {
        if (mine !== request.current) return;
        setError(err instanceof ApiError ? err.envelope.error.message : t('stockSettlement.items.loadError'));
      } finally {
        if (mine === request.current) setLoading(false);
      }
    },
    [settlement.id, mode, canConfirm, outcome, reason, t],
  );

  useEffect(() => {
    setSelected(new Set());
    void load(null);
    // The status too: what an apply did to the lines is read again when it ends.
  }, [load, settlement.status]);

  const confirm = async (itemIds: readonly string[]): Promise<void> => {
    if (itemIds.length === 0) return;
    setBusy(true);
    setActionError(null);
    try {
      const result = await stockSettlementApi.confirmItems(settlement.id, itemIds);
      setSelected(new Set());
      onConfirmed(result.settlement, result.confirmed);
      await load(null);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.envelope.error.message : t('stockSettlement.actionFailed'));
    } finally {
      setBusy(false);
    }
  };

  const reasons = settlement.reasons.map((entry) => entry.reason);
  const filtered = mode === 'all' && (outcome !== '' || reason !== '');
  const confirmable = mode === 'listed' && canConfirm;
  const pageIds = (items ?? []).map((item) => item.id);
  const allSelected = pageIds.length > 0 && pageIds.every((id) => selected.has(id));
  const toggle = (id: string): void =>
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div className="space-y-4">
      {mode === 'all' ? (
        <div className="flex flex-wrap items-end gap-4">
          <div className="grid gap-1.5">
            <Label htmlFor={`${idBase}-outcome`}>{t('stockSettlement.filter.outcome')}</Label>
            <Select
              id={`${idBase}-outcome`}
              value={outcome}
              onChange={(event): void => setOutcome(event.target.value as StockSettlementOutcome | '')}
            >
              <option value="">{t('stockSettlement.filter.any')}</option>
              {OUTCOMES.map((value) => (
                <option key={value} value={value}>
                  {t(`stockSettlement.outcome.${value}`)}
                </option>
              ))}
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${idBase}-reason`}>{t('stockSettlement.filter.reason')}</Label>
            <Select id={`${idBase}-reason`} value={reason} onChange={(event): void => setReason(event.target.value)}>
              <option value="">{t('stockSettlement.filter.any')}</option>
              {reasons.map((value) => (
                <option key={value} value={value}>
                  {reasonLabel(t, value)}
                </option>
              ))}
            </Select>
          </div>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          {t(
            canConfirm
              ? 'stockSettlement.listed.description'
              : // Issue #3964 — "left as they were" only once the run has ended; while it runs, it leaves them.
                settlement.status === 'applying'
                ? 'stockSettlement.listed.descriptionApplying'
                : 'stockSettlement.listed.descriptionClosed',
          )}
        </p>
      )}

      <p role="status" aria-live="polite" className="text-sm text-muted-foreground">
        {items !== null && !loading ? t('stockSettlement.filter.count', { count: formatNumber(total, language) }) : ''}
      </p>

      {confirmable && (items?.length ?? 0) > 0 ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="outline"
            className="h-auto min-h-9 max-w-full whitespace-normal text-left"
            disabled={selected.size === 0}
            aria-disabled={busy || undefined}
            aria-busy={busy || undefined}
            onClick={(): void => {
              if (!busy) void confirm([...selected]);
            }}
          >
            <Check aria-hidden="true" />
            {t('stockSettlement.listed.confirm')}
          </Button>
        </div>
      ) : null}

      {actionError !== null ? (
        <Alert variant="destructive">
          <AlertDescription>{actionError}</AlertDescription>
        </Alert>
      ) : null}

      {error !== null ? (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            {error}
            <Button variant="outline" size="sm" onClick={(): void => void load(null)}>
              {core('common.action.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {items === null && loading ? (
        <div className="space-y-2" aria-hidden="true">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
        </div>
      ) : items !== null && items.length === 0 && error === null ? (
        filtered ? (
          <EmptyState
            variant="no-results"
            description={t('stockSettlement.items.empty')}
            onClearFilters={(): void => {
              setOutcome('');
              setReason('');
            }}
          />
        ) : (
          <EmptyState
            icon={<ListChecks aria-hidden="true" />}
            title={mode === 'listed' ? t('stockSettlement.listed.empty') : t('stockSettlement.items.empty')}
          />
        )
      ) : items !== null ? (
        <div aria-busy={loading || busy || undefined}>
          <Table>
            <TableHeader>
              <TableRow>
                {confirmable ? (
                  <TableHead className="w-10">
                    <Checkbox
                      aria-label={t('stockSettlement.listed.selectAll')}
                      checked={allSelected}
                      onChange={(): void => setSelected(allSelected ? new Set() : new Set(pageIds))}
                    />
                  </TableHead>
                ) : null}
                <TableHead>{t('stockSettlement.column.product')}</TableHead>
                <TableHead>{t('stockSettlement.column.order')}</TableHead>
                <TableHead>{t('stockSettlement.column.warehouse')}</TableHead>
                <TableHead className="text-right">{t('stockSettlement.column.units')}</TableHead>
                {mode === 'all' ? <TableHead>{t('stockSettlement.column.outcome')}</TableHead> : null}
                <TableHead>{t('stockSettlement.column.reason')}</TableHead>
                {settlement.status !== 'previewed' ? <TableHead>{t('stockSettlement.column.state')}</TableHead> : null}
                {confirmable ? <TableHead className="w-12" /> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((item) => {
                const product = productLabel(t, item);
                const sku = skuLabel(t, item);
                const named = item.variantId === null ? product : `${product}, ${sku}`;
                return (
                  <TableRow key={item.id}>
                    {confirmable ? (
                      <TableCell>
                        <Checkbox
                          aria-label={t('stockSettlement.listed.select', { product: named })}
                          checked={selected.has(item.id)}
                          onChange={(): void => toggle(item.id)}
                        />
                      </TableCell>
                    ) : null}
                    <TableCell>
                      <span className="grid">
                        <span>{product}</span>
                        {sku ? <span className="text-xs text-muted-foreground">{sku}</span> : null}
                      </span>
                    </TableCell>
                    <TableCell>
                      {item.order ? (
                        <Link className="underline underline-offset-2" to={`/orders/${item.order.id}`}>
                          {item.order.businessId ?? item.order.id.slice(0, 8)}
                        </Link>
                      ) : (
                        <span className="text-muted-foreground" title={t('stockSettlement.orderHiddenHelp')}>
                          {t('stockSettlement.orderHidden')}
                        </span>
                      )}
                    </TableCell>
                    <TableCell>{item.warehouseName ?? '—'}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatNumber(item.units, language)}</TableCell>
                    {mode === 'all' ? (
                      <TableCell>
                        <Badge variant="outline">{t(`stockSettlement.outcome.${item.outcome}`)}</Badge>
                      </TableCell>
                    ) : null}
                    <TableCell>{reasonLabel(t, item.reason)}</TableCell>
                    {settlement.status !== 'previewed' ? <TableCell>{stateLabel(t, item)}</TableCell> : null}
                    {confirmable ? (
                      <TableCell>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="pointer-coarse:size-11"
                          aria-label={t('stockSettlement.listed.confirmOne', { product: named })}
                          aria-disabled={busy || undefined}
                          onClick={(): void => {
                            if (!busy) void confirm([item.id]);
                          }}
                        >
                          <Check aria-hidden="true" />
                        </Button>
                      </TableCell>
                    ) : null}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          {hasMore ? (
            <div className="mt-3 flex justify-center">
              <Button type="button" variant="outline" aria-busy={loading || undefined} onClick={(): void => void load(cursor)}>
                {t('stockSettlement.items.more')}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
