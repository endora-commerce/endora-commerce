import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { PackageCheck } from 'lucide-react';
import type { StockSettlement, StockSettlementOutcome } from '@endora-commerce/contracts';
import { ApiError, formatDateTime, formatNumber, useDetailResource } from '@endora-commerce/admin-kit/lib';
import { ConfirmDialog, DetailHeaderActions, RowActionMenuItem, useBreadcrumbTrail } from '@endora-commerce/admin-kit/components';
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

/**
 * Issue #3964 — how long a settlement being prepared or applied may stand still before the screen
 * says that it is slow or has stopped and offers to carry on. A minute: the preview's totals and the
 * apply's finish write nothing while they run, and either can take well over 20 s on a large shop.
 */
export const STOCK_SETTLEMENT_STALL_MS = 60_000;

/**
 * Issue #3964 — what *Continue* may meet when the run finished meanwhile: the settlement is read
 * again rather than shown as an error. A first start still shows them.
 */
const CONTINUE_OVERTAKEN: ReadonlySet<string> = new Set(['STOCK_SETTLEMENT_OPEN', 'STOCK_SETTLEMENT_NOT_PREVIEWED']);

const OUTCOMES: readonly StockSettlementOutcome[] = ['consume', 'free', 'left_to_run', 'listed'];

function messageOf(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.envelope.error.message : fallback;
}

/**
 * Issue #3964 — whether a settlement being prepared or applied has stood still for
 * {@link STOCK_SETTLEMENT_STALL_MS}: the wait starts again whenever `moved` changes — the settlement,
 * its status, its progress, its last step or its last failure — and after any action.
 */
function useStalled(active: boolean, moved: string): boolean {
  const [stalled, setStalled] = useState(false);
  useEffect(() => {
    setStalled(false);
    if (!active) return;
    const timer = setTimeout(() => setStalled(true), STOCK_SETTLEMENT_STALL_MS);
    return (): void => clearTimeout(timer);
  }, [active, moved]);
  return stalled;
}

/** Codes a second try cannot change: the administrator's reach, and `inventory` being off. */
const FINAL_REFUSALS: ReadonlySet<string> = new Set(['STOCK_SETTLEMENT_SCOPE_REFUSED', 'MODULE_DISABLED']);
const codeOf = (err: unknown): string | null => (err instanceof ApiError ? err.envelope.error.code : null);

/** What applying would leave unwritten: `null` while something would be written. */
function nothingToWrite(settlement: StockSettlement): 'none' | 'listedOnly' | 'leftToRun' | null {
  const totals = settlement.totals;
  if (settlement.status !== 'previewed' || !totals || writeScope(settlement).reserved > 0) return null;
  if (totals.allocations === 0) return 'none';
  return totals.byOutcome.listed.allocations > 0 ? 'listedOnly' : 'leftToRun';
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
 *   - previewing or applying and standing still for about a minute: that it is slow or has stopped,
 *     and **Continue preparing** or **Continue applying**; while `orders.stock.consume_on_sent` is
 *     off, that instead, with no button, and the button as soon as it is back on; while the reads
 *     fail, that the reading failed, and no stall (issue #3964);
 *   - finished: what was written, what changed since the preview, whether anything differs from it,
 *     and the low-stock e-mail.
 *
 * A preview that would write nothing says so and offers no apply. Only a start, an end and a failed
 * batch are announced; the counts read again every few seconds are not live regions. A refusal no
 * second try changes (the administrator sees only some customers, or `inventory` is off) offers no
 * retry.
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
  const [preparingAgain, setPreparingAgain] = useState(false);
  // Moves on every action, so that the wait for a stalled settlement starts again after it.
  const [acted, setActed] = useState(0);
  useBreadcrumbTrail([{ label: t('stockSettlement.title') }]);

  const resource = useDetailResource<StockSettlement | null>('current', () => stockSettlementApi.readCurrent());
  const { refresh } = resource;
  const settlement = override ?? resource.data;

  useEffect(() => setOverride(null), [resource.data]);

  // Announced once each: a preview ready, a settlement finished, a batch that was not saved.
  const seen = useRef<{ status: StockSettlement['status'] | null; failed: boolean } | null>(null);
  const { show } = status;
  useEffect(() => {
    if (!settlement) return;
    const before = seen.current;
    const failed = settlement.lastError !== null;
    seen.current = { status: settlement.status, failed };
    if (before === null) return;
    if (before.status === 'previewing' && settlement.status === 'previewed') show(t('stockSettlement.announce.previewed'));
    else if (before.status === 'applying' && settlement.status === 'finished') show(t('stockSettlement.announce.finished'));
    else if (!before.failed && failed) show(t('stockSettlement.announce.failed'), 'error');
  }, [settlement, show, t]);

  const moving = settlement?.status === 'previewing' || settlement?.status === 'applying';
  useEffect(() => {
    if (!moving) return;
    const timer = setInterval(() => void refresh(), STOCK_SETTLEMENT_POLL_MS);
    return (): void => clearInterval(timer);
  }, [moving, refresh]);

  // Issue #3964 — slow or stopped. Not while the switch is off, which the screen says instead; not
  // after a failed batch, which already offers to carry on; and not while the reads themselves fail,
  // which is no sign of the run: the screen says the reading failed, and waits again once it reads.
  const readFailed = resource.error !== null && resource.data !== null;
  const switchedOff = moving && settlement?.consumeOnSent === false;
  const moved = settlement
    ? [settlement.id, settlement.status, settlement.progress.items, settlement.progress.pending, settlement.lastProgressAt ?? '', settlement.lastError, acted].join('|')
    : '';
  const stalled = useStalled(moving && !switchedOff && settlement?.lastError === null && !readFailed, moved);
  // The switch back on: nothing runs until the job is queued again, so the button is offered at once
  // rather than after a minute, until the settlement moves or an action runs.
  const wasOff = useRef(false);
  const [resumedAt, setResumedAt] = useState<string | null>(null);
  useEffect(() => {
    if (switchedOff) {
      wasOff.current = true;
      return;
    }
    if (wasOff.current && moving) {
      wasOff.current = false;
      setResumedAt(moved);
    }
  }, [switchedOff, moving, moved]);
  const offerContinue = stalled || (resumedAt !== null && resumedAt === moved && !readFailed);
  // Announced once each time it stalls, as a warning; the polls that follow announce nothing, and the
  // sentence leaves the header once the run moves again.
  const { clear } = status;
  const stallSentence = t('stockSettlement.announce.stalled');
  const stallShown = status.props.children === stallSentence;
  useEffect(() => {
    if (stalled) show(stallSentence, 'warning');
  }, [stalled, show, stallSentence]);
  useEffect(() => {
    if (!stalled && stallShown) clear();
  }, [stalled, stallShown, clear]);

  if (resource.initialLoading) return <DetailSkeleton label={t('stockSettlement.loading')} tabs={false} />;
  if (resource.data === null && resource.error !== null) {
    const code = codeOf(resource.error);
    const final = code !== null && FINAL_REFUSALS.has(code);
    return (
      <>
        <Header />
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            {code === 'STOCK_SETTLEMENT_SCOPE_REFUSED'
              ? t('errors.STOCK_SETTLEMENT_SCOPE_REFUSED')
              : code === 'MODULE_DISABLED'
                ? t('stockSettlement.inventoryOff')
                : messageOf(resource.error, t('stockSettlement.loadError'))}
            {final ? null : (
              <Button variant="outline" size="sm" onClick={(): void => void refresh()}>
                {core('common.action.retry')}
              </Button>
            )}
          </AlertDescription>
        </Alert>
      </>
    );
  }

  const act = async (run: () => Promise<unknown>, done?: string, overtaken?: ReadonlySet<string>): Promise<boolean> => {
    setBusy(true);
    setActionError(null);
    setActed((n) => n + 1);
    try {
      await run();
      if (done) status.show(done);
      await refresh();
      return true;
    } catch (err) {
      const code = codeOf(err);
      if (code !== null && overtaken?.has(code)) {
        // The run finished meanwhile: what the screen needs is the settlement as it now is.
        await refresh();
        return true;
      }
      setActionError(codeOf(err) === 'MODULE_DISABLED' ? t('stockSettlement.inventoryOff') : messageOf(err, t('stockSettlement.actionFailed')));
      await refresh();
      return false;
    } finally {
      setBusy(false);
    }
  };

  const prepare = (): void => void act(() => stockSettlementApi.prepareSettlement(), t('stockSettlement.announce.preparing'));
  // Issue #3997 — names the preview on screen: one abandoned or finished meanwhile is read again, not
  // replaced by a new settlement.
  const continuePreparing = (): void => {
    const onScreen = settlement?.id;
    void act(() => stockSettlementApi.prepareSettlement(onScreen), t('stockSettlement.announce.preparing'), CONTINUE_OVERTAKEN);
  };
  const fresh = settlement === null || settlement.status === 'abandoned';
  const nothing = settlement ? nothingToWrite(settlement) : null;

  const primary =
    settlement?.status === 'previewed' && nothing === null ? (
      <Button type="button" disabled={busy} onClick={(): void => setApplying(true)}>
        {t('stockSettlement.action.apply')}
      </Button>
    ) : settlement?.status === 'applying' && !switchedOff && (settlement.lastError !== null || offerContinue) ? (
      <Button
        type="button"
        disabled={busy}
        aria-busy={busy || undefined}
        onClick={(): void =>
          void act(() => stockSettlementApi.applySettlement(settlement.id), t('stockSettlement.announce.applying'), CONTINUE_OVERTAKEN)
        }
      >
        {t('stockSettlement.action.continue')}
      </Button>
    ) : settlement?.status === 'previewing' && !switchedOff && offerContinue ? (
      <Button type="button" disabled={busy} aria-busy={busy || undefined} onClick={continuePreparing}>
        {t('stockSettlement.action.continuePreparing')}
      </Button>
    ) : settlement?.status === 'finished' ? (
      <Button type="button" variant="outline" disabled={busy} aria-busy={busy || undefined} onClick={prepare}>
        {t('stockSettlement.action.prepareAgain')}
      </Button>
    ) : undefined;

  return (
    <>
      <Header
        finished={settlement?.status === 'finished'}
        actions={
          <DetailHeaderActions status={status.props} moreBusy={busy} primary={primary}>
            {settlement?.status === 'previewed' ? (
              <RowActionMenuItem onSelect={(): void => setPreparingAgain(true)}>{t('stockSettlement.action.prepareAgain')}</RowActionMenuItem>
            ) : null}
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

      {readFailed ? (
        <Alert variant="warning" className="mb-4">
          <AlertDescription>
            {codeOf(resource.error) === 'MODULE_DISABLED' ? t('stockSettlement.inventoryOff') : t('stockSettlement.readFailed')}
          </AlertDescription>
        </Alert>
      ) : null}

      {switchedOff ? (
        <Alert variant="warning" className="mb-4">
          <AlertTitle>{t('stockSettlement.switchedOff.title')}</AlertTitle>
          <AlertDescription>{t('stockSettlement.switchedOff.body')}</AlertDescription>
        </Alert>
      ) : stalled ? (
        <Alert variant="warning" className="mb-4">
          <AlertTitle>{t('stockSettlement.stalled.title')}</AlertTitle>
          <AlertDescription>{t('stockSettlement.stalled.body')}</AlertDescription>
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
            <p className="text-sm text-muted-foreground">{t('stockSettlement.preparing.count', { count: formatNumber(settlement.progress.items, language) })}</p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-(--section-gap)" {...resource.busyProps}>
          {settlement.status === 'applying' ? <Applying settlement={settlement} /> : null}
          {settlement.status === 'finished' ? <Result settlement={settlement} language={language} /> : null}

          {nothing === 'none' ? (
            <Card>
              <CardContent className="py-8">
                <EmptyState icon={<PackageCheck aria-hidden="true" />} title={t('stockSettlement.nothing.none')} />
              </CardContent>
            </Card>
          ) : null}

          {settlement.status === 'previewed' && nothing !== 'none' ? (
            <>
              {nothing !== null ? (
                <Alert>
                  <AlertDescription>{t(`stockSettlement.nothing.${nothing}`)}</AlertDescription>
                </Alert>
              ) : null}
              <Alert variant="warning">
                <AlertDescription>{t('stockSettlement.returns')}</AlertDescription>
              </Alert>
              <p className="text-sm text-muted-foreground">{t('stockSettlement.asOf', { date: formatDateTime(settlement.asOf, language, settlement.timeZone) })}</p>
              <OutcomeCards settlement={settlement} />
              <Orderable settlement={settlement} />
            </>
          ) : null}

          {nothing === 'none' ? null : (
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
                    status.show(t('stockSettlement.listed.confirmed', { count: formatNumber(confirmed, language) }));
                  }}
                />
              </TabPanel>
            </CardContent>
          </Card>
          )}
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
                status.show(t('stockSettlement.announce.applying'));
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

      {preparingAgain && settlement !== null ? (
        <ConfirmDialog
          title={t('stockSettlement.action.prepareAgain')}
          message={t('stockSettlement.prepareAgain.message')}
          confirmLabel={t('stockSettlement.action.prepareAgain')}
          cancelLabel={t('stockSettlement.apply.keep')}
          busy={busy}
          onConfirm={(): void => {
            void act(async () => {
              await stockSettlementApi.abandonSettlement(settlement.id);
              await stockSettlementApi.prepareSettlement();
            }, t('stockSettlement.announce.preparing')).then(() => setPreparingAgain(false));
          }}
          onCancel={(): void => setPreparingAgain(false)}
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

function Header({ actions, finished = false }: { actions?: ReactNode; finished?: boolean }): ReactNode {
  const t = useTranslation('orders');
  return (
    <PageHeader
      title={t('stockSettlement.title')}
      description={t(finished ? 'stockSettlement.descriptionFinished' : 'stockSettlement.description')}
      help={t('stockSettlement.help')}
      {...(actions ? { actions } : {})}
    />
  );
}

/** The figures of `stockSettlement.card.count`, in the panel's language. */
function lineFigures(of: { allocations: number; units: number }, language: string): { allocations: string; units: string } {
  return { allocations: formatNumber(of.allocations, language), units: formatNumber(of.units, language) };
}

/** The totals per outcome, one card each, its meaning behind a tip. */
function OutcomeCards({ settlement }: { settlement: StockSettlement }): ReactNode {
  const t = useTranslation('orders');
  const { language } = useTranslationContext();
  const idBase = useId();
  const totals = settlement.totals;
  if (!totals) return null;
  const orderFigures = { orders: formatNumber(totals.orders, language), allocations: formatNumber(totals.allocations, language) };
  return (
    <section aria-label={t('stockSettlement.card.orders', orderFigures)} className="space-y-2">
      <p className="text-sm text-muted-foreground">{t('stockSettlement.card.orders', orderFigures)}</p>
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
                <p className="text-2xl font-semibold tabular-nums">{formatNumber(totals.byOutcome[outcome].units, language)}</p>
                <p className="text-xs text-muted-foreground">
                  {t('stockSettlement.card.count', lineFigures(totals.byOutcome[outcome], language))}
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
  const { language } = useTranslationContext();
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
                      {t('stockSettlement.change', { before: formatNumber(product.orderableBefore, language), after: formatNumber(product.orderableAfter, language) })}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {t('stockSettlement.change', { before: formatNumber(product.onHandBefore, language), after: formatNumber(product.onHandAfter, language) })}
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
  const { language } = useTranslationContext();
  const progress = applyProgress(settlement);
  return (
    <Card>
      <CardContent className="space-y-3 py-6">
        <h2 className="text-sm font-medium">{t('stockSettlement.applying.title')}</h2>
        <progress className="h-2 w-full" max={Math.max(progress.total, 1)} value={progress.done} aria-label={t('stockSettlement.applying.title')} />
        <p className="text-sm text-muted-foreground">{t('stockSettlement.applying.count', { done: formatNumber(progress.done, language), total: formatNumber(progress.total, language) })}</p>
        {settlement.lastError !== null ? (
          <Alert variant="warning">
            <AlertTitle>{t('stockSettlement.lastError.title')}</AlertTitle>
            <AlertDescription>
              <details>
                <summary className="cursor-pointer pointer-coarse:min-h-11">{t('stockSettlement.lastError.details')}</summary>
                <p className="mt-2 break-words">{t('stockSettlement.lastError.body', { error: settlement.lastError })}</p>
              </details>
            </AlertDescription>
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
  const { consume, free } = applied.done;
  const done = { allocations: consume.allocations + free.allocations, units: consume.units + free.units };
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('stockSettlement.result.title')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {settlement.finishedAt ? (
          <p className="text-sm text-muted-foreground">{t('stockSettlement.result.finishedAt', { date: formatDateTime(settlement.finishedAt, language, settlement.timeZone) })}</p>
        ) : null}
        <Alert variant={applied.differsFromPreview ? 'warning' : 'default'}>
          <AlertDescription>{t(applied.differsFromPreview ? 'stockSettlement.result.differs' : 'stockSettlement.result.same')}</AlertDescription>
        </Alert>
        <dl className="grid gap-3 text-sm sm:grid-cols-3">
          <div className="space-y-1">
            <dt className="text-xs text-muted-foreground">{t('stockSettlement.result.done')}</dt>
            <dd className="tabular-nums">
              {t('stockSettlement.card.count', lineFigures(done, language))}
            </dd>
          </div>
          <div className="space-y-1">
            <dt className="text-xs text-muted-foreground">{t('stockSettlement.result.changed')}</dt>
            <dd className="tabular-nums">
              {t('stockSettlement.card.count', lineFigures(applied.changedSincePreview, language))}
            </dd>
          </div>
          <div className="space-y-1">
            <dt className="text-xs text-muted-foreground">{t('stockSettlement.result.skipped')}</dt>
            <dd className="tabular-nums">
              {t('stockSettlement.card.count', lineFigures(applied.skipped, language))}
            </dd>
          </div>
        </dl>
        <p className="text-sm">
          {settlement.digestSentAt
            ? t('stockSettlement.result.digestSent', { date: formatDateTime(settlement.digestSentAt, language, settlement.timeZone) })
            : t('stockSettlement.result.digestPending')}
        </p>
        {applied.products.length > 0 ? (
          <EditorSection title={t('stockSettlement.result.productsTitle')}>
            <ul className="divide-y text-sm">
              {applied.products.map((product) => (
                <li key={product.productId} className="flex flex-wrap items-center justify-between gap-3 py-2">
                  <span>{product.name ?? t('stockSettlement.unknownProduct')}</span>
                  <span className="flex flex-wrap gap-3 tabular-nums text-muted-foreground">
                    {product.onHandTaken > 0 ? <span>{t('stockSettlement.result.onHandTaken', { count: formatNumber(product.onHandTaken, language) })}</span> : null}
                    {product.reservedFreed > 0 ? <span>{t('stockSettlement.result.reservedFreed', { count: formatNumber(product.reservedFreed, language) })}</span> : null}
                    {product.orderableAdded > 0 ? <span>{t('stockSettlement.result.orderableAdded', { count: formatNumber(product.orderableAdded, language) })}</span> : null}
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
