import { useCallback, useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, RotateCcw } from 'lucide-react';
import type {
  PriceBook,
  PriceBookHistoryAudience,
  PriceBookHistoryChange,
  PriceBookHistoryLine,
  PriceBookHistoryProductLine,
} from '@endora-commerce/contracts';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { useAuth, useModulePresence } from '@endora-commerce/admin-kit/lib';
import {
  RecordHistory,
  recordHistoryChanges,
  useRecordHistory,
  type RecordHistoryChange,
  type RecordHistoryEntryShape,
  type RecordHistoryPageShape,
} from '@endora-commerce/admin-kit/components';
import {
  Alert,
  AlertDescription,
  Button,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@endora-commerce/admin-kit/ui';
import {
  HISTORY_RELEASES,
  historyActionLabel,
  historyAudienceText,
  historyLineLabel,
  historyPriceText,
  historyQuantityText,
} from '../lib/history-labels.js';
import type { PriceBooksApi } from '../lib/price-books-api.js';
import type { PriceCellLanguage } from '../lib/price-cell.js';
import { usePriceBooksApi } from '../lib/use-price-books-api.js';

/**
 * A price book's price history (issue #470 stage 4), the book page's third tab
 * (`?tab=history`; one product's view at `&product=<id>`).
 *
 * It reads the book's own value-change store through the three
 * `price-history` routes, keyset-paged, and draws it with the kit's
 * `RecordHistory` (Constitution IX): one entry per change with its actor and
 * time, the settings it changed as before → after, and — only when asked —
 * its price lines (progressive disclosure: a change can hold 5 000 lines).
 * Lines are named as the grid names them, from the labels the API serves; a
 * product, variant or category gone from the catalogue keeps its line under a
 * fallback name. Organization members are named where the reader may see them
 * (the `targets` reads are scoped like the book) and the others counted.
 *
 * The store starts with the release that first wrote it, which the empty
 * state and the end of the list say. Status, channels and activation are not
 * price values and stay in the audit log, which the hint links to (filtered
 * to the book) for a reader of it.
 */

type Translate = ReturnType<typeof useTranslation>;

interface ChangeEntry extends RecordHistoryEntryShape {
  readonly lineCount: number;
}

interface ProductEntry extends RecordHistoryEntryShape {
  readonly line: PriceBookHistoryProductLine;
}

/** The fields a header side records, in the order a reader expects them. */
const HEADER_FIELDS: Record<string, string> = {
  name: 'priceBooks.field.name',
  priority: 'priceBooks.field.priority',
  audience: 'priceBooks.field.audience',
  amountMultiplier: 'history.field.amountMultiplier',
};

const historyHref = (bookId: string, productId?: string): string =>
  `/price-lists/${encodeURIComponent(bookId)}?${new URLSearchParams(productId ? { tab: 'history', product: productId } : { tab: 'history' }).toString()}`;

function useLanguage(): PriceCellLanguage {
  const { language } = useTranslationContext();
  return language === 'pl' ? 'pl' : 'en';
}

export function PriceHistory({ book, productId }: { readonly book: PriceBook; readonly productId: string | null }): ReactNode {
  return productId ? <ProductHistory key={productId} book={book} productId={productId} /> : <BookChanges book={book} />;
}

/**
 * Organization and customer-group names for the members a page of changes
 * names, read once per new id through the price-book `targets` reads.
 */
function useMemberNames(api: PriceBooksApi, entries: readonly ChangeEntry[] | null): (kind: PriceBookHistoryAudience['kind'], id: string) => string {
  const t = useTranslation('price_lists');
  const [organizations, setOrganizations] = useState<ReadonlyMap<string, string>>(new Map());
  const [asked, setAsked] = useState<ReadonlySet<string>>(new Set());
  const [groups, setGroups] = useState<ReadonlyMap<string, string> | null>(null);

  const audiences = useMemo(() => {
    const out: PriceBookHistoryAudience[] = [];
    for (const entry of entries ?? []) {
      for (const side of [entry.before, entry.after] as Array<{ audience?: PriceBookHistoryAudience } | null>) {
        if (side?.audience) out.push(side.audience);
      }
    }
    return out;
  }, [entries]);

  useEffect(() => {
    const ids = [...new Set(audiences.filter((a) => a.kind === 'organizations').flatMap((a) => a.memberIds))].filter((id) => !asked.has(id));
    if (ids.length === 0) return;
    setAsked((previous) => new Set([...previous, ...ids]));
    void api.targets
      .organizations({ ids })
      .then((found) => setOrganizations((previous) => new Map([...previous, ...found.map((o) => [o.id, o.name] as const)])))
      .catch(() => undefined);
  }, [api, audiences, asked]);

  const needsGroups = groups === null && audiences.some((a) => a.kind === 'customer_groups' && a.memberIds.length > 0);
  useEffect(() => {
    if (!needsGroups) return;
    void api.targets
      .customerGroups()
      .then((found) => setGroups(new Map(found.map((g) => [g.id, g.name]))))
      .catch(() => setGroups(new Map()));
  }, [api, needsGroups]);

  return useCallback(
    (kind, id) => {
      if (kind === 'customer_groups') return groups?.get(id) ?? (groups ? t('history.deleted.customerGroup') : '…');
      return organizations.get(id) ?? (asked.has(id) ? t('history.deleted.organization') : '…');
    },
    [asked, groups, organizations, t],
  );
}

function BookChanges({ book }: { readonly book: PriceBook }): ReactNode {
  const t = useTranslation('price_lists');
  const api = usePriceBooksApi();
  const language = useLanguage();
  const loadPage = useCallback(
    async (cursor: string | null): Promise<RecordHistoryPageShape<ChangeEntry>> => {
      const page = await api.history.changes(book.id, cursor);
      return {
        data: page.data.map((change: PriceBookHistoryChange) => ({
          id: change.id,
          actedAt: change.at,
          action: change.action,
          actor: change.actor,
          before: change.headerBefore,
          after: change.headerAfter,
          lineCount: change.lineCount,
        })),
        pagination: page.pagination,
        truncated: false,
      };
    },
    [api, book.id],
  );
  // A saved edit elsewhere on the page is the newest change here.
  const history = useRecordHistory(loadPage, book.version);
  const memberName = useMemberNames(api, history.entries);

  const renderValue = (field: string, raw: unknown): ReactNode => {
    if (raw === null || raw === undefined) return <span className="text-muted-foreground">{t('history.none')}</span>;
    if (field === 'audience') return historyAudienceText(t, raw as PriceBookHistoryAudience, memberName);
    if (field === 'amountMultiplier') return `× ${String(raw).replace('.', language === 'pl' ? ',' : '.')}`;
    return String(raw);
  };

  return (
    <RecordHistory
      chrome="card"
      title={t('history.title')}
      history={history}
      copy={{
        hint: <AuditLogHint bookId={book.id} />,
        empty: t('history.empty', HISTORY_RELEASES),
        end: t('history.end', HISTORY_RELEASES),
        truncated: t('history.end', HISTORY_RELEASES),
      }}
      heading={(entry): string => historyActionLabel(t, entry.action)}
      changes={(entry): RecordHistoryChange[] => recordHistoryChanges(entry).filter((change) => change.field in HEADER_FIELDS)}
      fieldLabel={(field): string => t(HEADER_FIELDS[field] ?? field)}
      renderValue={renderValue}
      renderLead={(entry): ReactNode =>
        entry.lineCount > 0 ? <ChangeLines api={api} book={book} changeId={entry.id} count={entry.lineCount} /> : null
      }
    />
  );
}

/** Stands in for the link inside the translated hint; never shown. */
const AUDIT_LOG_MARK = '\u{E000}';

/**
 * The hint's "audit log": a plain text link to the audit log filtered to this
 * book, for a reader of it while the audit log module is present — secondary,
 * not a way into the history — else the same words as text.
 */
function AuditLogHint({ bookId }: { readonly bookId: string }): ReactNode {
  const t = useTranslation('price_lists');
  const { hasPermission } = useAuth();
  const { isPresent } = useModulePresence();
  const words = t('history.hint.auditLog');
  if (!hasPermission('audit_log:read') || !isPresent('audit_logs')) return t('history.hint', { auditLog: words });
  const [before = '', after = ''] = t('history.hint', { auditLog: AUDIT_LOG_MARK }).split(AUDIT_LOG_MARK);
  return (
    <>
      {before}
      <Link
        to={`/audit-log?${new URLSearchParams({ objectType: 'price_list', objectId: bookId }).toString()}`}
        className="underline underline-offset-2 hover:text-foreground focus-visible:text-foreground"
      >
        {words}
      </Link>
      {after}
    </>
  );
}

/** A change's price lines, read when asked, a page at a time. */
function ChangeLines(props: { readonly api: PriceBooksApi; readonly book: PriceBook; readonly changeId: string; readonly count: number }): ReactNode {
  const t = useTranslation('price_lists');
  const language = useLanguage();
  const regionId = useId();
  const [open, setOpen] = useState(false);
  const [lines, setLines] = useState<PriceBookHistoryLine[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const { api, book, changeId } = props;

  const load = useCallback(
    async (after: string | null): Promise<void> => {
      setLoading(true);
      setError(null);
      try {
        const page = await api.history.lines(book.id, changeId, after);
        setLines((previous) => (after ? [...(previous ?? []), ...page.data] : page.data));
        setCursor(page.pagination.hasMore ? page.pagination.cursor : null);
        setNotice(t('history.lines.loaded', { count: page.data.length }));
      } catch {
        // The panel's own sentence: the list above stays, and this part is retried on its own.
        setError(t('history.lines.error'));
      } finally {
        setLoading(false);
      }
    },
    [api, book.id, changeId, t],
  );

  const toggle = (): void => {
    const next = !open;
    setOpen(next);
    if (next && lines === null && !loading) void load(null);
  };

  return (
    <div className="space-y-2">
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="min-h-11 sm:min-h-8"
        aria-expanded={open}
        aria-controls={regionId}
        onClick={toggle}
      >
        {t(open ? 'history.lines.hide' : 'history.lines.show', { count: props.count })}
      </Button>
      <div id={regionId} hidden={!open} aria-busy={loading} className="space-y-2">
        {error ? (
          <Alert variant="destructive">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
              <span>{error}</span>
              <Button type="button" variant="outline" size="sm" className="min-h-11 sm:min-h-8" onClick={(): void => void load(lines === null ? null : cursor)}>
                <RotateCcw aria-hidden="true" />
                {t('priceBooks.common.retry')}
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}
        {lines === null && loading ? <p className="text-sm text-muted-foreground">{t('history.lines.loading')}</p> : null}
        {lines !== null ? (
          <Table>
            <TableCaption className="sr-only">{t('history.lines.caption')}</TableCaption>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">{t('history.lines.what')}</TableHead>
                <TableHead scope="col">{t('history.lines.change')}</TableHead>
                <TableHead scope="col">{t('history.lines.quantity')}</TableHead>
                <TableHead scope="col">{t('history.lines.before')}</TableHead>
                <TableHead scope="col">{t('history.lines.after')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {lines.map((line) => (
                <HistoryLineRow key={line.seq} t={t} book={book} line={line} language={language} />
              ))}
            </TableBody>
          </Table>
        ) : null}
        {cursor && lines !== null ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-h-11 sm:min-h-8"
            disabled={loading}
            aria-busy={loading}
            onClick={(): void => void load(cursor)}
          >
            {t('history.lines.more')}
          </Button>
        ) : null}
      </div>
      {/* Mounted before it has text, so the announcement is reliable. */}
      <p role="status" className="sr-only">
        {notice}
      </p>
    </div>
  );
}

function HistoryLineRow(props: { readonly t: Translate; readonly book: PriceBook; readonly line: PriceBookHistoryLine; readonly language: PriceCellLanguage }): ReactNode {
  const { t, book, line, language } = props;
  const { label, detail } = historyLineLabel(t, line);
  const price = (side: PriceBookHistoryLine['before']): ReactNode =>
    side ? historyPriceText(side, book.currencyCode, language) : <span className="text-muted-foreground">{t('history.none')}</span>;
  const productId = line.selection.productId;
  return (
    <TableRow>
      <TableCell>
        {productId ? (
          <Link to={historyHref(book.id, productId)} className="font-medium underline-offset-2 hover:underline focus-visible:underline">
            {label}
          </Link>
        ) : (
          <span className="font-medium">{label}</span>
        )}
        <span className="block text-xs text-muted-foreground">{detail}</span>
      </TableCell>
      <TableCell>{t(`history.kind.${line.kind}`)}</TableCell>
      <TableCell className="whitespace-nowrap">{historyQuantityText(t, line.minQuantity, line.maxQuantity)}</TableCell>
      <TableCell className="whitespace-nowrap tabular-nums">{price(line.before)}</TableCell>
      <TableCell className="whitespace-nowrap tabular-nums">{price(line.after)}</TableCell>
    </TableRow>
  );
}

/** One product's own lines and its variants', each with its change's action, actor and time. */
function ProductHistory({ book, productId }: { readonly book: PriceBook; readonly productId: string }): ReactNode {
  const t = useTranslation('price_lists');
  const api = usePriceBooksApi();
  const language = useLanguage();
  const loadPage = useCallback(
    async (cursor: string | null): Promise<RecordHistoryPageShape<ProductEntry>> => {
      const page = await api.history.product(book.id, productId, cursor);
      return {
        data: page.data.map((line) => ({
          id: `${line.changeId}:${line.seq}`,
          actedAt: line.at,
          action: line.action,
          actor: line.actor,
          before: line.before,
          after: line.after,
          line,
        })),
        pagination: page.pagination,
        truncated: false,
      };
    },
    [api, book.id, productId],
  );
  const history = useRecordHistory(loadPage, book.version);
  const first = history.entries?.[0]?.line;
  // The product's own name: a variant line carries its parent's labels too.
  const productName = first ? (first.labels.productName ?? first.labels.productSku ?? t('history.deleted.product')) : t('history.product.unnamed');

  return (
    <div className="space-y-3">
      <Link to={historyHref(book.id)} className="inline-flex min-h-11 items-center gap-1 text-sm underline-offset-2 hover:underline focus-visible:underline sm:min-h-0">
        <ArrowLeft aria-hidden="true" className="size-4" />
        {t('history.product.back')}
      </Link>
      <RecordHistory
        chrome="card"
        title={t('history.product.title', { product: productName })}
        history={history}
        copy={{
          hint: t('history.product.hint'),
          empty: t('history.product.empty', HISTORY_RELEASES),
          end: t('history.end', HISTORY_RELEASES),
          truncated: t('history.end', HISTORY_RELEASES),
        }}
        heading={(entry): string => historyLineLabel(t, entry.line).label}
        renderLead={(entry): ReactNode => <p className="text-xs text-muted-foreground">{historyActionLabel(t, entry.action)}</p>}
        changes={(entry): RecordHistoryChange[] => {
          const field = `${entry.line.minQuantity}:${entry.line.maxQuantity ?? ''}`;
          return entry.line.kind === 'added' ? [{ field, after: entry.line.after }] : [{ field, before: entry.line.before, after: entry.line.after }];
        }}
        fieldLabel={(field): string => {
          const [min = '1', max = ''] = field.split(':');
          return historyQuantityText(t, Number(min), max === '' ? null : Number(max));
        }}
        renderValue={(_field, raw): ReactNode =>
          raw ? historyPriceText(raw as PriceBookHistoryLine['after'] & object, book.currencyCode, language) : t('history.kind.removed')
        }
      />
    </div>
  );
}
