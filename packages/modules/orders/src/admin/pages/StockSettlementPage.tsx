import { useEffect, useId, useState, type ReactNode } from 'react';
import { PackageCheck } from 'lucide-react';
import type { StockSettlement, StockSettlementOutcome } from '@endora-commerce/contracts';
import { ApiError, formatDateTime, useDetailResource } from '@endora-commerce/admin-kit/lib';
import { ConfirmDialog, DetailHeaderActions, RowActionMenuItem } from '@endora-commerce/admin-kit/components';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  DetailSkeleton,
  EditorSection,
  EmptyState,
  HelpTip,
  PageHeader,
  TabPanel,
  Tabs,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  useInlineStatus,
} from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { applyProgress, stockSettlementApi, writeScope } from '../stock-settlement/api.js';
import { ApplyDialog } from '../stock-settlement/ApplyDialog.js';
import { SettlementItems } from '../stock-settlement/SettlementItems.js';

/** How often a settlement being prepared or applied is read again. */
export const STOCK_SETTLEMENT_POLL_MS = 2000;

const OUTCOMES: readonly StockSettlementOutcome[] = ['consume', 'free', 'left_to_run', 'listed'];

function messageOf(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.envelope.error.message : fallback;
}

/**
 * Issue #3898, part 3 — settling the stock of orders sent before the 0.118.0 upgrade, at
 * `/orders/stock-settlement` (not in the sidebar; the palette, the inventory tab and the setting's
 * notice lead here).
 *
 * One settlement at a time, read again every few seconds while it is being prepared or applied:
 *
 *   - none yet, or the last abandoned: what it is and **Prepare a preview**;
 *   - previewing: a progress line;
 *   - previewed: the totals per outcome, the products whose *can be ordered* rises, the returns
 *     sentence, the lines (filterable by outcome and reason) and the listed lines with the
 *     operator's confirmation. **Apply…** is the one primary action; abandoning is in "More";
 *   - applying: a progress bar, and **Continue applying** when a batch failed;
 *   - finished: what was written, what changed since the preview, whether anything differs from it,
 *     and the low-stock e-mail.
 */
export function StockSettlementPage(): ReactNode {
  const t = useTranslation('orders');
  const core = useTranslation('core');
  const { language } = useTranslationContext();
  const status = useInlineStatus();
  const idBase = useId();
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [abandoning, setAbandoning] = useState(false);
  const [tab, setTab] = useState<'items' | 'listed'>('items');
  const [override, setOverride] = useState<StockSettlement | null>(null);

  const resource = useDetailResource<StockSettlement | null>('current', () => stockSettlementApi.readCurrent());
  const { refresh } = resource;
  const settlement = override ?? resource.data;

  useEffect(() => setOverride(null), [resource.data]);

  const moving = settlement?.status === 'previewing' || settlement?.status === 'applying';
  useEffect(() => {
    if (!moving) return;
    const timer = setInterval(() => void refresh(), STOCK_SETTLEMENT_POLL_MS);
    return (): void => clearInterval(timer);
  }, [moving, refresh]);

  if (resource.initialLoading) return <DetailSkeleton label={t('stockSettlement.loading')} tabs={false} />;
  if (resource.data === null && resource.error !== null) {
    return (
      <>
        <Header />
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            {messageOf(resource.error, t('stockSettlement.loadError'))}
            <Button variant="outline" size="sm" onClick={(): void => void refresh()}>
              {core('common.action.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      </>
    );
  }

  const act = async (run: () => Promise<unknown>, done?: string): Promise<boolean> => {
    setBusy(true);
    setActionError(null);
    try {
      await run();
      if (done) status.show(done);
      await refresh();
      return true;
    } catch (err) {
      setActionError(messageOf(err, t('stockSettlement.actionFailed')));
      await refresh();
      return false;
    } finally {
      setBusy(false);
    }
  };

  const prepare = (): void => void act(() => stockSettlementApi.prepareSettlement());
  const fresh = settlement === null || settlement.status === 'abandoned';

  const primary =
    settlement?.status === 'previewed' ? (
      <Button type="button" disabled={busy} onClick={(): void => setApplying(true)}>
        {t('stockSettlement.action.apply')}
      </Button>
    ) : settlement?.status === 'applying' && settlement.lastError !== null ? (
      <Button type="button" disabled={busy} aria-busy={busy || undefined} onClick={(): void => void act(() => stockSettlementApi.applySettlement(settlement.id))}>
        {t('stockSettlement.action.continue')}
      </Button>
    ) : settlement?.status === 'finished' ? (
      <Button type="button" variant="outline" disabled={busy} aria-busy={busy || undefined} onClick={prepare}>
        {t('stockSettlement.action.prepareAgain')}
      </Button>
    ) : undefined;

  return (
    <>
      <Header
        actions={
          <DetailHeaderActions status={status.props} moreBusy={busy} primary={primary}>
            {settlement?.status === 'previewed' || settlement?.status === 'previewing' ? (
              <RowActionMenuItem destructive onSelect={(): void => setAbandoning(true)}>
                {t('stockSettlement.action.abandon')}
              </RowActionMenuItem>
            ) : null}
          </DetailHeaderActions>
        }
      />

      {actionError !== null ? (
        <Alert variant="destructive" className="mb-4">
          <AlertDescription>{actionError}</AlertDescription>
        </Alert>
      ) : null}

      {fresh ? (
        <Card>
          <CardContent className="py-8">
            <EmptyState
              icon={<PackageCheck aria-hidden="true" />}
              title={t('stockSettlement.empty.title')}
              description={t('stockSettlement.empty.description')}
              action={
                <Button type="button" disabled={busy} aria-busy={busy || undefined} onClick={prepare}>
                  {t('stockSettlement.action.prepare')}
                </Button>
              }
            />
          </CardContent>
        </Card>
      ) : settlement.status === 'previewing' ? (
        <Card>
          <CardContent className="space-y-3 py-6">
            <h2 className="text-sm font-medium">{t('stockSettlement.preparing.title')}</h2>
            <progress className="h-2 w-full" aria-label={t('stockSettlement.preparing.title')} />
            <p role="status" aria-live="polite" className="text-sm text-muted-foreground">
              {t('stockSettlement.preparing.count', { count: settlement.progress.items })}
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-(--section-gap)" {...resource.busyProps}>
          {settlement.status === 'applying' ? <Applying settlement={settlement} /> : null}
          {settlement.status === 'finished' ? <Result settlement={settlement} language={language} /> : null}

          {settlement.status === 'previewed' ? (
            <>
              <Alert variant="warning">
                <AlertDescription>{t('stockSettlement.returns')}</AlertDescription>
              </Alert>
              <p className="text-sm text-muted-foreground">{t('stockSettlement.asOf', { date: formatDateTime(settlement.asOf, language) })}</p>
              <OutcomeCards settlement={settlement} />
              <Orderable settlement={settlement} />
            </>
          ) : null}

          <Card>
            <CardContent className="space-y-4 pt-4">
              <Tabs
                idBase={idBase}
                value={tab}
                onValueChange={setTab}
                items={[
                  { value: 'items', label: t('stockSettlement.tab.items') },
                  {
                    value: 'listed',
                    label: t('stockSettlement.tab.listed'),
                    ...(settlement.totals ? { count: settlement.totals.byOutcome.listed.allocations } : {}),
                  },
                ]}
                controlsPanel
              />
              <TabPanel idBase={idBase} value={tab}>
                <SettlementItems
                  key={`${settlement.id}:${tab}`}
                  settlement={settlement}
                  mode={tab === 'listed' ? 'listed' : 'all'}
                  canConfirm={settlement.status === 'previewed'}
                  onConfirmed={(next, confirmed): void => {
                    setOverride(next);
                    status.show(t('stockSettlement.listed.confirmed', { count: confirmed }));
                  }}
                />
              </TabPanel>
            </CardContent>
          </Card>
        </div>
      )}

      {applying && settlement !== null ? (
        <ApplyDialog
          {...writeScope(settlement)}
          busy={busy}
          error={applyError}
          onCancel={(): void => {
            setApplying(false);
            setApplyError(null);
          }}
          onConfirm={(): void => {
            void (async (): Promise<void> => {
              setBusy(true);
              setApplyError(null);
              try {
                await stockSettlementApi.applySettlement(settlement.id);
                setApplying(false);
                await refresh();
              } catch (err) {
                setApplyError(messageOf(err, t('stockSettlement.actionFailed')));
              } finally {
                setBusy(false);
              }
            })();
          }}
        />
      ) : null}

      {abandoning && settlement !== null ? (
        <ConfirmDialog
          title={t('stockSettlement.action.abandon')}
          message={t('stockSettlement.abandon.message')}
          confirmLabel={t('stockSettlement.action.abandon')}
          cancelLabel={t('stockSettlement.apply.keep')}
          destructive
          busy={busy}
          onConfirm={(): void => {
            void act(() => stockSettlementApi.abandonSettlement(settlement.id), t('stockSettlement.action.abandoned')).then(() => setAbandoning(false));
          }}
          onCancel={(): void => setAbandoning(false)}
        />
      ) : null}
    </>
  );
}

function Header({ actions }: { actions?: ReactNode }): ReactNode {
  const t = useTranslation('orders');
  return (
    <PageHeader
      title={t('stockSettlement.title')}
      description={t('stockSettlement.description')}
      help={t('stockSettlement.help')}
      {...(actions ? { actions } : {})}
    />
  );
}

/** The totals per outcome, one card each, its meaning behind a tip. */
function OutcomeCards({ settlement }: { settlement: StockSettlement }): ReactNode {
  const t = useTranslation('orders');
  const idBase = useId();
  const totals = settlement.totals;
  if (!totals) return null;
  return (
    <section aria-label={t('stockSettlement.card.orders', { orders: totals.orders, allocations: totals.allocations })} className="space-y-2">
      <p className="text-sm text-muted-foreground">{t('stockSettlement.card.orders', { orders: totals.orders, allocations: totals.allocations })}</p>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {OUTCOMES.map((outcome) => (
          <li key={outcome}>
            <Card className="h-full">
              <CardHeader className="pb-2">
                <CardTitle id={`${idBase}-${outcome}`} className="flex items-center gap-1 text-sm font-medium">
                  {t(`stockSettlement.outcome.${outcome}`)}
                  <HelpTip subjectId={`${idBase}-${outcome}`}>{t(`stockSettlement.outcome.help.${outcome}`)}</HelpTip>
                </CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-2xl font-semibold tabular-nums">{totals.byOutcome[outcome].units}</p>
                <p className="text-xs text-muted-foreground">
                  {t('stockSettlement.card.count', { allocations: totals.byOutcome[outcome].allocations, units: totals.byOutcome[outcome].units })}
                </p>
              </CardContent>
            </Card>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The products a free makes orderable again, with *can be ordered* before and after. */
function Orderable({ settlement }: { settlement: StockSettlement }): ReactNode {
  const t = useTranslation('orders');
  const rising = (settlement.totals?.products ?? []).filter((product) => product.orderableAfter > product.orderableBefore);
  return (
    <Card>
      <CardContent className="pt-4">
        <EditorSection title={t('stockSettlement.orderable.title')} description={t('stockSettlement.orderable.description')}>
          {rising.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('stockSettlement.orderable.none')}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('stockSettlement.column.product')}</TableHead>
                  <TableHead className="text-right">{t('stockSettlement.column.orderable')}</TableHead>
                  <TableHead className="text-right">{t('stockSettlement.column.onHand')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rising.map((product) => (
                  <TableRow key={product.productId}>
                    <TableCell>
                      <span className="grid">
                        <span>{product.name ?? t('stockSettlement.unknownProduct')}</span>
                        {product.sku ? <span className="text-xs text-muted-foreground">{product.sku}</span> : null}
                      </span>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {t('stockSettlement.change', { before: product.orderableBefore, after: product.orderableAfter })}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {t('stockSettlement.change', { before: product.onHandBefore, after: product.onHandAfter })}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </EditorSection>
      </CardContent>
    </Card>
  );
}

function Applying({ settlement }: { settlement: StockSettlement }): ReactNode {
  const t = useTranslation('orders');
  const progress = applyProgress(settlement);
  return (
    <Card>
      <CardContent className="space-y-3 py-6">
        <h2 className="text-sm font-medium">{t('stockSettlement.applying.title')}</h2>
        <progress className="h-2 w-full" max={Math.max(progress.total, 1)} value={progress.done} aria-label={t('stockSettlement.applying.title')} />
        <p role="status" aria-live="polite" className="text-sm text-muted-foreground">
          {t('stockSettlement.applying.count', { done: progress.done, total: progress.total })}
        </p>
        {settlement.lastError !== null ? (
          <Alert variant="warning">
            <AlertTitle>{t('stockSettlement.lastError.title')}</AlertTitle>
            <AlertDescription>{t('stockSettlement.lastError.body', { error: settlement.lastError })}</AlertDescription>
          </Alert>
        ) : null}
      </CardContent>
    </Card>
  );
}

function Result({ settlement, language }: { settlement: StockSettlement; language: string }): ReactNode {
  const t = useTranslation('orders');
  const applied = settlement.applied;
  if (!applied) return null;
  const done = applied.done.consume.units + applied.done.free.units;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('stockSettlement.result.title')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {settlement.finishedAt ? (
          <p className="text-sm text-muted-foreground">{t('stockSettlement.result.finishedAt', { date: formatDateTime(settlement.finishedAt, language) })}</p>
        ) : null}
        <Alert variant={applied.differsFromPreview ? 'warning' : 'default'}>
          <AlertDescription>{t(applied.differsFromPreview ? 'stockSettlement.result.differs' : 'stockSettlement.result.same')}</AlertDescription>
        </Alert>
        <dl className="grid gap-3 text-sm sm:grid-cols-3">
          <div className="space-y-1">
            <dt className="text-xs text-muted-foreground">{t('stockSettlement.result.done')}</dt>
            <dd className="tabular-nums">
              {t('stockSettlement.card.count', { allocations: applied.done.consume.allocations + applied.done.free.allocations, units: done })}
            </dd>
          </div>
          <div className="space-y-1">
            <dt className="text-xs text-muted-foreground">{t('stockSettlement.result.changed')}</dt>
            <dd className="tabular-nums">
              {t('stockSettlement.card.count', { allocations: applied.changedSincePreview.allocations, units: applied.changedSincePreview.units })}
            </dd>
          </div>
          <div className="space-y-1">
            <dt className="text-xs text-muted-foreground">{t('stockSettlement.result.skipped')}</dt>
            <dd className="tabular-nums">
              {t('stockSettlement.card.count', { allocations: applied.skipped.allocations, units: applied.skipped.units })}
            </dd>
          </div>
        </dl>
        <p className="text-sm">
          {settlement.digestSentAt
            ? t('stockSettlement.result.digestSent', { date: formatDateTime(settlement.digestSentAt, language) })
            : t('stockSettlement.result.digestPending')}
        </p>
        {applied.products.length > 0 ? (
          <EditorSection title={t('stockSettlement.result.productsTitle')}>
            <ul className="divide-y text-sm">
              {applied.products.map((product) => (
                <li key={product.productId} className="flex flex-wrap items-center justify-between gap-3 py-2">
                  <span>{product.name ?? t('stockSettlement.unknownProduct')}</span>
                  <span className="flex flex-wrap gap-3 tabular-nums text-muted-foreground">
                    {product.onHandTaken > 0 ? <span>{t('stockSettlement.result.onHandTaken', { count: product.onHandTaken })}</span> : null}
                    {product.reservedFreed > 0 ? <span>{t('stockSettlement.result.reservedFreed', { count: product.reservedFreed })}</span> : null}
                    {product.orderableAdded > 0 ? <span>{t('stockSettlement.result.orderableAdded', { count: product.orderableAdded })}</span> : null}
                  </span>
                </li>
              ))}
            </ul>
          </EditorSection>
        ) : null}
      </CardContent>
    </Card>
  );
}

/** The registry reads a route component's default export (feature 091, FR-013). */
export default StockSettlementPage;
