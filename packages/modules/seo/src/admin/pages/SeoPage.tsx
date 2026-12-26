import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, CircleDashed, Clock, EyeOff, Hammer, Info, Map as MapIcon, XCircle } from 'lucide-react';
import type { SeoEntityType, SitemapChannelFile, SitemapChannelStatus } from '@endora-commerce/contracts';
import { ApiError, apiBaseUrl, apiClient, formatDateTime, useAuth, useModulePresence } from '@endora-commerce/admin-kit/lib';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  HelpTip,
  InlineStatus,
  PageHeader,
  Select,
  Skeleton,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  useInlineStatus,
} from '@endora-commerce/admin-kit/ui';
import { CategorySelect, CmsPagePicker, ProductPicker, RowActionMenu, RowActionMenuItem } from '@endora-commerce/admin-kit/components';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { SeoMetaScopeEditor } from './SeoMetaScopeEditor.js';
import { usePageName } from '../lib/use-page-name.js';
import { RecentImports } from '../components/RecentImports.js';
import {
  seoEntityTypeLabels,
  sitemapAdvertisedLabels,
  sitemapStateLabels,
  sitemapTypeLabels,
  storefrontAddressSourceLabels,
} from '../lib/labels.js';
import { isUuidShape } from '@endora-commerce/contracts';

interface SitemapListEnvelope {
  data: SitemapChannelStatus[];
}
interface SitemapStatusEnvelope {
  data: SitemapChannelStatus;
}
interface SitemapFilesEnvelope {
  data: SitemapChannelFile[];
}
/** `202` with `queued` / `building`; `200` with `built` and the figures where there is no queue. */
interface RegenerateEnvelope {
  data: {
    salesChannelCode: string;
    state?: string;
    urlCount?: number;
    byteSize?: number;
  };
}

/** How often a row that is queued or building asks for its state (`contracts/admin-api.md` §6). */
const SITEMAP_POLL_MS = 5_000;
/** Failed reads of a row's state in a row before the card stops asking and says so. */
const SITEMAP_POLL_TRIES = 3;
/**
 * Every entity type the meta card can address, each picked by its own picker
 * (issue #2703): a product from the product picker, a category from the
 * category select, a CMS page from the CMS page picker. The list is the
 * label map's, which is typed over the published union, and `EntityPicker`
 * switches over the same union: a new type is a type error until it has both.
 *
 * `cms_page` is offered only while `cms` is present and the administrator can
 * list its pages (`cms.read`, the gate of the picker's list endpoint): without
 * `cms` the screen does not offer CMS pages (`specs/217-sitemap-index/`
 * FR-075, NF-3), and without `cms.read` the picker would answer 403 over an
 * empty list.
 */
const ENTITY_TYPES: readonly SeoEntityType[] = seoEntityTypeLabels.values;

function useOfferedEntityTypes(): readonly SeoEntityType[] {
  const { isPresent } = useModulePresence();
  const { hasPermission } = useAuth();
  const cmsPages = isPresent('cms') && hasPermission('cms.read');
  return useMemo(() => ENTITY_TYPES.filter((type) => type !== 'cms_page' || cmsPages), [cmsPages]);
}

export function SeoPage(): ReactNode {
  const t = useTranslation('core');
  const { hasPermission } = useAuth();
  return (
    <>
      <PageHeader title={t('seo.page.title')} />
      <div className="space-y-4">
        {/* Issue #2926 — the card's reads take `catalog:write`; a reader gets the meta card alone. */}
        {hasPermission('catalog:write') ? <SitemapCard /> : null}
        <MetaEditorCard />
        {/* Spec 216 (US5): the SEO metadata sheet's imports and their undo, at `#recent-imports`. */}
        <RecentImports />
      </div>
    </>
  );
}

type SeoT = ReturnType<typeof useTranslation>;

/** The sitemap's own admin address: the index, or one stored file. */
function sitemapXmlUrl(code: string, file?: string): string {
  // The kit's published origin (`admin-kit-publishes-api-base-url`), not a second
  // read of `import.meta.env`: the XML is opened or saved rather than fetched
  // through `apiClient`, so this screen needs the origin the client was built from.
  const base = `${apiBaseUrl.replace(/\/+$/, '')}/api/v1/admin/seo/sitemap/${encodeURIComponent(code)}/xml`;
  return file === undefined ? base : `${base}?file=${encodeURIComponent(file)}`;
}

/** A refused XML read, carrying the error envelope's code when the answer had one. */
class SitemapXmlError extends Error {
  constructor(readonly code: string | null) {
    super(`sitemap xml refused${code === null ? '' : `: ${code}`}`);
  }
}

async function fetchXml(code: string, file?: string): Promise<Blob> {
  const response = await fetch(sitemapXmlUrl(code, file), { credentials: 'include' });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: { code?: unknown } } | null;
    const errorCode = body?.error?.code;
    throw new SitemapXmlError(typeof errorCode === 'string' ? errorCode : null);
  }
  return response.blob();
}

const isPolled = (row: SitemapChannelStatus): boolean => row.state === 'queued' || row.state === 'building';

type OutcomeTone = 'success' | 'warning' | 'error';

/**
 * How a rebuild ended: rebuilt only when built and listed; failed; or ended without a new sitemap —
 * a channel that stopped listing one keeps its old files, so `built` alone would report them as new.
 */
function rebuildOutcome(
  t: SeoT,
  language: string,
  after: { readonly name: string; readonly state?: string | undefined; readonly advertised: string; readonly urlCount?: number | null | undefined; readonly byteSize?: number | null | undefined },
): { text: string; tone: OutcomeTone } {
  if (after.state === 'failed') return { text: t('sitemap.rebuildFailed', { channel: after.name }), tone: 'error' };
  if (after.state === 'built' && after.advertised === 'yes') {
    return {
      text: t('sitemap.rebuilt', { channel: after.name, count: formatNumber(after.urlCount ?? 0, language), size: formatBytes(after.byteSize ?? 0, language) }),
      tone: 'success',
    };
  }
  return { text: t('sitemap.rebuildEnded', { channel: after.name }), tone: 'warning' };
}

/** The tone of several outcomes said at once: the worst of them. */
function worstTone(tones: readonly OutcomeTone[]): OutcomeTone {
  return tones.includes('error') ? 'error' : tones.includes('warning') ? 'warning' : 'success';
}

/**
 * The action a row is busy with: `rebuild`, or `preview` / `download` of the index (`''`) or of one
 * file — so the pressed button, and only it, says it is working.
 */
type BusyAction = 'rebuild' | `preview:${string}` | `download:${string}`;

/** A failure's sentence: the module's translation of the server's code when there is one, else `fallback`. */
function errorSentence(t: SeoT, code: string | null | undefined, fallback: string): string {
  if (!code) return fallback;
  const translated = t(`errors.${code}`);
  return translated === `seo.errors.${code}` ? fallback : translated;
}

/**
 * Each active channel's sitemap (`specs/217-sitemap-index/contracts/admin-api.md` §6): its state,
 * whether it is advertised and why not, its files on demand, and every problem with its fix — on
 * the row, never only on hover. A row that is queued or building asks for its state every
 * `pollMs` until it is not, says how the build ended, and stops when the card unmounts.
 */
export function SitemapCard(props: { readonly pollMs?: number } = {}): ReactNode {
  const pollMs = props.pollMs ?? SITEMAP_POLL_MS;
  const t = useTranslation('seo');
  const { language } = useTranslationContext();
  const [rows, setRows] = useState<SitemapChannelStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState<ReadonlyMap<string, BusyAction>>(new Map());
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  // An action's result is said in the card header, in a region mounted before it
  // has text — not a success banner (issue #1499, DEC-12 a).
  const { props: statusProps, show: showStatus, clear: clearStatus } = useInlineStatus();
  // A row's own failure is said on that row, in its region mounted before it has text.
  const [rowErrors, setRowErrors] = useState<ReadonlyMap<string, string>>(new Map());
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  // Failed state reads in a row per channel, and the channels no longer asked after.
  const pollFailures = useRef(new Map<string, number>());
  const [stalled, setStalled] = useState<ReadonlySet<string>>(new Set());

  const load = useCallback(async (): Promise<void> => {
    try {
      const res = await apiClient.get<SitemapListEnvelope>('/api/v1/admin/seo/sitemap');
      setRows(res.data);
      setLoadFailed(false);
      pollFailures.current.clear();
      setStalled(new Set());
    } catch {
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const setRowError = useCallback((code: string, message: string | null): void => {
    setRowErrors((current) => {
      if (message === null && !current.has(code)) return current;
      const next = new Map(current);
      if (message === null) next.delete(code);
      else next.set(code, message);
      return next;
    });
  }, []);

  // The codes of the rows waiting for a build, as one value, so the timer restarts only when they change.
  const polled = rows
    .filter((row) => isPolled(row) && !stalled.has(row.salesChannelCode))
    .map((row) => row.salesChannelCode)
    .join(',');
  useEffect(() => {
    if (polled === '') return undefined;
    let stopped = false;
    const timer = setTimeout(() => {
      const codes = polled.split(',');
      void Promise.all(
        codes.map((code) =>
          apiClient
            .get<SitemapStatusEnvelope>(`/api/v1/admin/seo/sitemap/${encodeURIComponent(code)}/status`)
            .then((res) => res.data)
            .catch(() => null),
        ),
      ).then((answers) => {
        if (stopped) return;
        const fresh = new Map(answers.flatMap((answer) => (answer ? [[answer.salesChannelCode, answer] as const] : [])));
        // A row whose state cannot be read — a channel deleted meanwhile — is not asked for ever.
        const given: string[] = [];
        codes.forEach((code, index) => {
          if (answers[index]) {
            pollFailures.current.delete(code);
            return;
          }
          const tries = (pollFailures.current.get(code) ?? 0) + 1;
          pollFailures.current.set(code, tries);
          if (tries >= SITEMAP_POLL_TRIES) given.push(code);
        });
        if (given.length > 0) {
          setStalled((current) => new Set([...current, ...given]));
          for (const code of given) setRowError(code, t('sitemap.error.poll'));
        }
        // How each finished build ended is said, replacing "requested" (WCAG 4.1.3): the row's
        // badge changes in place, and a new failure alert is a static banner.
        const outcomes = rowsRef.current.flatMap((before) => {
          const after = fresh.get(before.salesChannelCode);
          if (!after || !isPolled(before) || isPolled(after)) return [];
          return [rebuildOutcome(t, language, { ...after, name: after.salesChannelName })];
        });
        if (outcomes.length > 0) showStatus(outcomes.map((outcome) => outcome.text).join(' '), worstTone(outcomes.map((outcome) => outcome.tone)));
        // A new array even when nothing changed, so the next tick is scheduled.
        setRows((current) => current.map((row) => fresh.get(row.salesChannelCode) ?? { ...row }));
      });
    }, pollMs);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [polled, pollMs, rows, showStatus, setRowError, t, language]);

  const withBusy = useCallback(
    async (code: string, action: BusyAction, work: () => Promise<void>): Promise<void> => {
      setBusy((current) => new Map(current).set(code, action));
      setRowError(code, null);
      clearStatus();
      try {
        await work();
      } finally {
        setBusy((current) => {
          const next = new Map(current);
          next.delete(code);
          return next;
        });
      }
    },
    [clearStatus, setRowError],
  );

  const rebuild = useCallback(
    (row: SitemapChannelStatus): Promise<void> =>
      withBusy(row.salesChannelCode, 'rebuild', async () => {
        const code = row.salesChannelCode;
        try {
          const res = await apiClient.post<RegenerateEnvelope>(`/api/v1/admin/seo/sitemap/${encodeURIComponent(code)}/regenerate`);
          const state = res.data.state;
          if (state === 'queued' || state === 'building') {
            pollFailures.current.delete(code);
            setStalled((current) => (current.has(code) ? new Set([...current].filter((other) => other !== code)) : current));
            setRows((current) => current.map((candidate) => (candidate.salesChannelCode === code ? { ...candidate, state } : candidate)));
            showStatus(t('sitemap.rebuildRequested', { channel: row.salesChannelName }), 'info');
            return;
          }
          // Built during the request, or failed there (no queue): said as the poll says it.
          const outcome = rebuildOutcome(t, language, { ...res.data, name: row.salesChannelName, advertised: row.advertised });
          showStatus(outcome.text, outcome.tone);
          await load();
        } catch (err) {
          const errorCode = err instanceof ApiError ? err.envelope.error.code : null;
          const fallback = err instanceof ApiError ? err.envelope.error.message : t('sitemap.error.rebuild');
          setRowError(code, errorSentence(t, errorCode, fallback));
          // The row was stale: the channel stopped listing a sitemap. Read again, so its notice shows.
          if (errorCode === 'SITEMAP_NOT_ADVERTISED') void load();
        }
      }),
    [withBusy, showStatus, setRowError, load, t, language],
  );

  const preview = useCallback(
    (code: string, file?: string): Promise<void> =>
      withBusy(code, `preview:${file ?? ''}`, async () => {
        // Opened now, in the press that allows it, and empty: `noopener` in `window.open`'s features
        // makes it answer `null` whether or not the browser blocked the window, so the opener is cut
        // here instead, and a `null` means a real block.
        const opened = window.open('', '_blank');
        if (!opened) {
          setRowError(code, t('sitemap.error.popupBlocked'));
          return;
        }
        opened.opener = null;
        try {
          const objectUrl = URL.createObjectURL(await fetchXml(code, file));
          opened.location.href = objectUrl;
          // Revoke after the new window has had a chance to load.
          setTimeout((): void => URL.revokeObjectURL(objectUrl), 60_000);
        } catch (err) {
          opened.close();
          setRowError(code, errorSentence(t, err instanceof SitemapXmlError ? err.code : null, t('sitemap.error.preview')));
        }
      }),
    [withBusy, setRowError, t],
  );

  const download = useCallback(
    (code: string, file?: string): Promise<void> =>
      withBusy(code, `download:${file ?? ''}`, async () => {
        try {
          const objectUrl = URL.createObjectURL(await fetchXml(code, file));
          const a = document.createElement('a');
          a.href = objectUrl;
          a.download = file === undefined ? `sitemap-${code}.xml` : `${code}-${file}`;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          URL.revokeObjectURL(objectUrl);
        } catch (err) {
          setRowError(code, errorSentence(t, err instanceof SitemapXmlError ? err.code : null, t('sitemap.error.download')));
        }
      }),
    [withBusy, setRowError, t],
  );

  const toggle = useCallback((code: string): void => {
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(code)) next.add(code);
      return next;
    });
  }, []);

  const names = useMemo(() => new Map(rows.map((row) => [row.salesChannelCode, row.salesChannelName])), [rows]);

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-3 space-y-0">
        <div className="flex items-center gap-1.5">
          <CardTitle id="sitemap-heading">{t('sitemap.title')}</CardTitle>
          {/* Beside the title: a tip in the table is cut off by its scroll container on a phone. */}
          <HelpTip subjectId="sitemap-heading">{t('sitemap.help')}</HelpTip>
        </div>
        <InlineStatus {...statusProps} />
      </CardHeader>
      {/* A container, so a notice under a row can be bounded by the visible width of the table. */}
      <CardContent className="@container space-y-3">
        {loading ? (
          <div data-testid="sitemap-loading" aria-busy="true" className="space-y-2">
            <span className="sr-only">{t('sitemap.loading')}</span>
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
          </div>
        ) : loadFailed ? (
          <Alert variant="destructive">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
              <span>{t('sitemap.error.load')}</span>
              <Button
                size="sm"
                variant="outline"
                onClick={(): void => {
                  setLoading(true);
                  void load();
                }}
              >
                {t('sitemap.retry')}
              </Button>
            </AlertDescription>
          </Alert>
        ) : rows.length === 0 ? (
          <EmptyState icon={<MapIcon />} title={t('sitemap.empty.title')} description={t('sitemap.empty.description')} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('sitemap.column.channel')}</TableHead>
                <TableHead className={`${ADDRESS_CELL} ${WIDE_ONLY}`}>{t('sitemap.column.address')}</TableHead>
                <TableHead className={WIDE_ONLY}>{t('sitemap.column.state')}</TableHead>
                <TableHead className={WIDE_ONLY}>{t('sitemap.column.lastBuilt')}</TableHead>
                <TableHead className={`text-right ${WIDE_ONLY}`}>{t('sitemap.column.files')}</TableHead>
                <TableHead className={`text-right ${WIDE_ONLY}`}>{t('sitemap.column.urls')}</TableHead>
                <TableHead className={`text-right ${WIDE_ONLY}`}>{t('sitemap.column.size')}</TableHead>
                <TableHead className={`text-right ${ACTIONS_CELL}`}>{t('sitemap.column.actions')}</TableHead>
              </TableRow>
            </TableHeader>
            {rows.map((row) => (
              <SitemapChannelRows
                key={row.salesChannelCode}
                row={row}
                names={names}
                busy={busy.get(row.salesChannelCode) ?? null}
                error={rowErrors.get(row.salesChannelCode) ?? null}
                expanded={expanded.has(row.salesChannelCode)}
                onToggle={toggle}
                onRebuild={rebuild}
                onPreview={preview}
                onDownload={download}
                t={t}
              />
            ))}
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

const COLUMNS = 8;
/**
 * While the card is narrower than `@3xl`, a row is the channel and its actions: the table then fits
 * without scrolling sideways, which nothing on a phone would show (issue #3214). The state and the
 * last build stand in a line under the channel, the address and the figures in the opened row.
 */
const WIDE_ONLY = 'hidden @3xl:table-cell';
/**
 * Kept at the right edge of a table scrolled sideways, so a row's actions are never off-screen; the
 * inset line marks where the columns pass under it (a sticky cell's own border does not move with it).
 */
const ACTIONS_CELL =
  'sticky right-0 z-[1] bg-card shadow-[inset_1px_0_0_var(--color-border)] [tr:hover>&]:bg-[color-mix(in_srgb,var(--color-muted)_50%,var(--color-card))]';
/** An address breaks where it must; without a floor that lets the column shrink to one letter. */
const ADDRESS_CELL = 'min-w-52';

/**
 * What a row-wide cell holds: kept at the left of the visible part of the table and as wide as it,
 * so a notice is read without scrolling sideways when the table is wider than the screen
 * (SC 1.4.10). `100cqw` is the card's content width, which is the table's scrolling box.
 */
function RowWide(props: { readonly children: ReactNode }): ReactNode {
  return <div className="sticky left-2 flex max-w-[calc(100cqw-1rem)] flex-col gap-2">{props.children}</div>;
}

/** One channel: its row, the problems under it, and its files while expanded. One `tbody`, so they group. */
function SitemapChannelRows(props: {
  readonly row: SitemapChannelStatus;
  readonly names: ReadonlyMap<string, string>;
  readonly busy: BusyAction | null;
  readonly error: string | null;
  readonly expanded: boolean;
  readonly onToggle: (code: string) => void;
  readonly onRebuild: (row: SitemapChannelStatus) => Promise<void>;
  readonly onPreview: (code: string, file?: string) => Promise<void>;
  readonly onDownload: (code: string, file?: string) => Promise<void>;
  readonly t: SeoT;
}): ReactNode {
  const { row, busy, expanded, t } = props;
  const { language } = useTranslationContext();
  const code = row.salesChannelCode;
  const filesId = `sitemap-files-${code}`;
  const stateId = `sitemap-state-${code}`;
  const advertisedId = `sitemap-advertised-${code}`;
  const notices = sitemapNotices(row, props.names, t, language, advertisedId);
  const listed = row.advertised === 'yes';
  const hasIndex = listed && row.fileCount > 0;
  const state = row.state as string;
  // A queued rebuild is not asked for twice; one asked for while building runs after it. A channel
  // that lists no sitemap has nothing to rebuild; the row's notice says why.
  const queued = state === 'queued';
  const rebuildUnavailable = busy !== null || queued || !listed;
  const rebuildReasons = [queued ? stateId : null, listed ? null : advertisedId].filter((id) => id !== null).join(' ');
  const hostUnchecked = listed && (row.hostCheck.state as string) === 'unchecked';
  return (
    <TableBody data-testid={`sitemap-channel-${code}`} className="border-b last:border-b-0">
      <TableRow aria-busy={busy !== null || undefined} className="border-b-0">
        <TableCell>
          <div className="flex items-start gap-1">
            <Button
              size="icon"
              variant="ghost"
              className="-ml-2 h-8 w-8 shrink-0"
              aria-expanded={expanded}
              aria-controls={expanded ? filesId : undefined}
              aria-label={t(expanded ? 'sitemap.collapse' : 'sitemap.expand', { channel: row.salesChannelName })}
              onClick={(): void => props.onToggle(code)}
            >
              {expanded ? <ChevronDown aria-hidden="true" className="h-4 w-4" /> : <ChevronRight aria-hidden="true" className="h-4 w-4" />}
            </Button>
            <div>
              <div className="font-medium">{row.salesChannelName}</div>
              <div className="font-mono text-xs text-muted-foreground">{code}</div>
            </div>
          </div>
        </TableCell>
        <TableCell className={`${ADDRESS_CELL} ${WIDE_ONLY}`}>
          <RowAddress row={row} t={t} />
        </TableCell>
        <TableCell className={WIDE_ONLY}>
          <RowState id={stateId} row={row} badges={notices.badges} t={t} />
        </TableCell>
        <TableCell className={WIDE_ONLY}>{row.generatedAt ? formatDateTime(row.generatedAt, language) : '—'}</TableCell>
        <TableCell className={`whitespace-nowrap text-right ${WIDE_ONLY}`}>{formatNumber(row.fileCount, language)}</TableCell>
        <TableCell className={`whitespace-nowrap text-right ${WIDE_ONLY}`}>{row.urlCount === null ? '—' : formatNumber(row.urlCount, language)}</TableCell>
        <TableCell className={`whitespace-nowrap text-right ${WIDE_ONLY}`}>{row.byteSize === null ? '—' : formatBytes(row.byteSize, language)}</TableCell>
        <TableCell className={`text-right ${ACTIONS_CELL}`}>
          <div className="flex items-center justify-end gap-1">
            <Button
              size="sm"
              variant="outline"
              className="max-@3xl:h-auto max-@3xl:min-h-8 max-@3xl:whitespace-normal max-@3xl:py-1"
              aria-disabled={rebuildUnavailable || undefined}
              aria-describedby={rebuildReasons === '' ? undefined : rebuildReasons}
              aria-label={busy === 'rebuild' ? undefined : t('sitemap.rebuildChannel', { channel: row.salesChannelName })}
              onClick={(): void => {
                if (!rebuildUnavailable) void props.onRebuild(row);
              }}
            >
              {busy === 'rebuild' ? t('sitemap.busy') : t('sitemap.rebuild')}
            </Button>
            <RowActionMenu label={t('sitemap.indexActions', { channel: row.salesChannelName })}>
              <RowActionMenuItem disabled={busy !== null || !hasIndex} onSelect={(): void => void props.onPreview(code)}>
                {t('sitemap.previewIndex')}
              </RowActionMenuItem>
              <RowActionMenuItem disabled={busy !== null || !hasIndex} onSelect={(): void => void props.onDownload(code)}>
                {t('sitemap.downloadIndex')}
              </RowActionMenuItem>
            </RowActionMenu>
          </div>
        </TableCell>
      </TableRow>
      {/* On a narrow card the state and the last build have no column: they take a line of their own. */}
      <TableRow data-testid={`sitemap-summary-${code}`} className="border-b-0 hover:bg-transparent @3xl:hidden">
        <TableCell colSpan={COLUMNS} className="pt-0">
          <RowWide>
            <RowState row={row} badges={notices.badges} t={t} />
            {row.generatedAt ? (
              <span className="text-xs text-muted-foreground">
                {t('sitemap.column.lastBuilt')}: {formatDateTime(row.generatedAt, language)}
              </span>
            ) : null}
          </RowWide>
        </TableCell>
      </TableRow>
      {/* Always mounted, so a failure said here is announced; empty, it takes no room. */}
      <TableRow className="border-b-0 hover:bg-transparent">
        <TableCell colSpan={COLUMNS} className={props.error === null ? 'p-0' : 'pt-0'}>
          <RowWide>
            <InlineStatus tone="error">{props.error}</InlineStatus>
          </RowWide>
        </TableCell>
      </TableRow>
      {notices.alerts.length > 0 ? (
        <TableRow className="border-b-0 hover:bg-transparent">
          <TableCell colSpan={COLUMNS} className="pt-0">
            <RowWide>{notices.alerts}</RowWide>
          </TableCell>
        </TableRow>
      ) : null}
      {expanded ? (
        <TableRow className="border-b-0 hover:bg-transparent">
          <TableCell colSpan={COLUMNS} className="pt-0" id={filesId}>
            <RowWide>
              {/* The row's figures the narrow table has no columns for. */}
              <dl data-testid={`sitemap-figures-${code}`} className="m-0 flex flex-wrap gap-x-4 gap-y-1 text-sm @3xl:hidden">
                <div className="w-full">
                  <dt className="text-muted-foreground">{t('sitemap.column.address')}</dt>
                  <dd className="m-0">
                    <RowAddress row={row} t={t} />
                  </dd>
                </div>
                <div className="flex gap-1.5">
                  <dt className="text-muted-foreground">{t('sitemap.column.urls')}</dt>
                  <dd className="m-0">{row.urlCount === null ? '—' : formatNumber(row.urlCount, language)}</dd>
                </div>
                <div className="flex gap-1.5">
                  <dt className="text-muted-foreground">{t('sitemap.column.files')}</dt>
                  <dd className="m-0">{formatNumber(row.fileCount, language)}</dd>
                </div>
                <div className="flex gap-1.5">
                  <dt className="text-muted-foreground">{t('sitemap.column.size')}</dt>
                  <dd className="m-0">{row.byteSize === null ? '—' : formatBytes(row.byteSize, language)}</dd>
                </div>
              </dl>
              {hostUnchecked ? (
                // Not a problem: a healthy shop nobody asked for a sitemap is unchecked too.
                <p className="m-0 text-xs text-muted-foreground">
                  <span className="font-medium">{sentence(t('sitemap.hostUnchecked.title'))}</span> {t('sitemap.hostUnchecked.body')}
                </p>
              ) : null}
              <SitemapFiles row={row} busy={busy} onPreview={props.onPreview} onDownload={props.onDownload} t={t} />
            </RowWide>
          </TableCell>
        </TableRow>
      ) : null}
    </TableBody>
  );
}

/** A channel's state and its problems by name. `id` goes to the one a row's actions are described by. */
function RowState(props: { readonly id?: string; readonly row: SitemapChannelStatus; readonly badges: readonly string[]; readonly t: SeoT }): ReactNode {
  const { id, row, badges, t } = props;
  const { language } = useTranslationContext();
  return (
    <div className="flex flex-col items-start gap-1">
      <StateBadge id={id} state={row.state as string} t={t} />
      {badges.map((badge) => (
        <Badge key={badge} variant="destructive" className="gap-1">
          <AlertTriangle aria-hidden="true" className="h-3 w-3" />
          {badge}
        </Badge>
      ))}
      {row.failureCode !== null && row.lastFailedAt !== null ? (
        <span className="text-xs text-muted-foreground">{t('sitemap.failedAt', { time: formatDateTime(row.lastFailedAt, language) })}</span>
      ) : null}
    </div>
  );
}

/** A channel's sitemap address, where the storefront address comes from, and whether it is listed. */
function RowAddress(props: { readonly row: SitemapChannelStatus; readonly t: SeoT }): ReactNode {
  const { row, t } = props;
  // No address that works: the badge and the alert say why.
  if (row.storefrontUrlSource === 'fallback') return '—';
  return (
    <>
      <div className="font-mono text-xs [overflow-wrap:anywhere]">
        <BreakablePath url={row.indexUrl} />
      </div>
      <div className="text-xs text-muted-foreground">{storefrontAddressSourceLabels.label(t, row.storefrontUrlSource)}</div>
      <div className="text-xs text-muted-foreground">{sitemapAdvertisedLabels.label(t, row.advertised)}</div>
    </>
  );
}

/** An address that wraps after its origin first, and anywhere else only when it must. */
function BreakablePath(props: { readonly url: string }): ReactNode {
  const cut = props.url.indexOf('/', props.url.indexOf('//') + 2);
  if (cut < 0) return props.url;
  return (
    <>
      {props.url.slice(0, cut + 1)}
      <wbr />
      {props.url.slice(cut + 1)}
    </>
  );
}

/** The state as words with an icon; an unknown one as its text, with no state colour (D-302). */
function StateBadge(props: { readonly id: string | undefined; readonly state: string; readonly t: SeoT }): ReactNode {
  const label = sitemapStateLabels.label(props.t, props.state);
  const { id } = props;
  switch (props.state) {
    case 'built':
      return <Badge id={id} variant="success" className="gap-1"><CheckCircle2 aria-hidden="true" className="h-3 w-3" />{label}</Badge>;
    case 'failed':
      return <Badge id={id} variant="destructive" className="gap-1"><XCircle aria-hidden="true" className="h-3 w-3" />{label}</Badge>;
    case 'queued':
      return <Badge id={id} variant="secondary" className="gap-1"><Clock aria-hidden="true" className="h-3 w-3" />{label}</Badge>;
    case 'building':
      return <Badge id={id} variant="secondary" className="gap-1"><Hammer aria-hidden="true" className="h-3 w-3" />{label}</Badge>;
    case 'not_built':
      return <Badge id={id} variant="outline" className="gap-1"><CircleDashed aria-hidden="true" className="h-3 w-3" />{label}</Badge>;
    default:
      return <Badge id={id} variant="outline">{label}</Badge>;
  }
}

/** A number of seconds as the language says "… ago": the largest whole unit. */
function formatAge(seconds: number, language: string): string {
  const format = new Intl.RelativeTimeFormat(language, { numeric: 'always' });
  if (seconds < 60) return format.format(-seconds, 'second');
  if (seconds < 3_600) return format.format(-Math.floor(seconds / 60), 'minute');
  if (seconds < 86_400) return format.format(-Math.floor(seconds / 3_600), 'hour');
  return format.format(-Math.floor(seconds / 86_400), 'day');
}

/** A sentence that ends as one. */
function sentence(text: string): string {
  const trimmed = text.trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

function Notice(props: {
  readonly variant: 'destructive' | 'warning' | 'default';
  readonly title: string;
  readonly children: ReactNode;
  readonly id?: string;
}): ReactNode {
  const Icon = props.variant === 'default' ? Info : AlertTriangle;
  // Present when the screen opens, so a static banner: announcing every row's problem at once is noise.
  return (
    <Alert id={props.id} variant={props.variant} live="off">
      <Icon aria-hidden="true" className="h-4 w-4" />
      <AlertTitle>{props.title}</AlertTitle>
      <AlertDescription>{props.children}</AlertDescription>
    </Alert>
  );
}

/**
 * Everything a row has to say beyond its figures (`contracts/admin-api.md` §6): the problem states,
 * each an error alert with its fix and a badge on the row; why no sitemap is advertised, under
 * `advertisedId`, which describes the unavailable rebuild; a host shared with another channel, named
 * as the operator knows it. A host nobody reported is said in the opened row, not here.
 */
function sitemapNotices(
  row: SitemapChannelStatus,
  names: ReadonlyMap<string, string>,
  t: SeoT,
  language: string,
  advertisedId: string,
): { badges: string[]; alerts: ReactNode[] } {
  const badges: string[] = [];
  const alerts: ReactNode[] = [];
  const advertised = row.advertised as string;
  const age = row.servedAgeSeconds === null ? t('sitemap.notServedYet') : t('sitemap.servedAge', { servedAge: formatAge(row.servedAgeSeconds, language) });

  if (advertised === 'origin_unconfigured') {
    const title = t('sitemap.problem.originUnconfigured.title');
    badges.push(title);
    alerts.push(<Notice key="origin" id={advertisedId} variant="destructive" title={title}>{t('sitemap.problem.originUnconfigured.body')}</Notice>);
  } else if (advertised === 'closed' || advertised === 'noindex') {
    alerts.push(
      <Notice key="advertised" id={advertisedId} variant="default" title={t('sitemap.notAdvertised.title')}>
        {t(advertised === 'closed' ? 'sitemap.notAdvertised.closed.body' : 'sitemap.notAdvertised.noindex.body')}
      </Notice>,
    );
  } else if (advertised !== 'yes') {
    alerts.push(
      <Notice key="advertised" id={advertisedId} variant="default" title={t('sitemap.notAdvertised.title')}>
        {t('sitemap.notAdvertised.unknown.body', { reason: advertised })}
      </Notice>,
    );
  }

  const host = row.hostCheck;
  const hostState = host.state as string;
  if (hostState === 'mismatch') {
    const title = t('sitemap.problem.hostMismatch.title');
    badges.push(title);
    alerts.push(
      <Notice key="host" variant="destructive" title={title}>
        {t('sitemap.problem.hostMismatch.body', {
          seenHost: host.seenHost ?? '—',
          configuredHost: host.configuredHost ?? '—',
          lastMismatchAt: formatDateTime(host.lastMismatchAt, language),
        })}
      </Notice>,
    );
  } else if (hostState !== 'ok' && hostState !== 'unchecked') {
    alerts.push(<Notice key="host" variant="warning" title={hostState}>{t('sitemap.hostCheck.unknown.body')}</Notice>);
  }

  const failure = row.failureCode as string | null;
  if (failure !== null) {
    let title: string;
    let body: string;
    if (failure === 'source_missing') {
      title = t('sitemap.problem.sourceMissing.title');
      body = t('sitemap.problem.sourceMissing.body', {
        type: sitemapTypeLabels.label(t, row.missingSource?.type ?? null),
        module: row.missingSource?.contributorModuleId ?? '—',
      });
    } else if (failure === 'interrupted') {
      title = t('sitemap.problem.interrupted.title');
      body = t('sitemap.problem.interrupted.body');
    } else if (failure === 'redirects_unreadable') {
      title = t('sitemap.problem.redirectsUnreadable.title');
      body = t('sitemap.problem.redirectsUnreadable.body');
    } else if (failure === 'render_error' || failure === 'error') {
      title = t('sitemap.problem.buildFailed.title');
      body = t('sitemap.problem.buildFailed.body', { lastError: sentence(row.lastError ?? '') });
    } else {
      title = failure;
      body = t('sitemap.problem.unknown.body');
    }
    alerts.push(<Notice key="failure" variant="destructive" title={title}>{`${body} ${age}`}</Notice>);
  }

  if (row.sharedHostWith.length > 0) {
    alerts.push(
      <Notice key="shared" variant="warning" title={t('sitemap.sharedHost.title')}>
        {t('sitemap.sharedHost.body', { channels: row.sharedHostWith.map((other) => names.get(other) ?? other).join(', ') })}
      </Notice>,
    );
  }
  return { badges, alerts };
}

/** The served files of one channel, read when the row is opened and again after each build. */
function SitemapFiles(props: {
  readonly row: SitemapChannelStatus;
  readonly busy: BusyAction | null;
  readonly onPreview: (code: string, file?: string) => Promise<void>;
  readonly onDownload: (code: string, file?: string) => Promise<void>;
  readonly t: SeoT;
}): ReactNode {
  const { row, busy, t } = props;
  const { language } = useTranslationContext();
  const code = row.salesChannelCode;
  const [files, setFiles] = useState<SitemapChannelFile[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let stopped = false;
    setFailed(false);
    apiClient
      .get<SitemapFilesEnvelope>(`/api/v1/admin/seo/sitemap/${encodeURIComponent(code)}/files`)
      .then((res) => {
        if (!stopped) setFiles(res.data);
      })
      .catch(() => {
        if (!stopped) setFailed(true);
      });
    return () => {
      stopped = true;
    };
  }, [code, row.generatedAt, attempt]);

  if (failed) {
    return (
      <Alert variant="destructive">
        <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
          <span>{t('sitemap.error.files')}</span>
          <Button size="sm" variant="outline" onClick={(): void => setAttempt((n) => n + 1)}>
            {t('sitemap.retry')}
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  if (files === null) {
    return (
      <div aria-busy="true" className="space-y-2">
        <span className="sr-only">{t('sitemap.files.loading')}</span>
        <Skeleton className="h-6 w-full" />
        <Skeleton className="h-6 w-full" />
      </div>
    );
  }
  if (files.length === 0) return <p className="m-0 text-sm text-muted-foreground">{t('sitemap.files.empty')}</p>;
  return (
    // No frame of its own: it sits inside the card's table already (Common Region). The frame is
    // the kit's table wrapper's, an unlayered rule, so only an important utility takes it off here.
    <div className="[&>.b2b-table-scroll]:border-0!">
      <Table>
        <TableCaption className="sr-only">{t('sitemap.files.caption', { channel: row.salesChannelName })}</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>{t('sitemap.files.column.name')}</TableHead>
            <TableHead className={WIDE_ONLY}>{t('sitemap.files.column.type')}</TableHead>
            <TableHead className={`text-right ${WIDE_ONLY}`}>{t('sitemap.files.column.urls')}</TableHead>
            <TableHead className={`text-right ${WIDE_ONLY}`}>{t('sitemap.files.column.size')}</TableHead>
            <TableHead className={WIDE_ONLY}>{t('sitemap.files.column.lastModified')}</TableHead>
            <TableHead className={`text-right ${ACTIONS_CELL}`}>{t('sitemap.files.column.actions')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {files.map((file) => (
            <TableRow key={file.name} data-withheld={file.withheld ? 'true' : undefined} className={file.withheld ? 'text-muted-foreground' : undefined}>
              <TableCell>
                <div className="font-mono text-xs [overflow-wrap:anywhere]">{file.name}</div>
                <div data-testid={`sitemap-file-summary-${file.name}`} className="mt-1 text-xs text-muted-foreground @3xl:hidden">
                  <div>{sitemapTypeLabels.label(t, file.type)}</div>
                  <div>{`${t('sitemap.files.column.urls')}: ${formatNumber(file.urlCount, language)}, ${formatBytes(file.byteSize, language)}`}</div>
                  <div>{formatDateTime(file.lastModified, language)}</div>
                </div>
                {file.withheld ? (
                  <Badge variant="outline" className="mt-1 gap-1 font-normal text-muted-foreground">
                    <EyeOff aria-hidden="true" className="h-3 w-3" />
                    {t('sitemap.files.withheld', { module: file.contributorModuleId })}
                  </Badge>
                ) : null}
              </TableCell>
              <TableCell className={WIDE_ONLY}>{sitemapTypeLabels.label(t, file.type)}</TableCell>
              <TableCell className={`whitespace-nowrap text-right ${WIDE_ONLY}`}>{formatNumber(file.urlCount, language)}</TableCell>
              <TableCell className={`whitespace-nowrap text-right ${WIDE_ONLY}`}>{formatBytes(file.byteSize, language)}</TableCell>
              <TableCell className={WIDE_ONLY}>{formatDateTime(file.lastModified, language)}</TableCell>
              <TableCell className={`text-right ${ACTIONS_CELL}`}>
                <div className="flex justify-end gap-2">
                  <FileActionButton
                    busy={busy}
                    action={`preview:${file.name}`}
                    label={t('sitemap.preview')}
                    name={t('sitemap.previewFile', { file: file.name })}
                    onPress={(): void => void props.onPreview(code, file.name)}
                    t={t}
                  />
                  <FileActionButton
                    busy={busy}
                    action={`download:${file.name}`}
                    label={t('sitemap.download')}
                    name={t('sitemap.downloadFile', { file: file.name })}
                    onPress={(): void => void props.onDownload(code, file.name)}
                    t={t}
                  />
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/**
 * A file's preview or download. While its row is busy it is `aria-disabled` rather than `disabled`,
 * so the pressed one keeps focus, and only the pressed one says it is working.
 */
function FileActionButton(props: {
  readonly busy: BusyAction | null;
  readonly action: BusyAction;
  readonly label: string;
  readonly name: string;
  readonly onPress: () => void;
  readonly t: SeoT;
}): ReactNode {
  const pressed = props.busy === props.action;
  return (
    <Button
      size="sm"
      variant="ghost"
      aria-disabled={props.busy !== null || undefined}
      aria-label={pressed ? undefined : props.name}
      onClick={(): void => {
        if (props.busy === null) props.onPress();
      }}
    >
      {pressed ? props.t('sitemap.busy') : props.label}
    </Button>
  );
}

function isOfferedType(offered: readonly SeoEntityType[], value: string | null): value is SeoEntityType {
  return value !== null && (offered as readonly string[]).includes(value);
}

/** A product, a category and a CMS page are addressed by a UUID; nothing else names one. */
function isEntityId(value: string | null): value is string {
  return value !== null && isUuidShape(value);
}

/**
 * A language tag as the meta-tag editor's free-text language field takes it: the override
 * contract's 2–10 characters, shaped like `pl-PL`. The editor offers no list of languages — any
 * tag can be typed — so this is the whole test; anything else keeps the editor's default.
 */
function isLanguageTag(value: string | null): value is string {
  return value !== null && value.length >= 2 && value.length <= 10 && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$/.test(value);
}

function MetaEditorCard(): ReactNode {
  const t = useTranslation('core');
  const tSeo = useTranslation('seo');
  const offered = useOfferedEntityTypes();
  const [chosenType, setEntityType] = useState<SeoEntityType>('product');
  const [chosenId, setEntityId] = useState('');
  // A type that stops being offered (`cms` switched off while the screen is open) falls back
  // to a product with nothing selected rather than editing what is no longer reachable.
  const chosenOffered = offered.includes(chosenType);
  const entityType: SeoEntityType = chosenOffered ? chosenType : 'product';
  const entityId = chosenOffered ? chosenId : '';
  const shownRef = useRef({ entityType, entityId });
  shownRef.current = { entityType, entityId };
  // A page opened by a link was never searched for, so the picker does not know its name.
  const cmsPageName = usePageName(entityType === 'cms_page' && entityId !== '' ? { entityType, entityId } : null, true);
  // Another type or page takes the editor away: it asks first about a draft not saved.
  const leaveEditor = useRef<((action: () => void) => void) | null>(null);
  const leaving = useCallback((action: () => void): void => {
    if (leaveEditor.current) leaveEditor.current(action);
    else action();
  }, []);
  // Feature 163 (owner decision UX-4 = A) — `?entityType=product&entityId=<id>` opens the
  // screen on that entity; the product editor's SEO link points here. Applied on mount and on
  // every navigation to such an address, the same one again included (each has its own location
  // key); an unknown or unoffered type is ignored, and is read again once the module presence
  // resolves (it is fail-closed until then). The address is anybody's to write, so an id that is
  // not a UUID is ignored too and sends nothing — it would otherwise become a path segment of the
  // editor's admin requests (S-M1). Spec 216 — `&language=<tag>` (a Recent imports conflict)
  // opens the meta-tag editor on that language; a missing or malformed one leaves the editor's own
  // default.
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const linkedType = searchParams.get('entityType');
  const linkedId = searchParams.get('entityId');
  const linkedLanguage = searchParams.get('language');
  /** The last deep link applied: its language, and a number bumped by every application. */
  const [link, setLink] = useState<{ readonly language: string | null; readonly seq: number }>({ language: null, seq: 0 });
  /** The address last seen, and whether its link was applied: Back to an earlier address applies it again. */
  const addressRef = useRef<{ key: string; applied: boolean } | null>(null);
  useEffect(() => {
    if (addressRef.current?.key !== location.key) addressRef.current = { key: location.key, applied: false };
    if (addressRef.current.applied) return;
    if (!isOfferedType(offered, linkedType) || !isEntityId(linkedId)) return;
    addressRef.current.applied = true;
    const apply = (): void => {
      setEntityType(linkedType);
      setEntityId(linkedId);
      setLink((previous) => ({ language: isLanguageTag(linkedLanguage) ? linkedLanguage : null, seq: previous.seq + 1 }));
    };
    // The page already open stays open, and its editor asks about a change of language itself.
    const shown = shownRef.current;
    if (shown.entityType === linkedType && shown.entityId === linkedId) apply();
    else leaving(apply);
  }, [offered, location.key, linkedType, linkedId, linkedLanguage, leaving]);

  // Spec 216 (design audit T099, B4) — a deep link applied here (a Recent imports conflict, which
  // only changes this page's address) brings the editor into view and puts focus on its heading:
  // on a phone the card is screens away, and the link would otherwise seem to do nothing. Once per
  // application, after the link took effect.
  const cardRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (link.seq === 0) return;
    const card = cardRef.current;
    // `scrollIntoView` is absent from some non-browser DOMs (jsdom).
    if (card && typeof card.scrollIntoView === 'function') card.scrollIntoView({ block: 'start' });
    headingRef.current?.focus({ preventScroll: true });
  }, [link.seq]);

  /** An entity the operator picks is opened on the editor's default language, as before any link. */
  const forgetLinkedLanguage = (): void => setLink((previous) => ({ ...previous, language: null }));

  return (
    <Card ref={cardRef} className="scroll-mt-4">
      <CardHeader>
        <CardTitle ref={headingRef} tabIndex={-1} className="focus:outline-none">
          {t('seo.meta.title')}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-end gap-2">
          <Select
            className="w-auto"
            aria-label={tSeo('entityType.label')}
            value={entityType}
            onChange={(e): void => {
              const next = e.target.value as SeoEntityType;
              leaving(() => {
                setEntityType(next);
                setEntityId('');
                forgetLinkedLanguage();
              });
            }}
          >
            {offered.map((et) => (
              <option key={et} value={et}>
                {seoEntityTypeLabels.label(tSeo, et)}
              </option>
            ))}
          </Select>
          <div className="w-80">
            <EntityPicker
              type={entityType}
              value={entityId}
              valueLabel={cmsPageName}
              onChange={(id): void =>
                leaving(() => {
                  setEntityId(id);
                  forgetLinkedLanguage();
                })
              }
            />
          </div>
        </div>

        {entityId.trim() && entityType === 'product' ? (
          // Feature 174 (FR-094): a product's SEO is edited in the product editor, at its scope.
          <div className="space-y-2" data-testid="seo-product-link">
            <p className="m-0 text-sm text-muted-foreground">{tSeo('productLink.hint')}</p>
            <Button asChild variant="outline" size="sm">
              <Link to={`/catalog/products/${encodeURIComponent(entityId)}?tab=seo`}>
                {tSeo('productLink.editInEditor')}
              </Link>
            </Button>
          </div>
        ) : entityId.trim() && entityType !== 'product' ? (
          <SeoMetaScopeEditor
            key={`${entityType}:${entityId}`}
            entityType={entityType}
            entityId={entityId}
            linkedLanguage={link.language ?? undefined}
            linkSeq={link.seq}
            leaveRef={leaveEditor}
          />
        ) : null}
      </CardContent>
    </Card>
  );
}

/** The id picker of one entity type — exhaustive over the union, so every type has its own. */
function EntityPicker(props: {
  readonly type: SeoEntityType;
  readonly value: string;
  /** The name of a CMS page chosen by its address; the other pickers read theirs. */
  readonly valueLabel?: string | undefined;
  readonly onChange: (id: string) => void;
}): ReactNode {
  const value = props.value || null;
  const onChange = (v: string | null): void => props.onChange(v ?? '');
  const tSeo = useTranslation('seo');
  switch (props.type) {
    case 'product':
      // The other two name themselves; without a name here the placeholder is read as one.
      return <ProductPicker mode="select" value={value} onChange={onChange} ariaLabel={seoEntityTypeLabels.label(tSeo, 'product')} includeArchived />;
    case 'category':
      return <CategorySelect value={value} onChange={onChange} />;
    case 'cms_page':
      return <CmsPagePicker value={value} onChange={onChange} {...(props.valueLabel !== undefined ? { selectedLabel: props.valueLabel } : {})} />;
  }
}

/** A number as the language writes it. */
function formatNumber(value: number, language: string, fractionDigits = 0): string {
  return new Intl.NumberFormat(language, { minimumFractionDigits: fractionDigits, maximumFractionDigits: fractionDigits }).format(value);
}

/** A size in binary units, with the language's decimal separator. */
function formatBytes(bytes: number, language: string): string {
  if (bytes < 1024) return `${formatNumber(bytes, language)} B`;
  if (bytes < 1024 * 1024) return `${formatNumber(bytes / 1024, language, 1)} KiB`;
  return `${formatNumber(bytes / (1024 * 1024), language, 1)} MiB`;
}
export default SeoPage;
