import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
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
import { CategorySelect, CmsPagePicker, ProductPicker } from '@endora-commerce/admin-kit/components';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { SeoMetaScopeEditor } from './SeoMetaScopeEditor.js';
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
  return (
    <>
      <PageHeader title={t('seo.page.title')} />
      <div className="space-y-4">
        <SitemapCard />
        <MetaEditorCard />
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

async function fetchXml(code: string, file?: string): Promise<Blob> {
  const response = await fetch(sitemapXmlUrl(code, file), { credentials: 'include' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.blob();
}

const isPolled = (row: SitemapChannelStatus): boolean => row.state === 'queued' || row.state === 'building';

/**
 * Each active channel's sitemap (`specs/217-sitemap-index/contracts/admin-api.md` §6): its state,
 * whether it is advertised and why not, its files on demand, and every problem with its fix — on
 * the row, never only on hover. A row that is queued or building asks for its state every
 * `pollMs` until it is not, and stops when the card unmounts.
 */
export function SitemapCard(props: { readonly pollMs?: number } = {}): ReactNode {
  const pollMs = props.pollMs ?? SITEMAP_POLL_MS;
  const t = useTranslation('seo');
  const { language } = useTranslationContext();
  const [rows, setRows] = useState<SitemapChannelStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  // An action's result is said in the card header, in a region mounted before it
  // has text — not a success banner (issue #1499, DEC-12 a).
  const { props: statusProps, show: showStatus, clear: clearStatus } = useInlineStatus();
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (): Promise<void> => {
    try {
      const res = await apiClient.get<SitemapListEnvelope>('/api/v1/admin/seo/sitemap');
      setRows(res.data);
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // The codes of the rows waiting for a build, as one value, so the timer restarts only when they change.
  const polled = rows.filter(isPolled).map((row) => row.salesChannelCode).join(',');
  useEffect(() => {
    if (polled === '') return undefined;
    let stopped = false;
    const timer = setTimeout(() => {
      void Promise.all(
        polled.split(',').map((code) =>
          apiClient
            .get<SitemapStatusEnvelope>(`/api/v1/admin/seo/sitemap/${encodeURIComponent(code)}/status`)
            .then((res) => res.data)
            .catch(() => null),
        ),
      ).then((answers) => {
        if (stopped) return;
        const fresh = new Map(answers.flatMap((answer) => (answer ? [[answer.salesChannelCode, answer] as const] : [])));
        // A new array even when nothing changed, so the next tick is scheduled.
        setRows((current) => current.map((row) => fresh.get(row.salesChannelCode) ?? { ...row }));
      });
    }, pollMs);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [polled, pollMs, rows]);

  const withBusy = useCallback(async (code: string, work: () => Promise<void>): Promise<void> => {
    setBusy((current) => new Set(current).add(code));
    setError(null);
    clearStatus();
    try {
      await work();
    } finally {
      setBusy((current) => {
        const next = new Set(current);
        next.delete(code);
        return next;
      });
    }
  }, [clearStatus]);

  const rebuild = useCallback(
    (row: SitemapChannelStatus): Promise<void> =>
      withBusy(row.salesChannelCode, async () => {
        const code = row.salesChannelCode;
        try {
          const res = await apiClient.post<RegenerateEnvelope>(`/api/v1/admin/seo/sitemap/${encodeURIComponent(code)}/regenerate`);
          const state = res.data.state;
          if (state === 'queued' || state === 'building') {
            setRows((current) => current.map((candidate) => (candidate.salesChannelCode === code ? { ...candidate, state } : candidate)));
            showStatus(t('sitemap.rebuildRequested', { channel: row.salesChannelName }), 'info');
            return;
          }
          showStatus(
            t('sitemap.rebuilt', {
              channel: row.salesChannelName,
              count: formatNumber(res.data.urlCount ?? 0, language),
              size: formatBytes(res.data.byteSize ?? 0, language),
            }),
          );
          await load();
        } catch (err) {
          setError(err instanceof ApiError ? err.envelope.error.message : t('sitemap.error.rebuild'));
        }
      }),
    [withBusy, showStatus, load, t, language],
  );

  const preview = useCallback(
    (code: string, file?: string): Promise<void> =>
      withBusy(code, async () => {
        try {
          const objectUrl = URL.createObjectURL(await fetchXml(code, file));
          const opened = window.open(objectUrl, '_blank', 'noopener,noreferrer');
          // Revoke after the new window has had a chance to load.
          setTimeout((): void => URL.revokeObjectURL(objectUrl), 60_000);
          if (!opened) setError(t('sitemap.error.popupBlocked'));
        } catch {
          setError(t('sitemap.error.preview'));
        }
      }),
    [withBusy, t],
  );

  const download = useCallback(
    (code: string, file?: string): Promise<void> =>
      withBusy(code, async () => {
        try {
          const objectUrl = URL.createObjectURL(await fetchXml(code, file));
          const a = document.createElement('a');
          a.href = objectUrl;
          a.download = file === undefined ? `sitemap-${code}.xml` : `${code}-${file}`;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          URL.revokeObjectURL(objectUrl);
        } catch {
          setError(t('sitemap.error.download'));
        }
      }),
    [withBusy, t],
  );

  const toggle = useCallback((code: string): void => {
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(code)) next.add(code);
      return next;
    });
  }, []);

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-3 space-y-0">
        <CardTitle>{t('sitemap.title')}</CardTitle>
        <InlineStatus {...statusProps} />
      </CardHeader>
      <CardContent className="space-y-3">
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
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
                <TableHead>{t('sitemap.column.address')}</TableHead>
                <TableHead>{t('sitemap.column.state')}</TableHead>
                <TableHead>{t('sitemap.column.lastBuilt')}</TableHead>
                <TableHead className="text-right">{t('sitemap.column.files')}</TableHead>
                <TableHead className="text-right">{t('sitemap.column.urls')}</TableHead>
                <TableHead className="text-right">{t('sitemap.column.size')}</TableHead>
                <TableHead className="text-right">{t('sitemap.column.actions')}</TableHead>
              </TableRow>
            </TableHeader>
            {rows.map((row) => (
              <SitemapChannelRows
                key={row.salesChannelCode}
                row={row}
                busy={busy.has(row.salesChannelCode)}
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
        <p className="text-xs text-muted-foreground">
          {t('sitemap.help.prefix')} <code>sales_channels.storefront_url</code>{' '}
          {t('sitemap.help.middle')} <code>STOREFRONT_BASE_URL</code> {t('sitemap.help.suffix')}
        </p>
      </CardContent>
    </Card>
  );
}

const COLUMNS = 8;

/** One channel: its row, the problems under it, and its files while expanded. One `tbody`, so they group. */
function SitemapChannelRows(props: {
  readonly row: SitemapChannelStatus;
  readonly busy: boolean;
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
  const notices = sitemapNotices(row, t, language);
  const hasIndex = row.advertised === 'yes' && row.fileCount > 0;
  const state = row.state as string;
  return (
    <TableBody data-testid={`sitemap-channel-${code}`} className="border-b last:border-b-0">
      <TableRow aria-busy={busy || undefined} className="border-b-0">
        <TableCell>
          <div className="flex items-start gap-1">
            <Button
              size="icon"
              variant="ghost"
              className="-ml-2 h-8 w-8 shrink-0"
              aria-expanded={expanded}
              aria-controls={filesId}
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
        <TableCell>
          <div className="break-all font-mono text-xs">{row.indexUrl}</div>
          <div className="text-xs text-muted-foreground">{storefrontAddressSourceLabels.label(t, row.storefrontUrlSource)}</div>
          <div className="text-xs text-muted-foreground">{sitemapAdvertisedLabels.label(t, row.advertised)}</div>
        </TableCell>
        <TableCell>
          <div className="flex flex-col items-start gap-1">
            <StateBadge state={state} t={t} />
            {notices.badges.map((badge) => (
              <Badge key={badge} variant="destructive" className="gap-1">
                <AlertTriangle aria-hidden="true" className="h-3 w-3" />
                {badge}
              </Badge>
            ))}
            {row.failureCode !== null && row.lastFailedAt !== null ? (
              <span className="text-xs text-muted-foreground">{t('sitemap.failedAt', { time: formatDateTime(row.lastFailedAt, language) })}</span>
            ) : null}
          </div>
        </TableCell>
        <TableCell>{row.generatedAt ? formatDateTime(row.generatedAt, language) : '—'}</TableCell>
        <TableCell className="text-right">{formatNumber(row.fileCount, language)}</TableCell>
        <TableCell className="text-right">{row.urlCount === null ? '—' : formatNumber(row.urlCount, language)}</TableCell>
        <TableCell className="text-right">{row.byteSize === null ? '—' : formatBytes(row.byteSize, language)}</TableCell>
        <TableCell className="text-right">
          <div className="flex flex-wrap justify-end gap-2">
            <Button size="sm" variant="outline" disabled={busy} onClick={(): void => void props.onRebuild(row)}>
              {busy ? t('sitemap.busy') : t('sitemap.rebuild')}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy || !hasIndex} onClick={(): void => void props.onPreview(code)}>
              {t('sitemap.previewIndex')}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy || !hasIndex} onClick={(): void => void props.onDownload(code)}>
              {t('sitemap.downloadIndex')}
            </Button>
          </div>
        </TableCell>
      </TableRow>
      {notices.alerts.length > 0 ? (
        <TableRow className="border-b-0 hover:bg-transparent">
          <TableCell colSpan={COLUMNS} className="space-y-2 pt-0">
            {notices.alerts}
          </TableCell>
        </TableRow>
      ) : null}
      {expanded ? (
        <TableRow className="border-b-0 hover:bg-transparent">
          <TableCell colSpan={COLUMNS} className="pt-0" id={filesId}>
            <SitemapFiles row={row} busy={busy} onPreview={props.onPreview} onDownload={props.onDownload} t={t} />
          </TableCell>
        </TableRow>
      ) : null}
    </TableBody>
  );
}

/** The state as words with an icon; an unknown one as its text, with no state colour (D-302). */
function StateBadge(props: { readonly state: string; readonly t: SeoT }): ReactNode {
  const label = sitemapStateLabels.label(props.t, props.state);
  switch (props.state) {
    case 'built':
      return <Badge variant="success" className="gap-1"><CheckCircle2 aria-hidden="true" className="h-3 w-3" />{label}</Badge>;
    case 'failed':
      return <Badge variant="destructive" className="gap-1"><XCircle aria-hidden="true" className="h-3 w-3" />{label}</Badge>;
    case 'queued':
      return <Badge variant="secondary" className="gap-1"><Clock aria-hidden="true" className="h-3 w-3" />{label}</Badge>;
    case 'building':
      return <Badge variant="secondary" className="gap-1"><Hammer aria-hidden="true" className="h-3 w-3" />{label}</Badge>;
    case 'not_built':
      return <Badge variant="outline" className="gap-1"><CircleDashed aria-hidden="true" className="h-3 w-3" />{label}</Badge>;
    default:
      return <Badge variant="outline">{label}</Badge>;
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
}): ReactNode {
  const Icon = props.variant === 'default' ? Info : AlertTriangle;
  // Present when the screen opens, so a static banner: announcing every row's problem at once is noise.
  return (
    <Alert variant={props.variant} live="off">
      <Icon aria-hidden="true" className="h-4 w-4" />
      <AlertTitle>{props.title}</AlertTitle>
      <AlertDescription>{props.children}</AlertDescription>
    </Alert>
  );
}

/**
 * Everything a row has to say beyond its figures (`contracts/admin-api.md` §6): the problem states,
 * each an error alert with its fix and a badge on the row; why no sitemap is advertised; a host
 * shared with another channel; a host nobody reported.
 */
function sitemapNotices(row: SitemapChannelStatus, t: SeoT, language: string): { badges: string[]; alerts: ReactNode[] } {
  const badges: string[] = [];
  const alerts: ReactNode[] = [];
  const advertised = row.advertised as string;
  const age = row.servedAgeSeconds === null ? t('sitemap.notServedYet') : t('sitemap.servedAge', { servedAge: formatAge(row.servedAgeSeconds, language) });

  if (advertised === 'origin_unconfigured') {
    const title = t('sitemap.problem.originUnconfigured.title');
    badges.push(title);
    alerts.push(<Notice key="origin" variant="destructive" title={title}>{t('sitemap.problem.originUnconfigured.body')}</Notice>);
  } else if (advertised === 'closed' || advertised === 'noindex') {
    alerts.push(
      <Notice key="advertised" variant="default" title={t('sitemap.notAdvertised.title')}>
        {t(advertised === 'closed' ? 'sitemap.notAdvertised.closed.body' : 'sitemap.notAdvertised.noindex.body')}
      </Notice>,
    );
  } else if (advertised !== 'yes') {
    alerts.push(
      <Notice key="advertised" variant="default" title={t('sitemap.notAdvertised.title')}>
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
  } else if (hostState === 'unchecked') {
    // Only where there is a sitemap to ask for: a channel that advertises none has no host to check.
    if (advertised === 'yes') {
      alerts.push(<Notice key="host" variant="default" title={t('sitemap.hostUnchecked.title')}>{t('sitemap.hostUnchecked.body')}</Notice>);
    }
  } else if (hostState !== 'ok') {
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
        {t('sitemap.sharedHost.body', { channels: row.sharedHostWith.join(', ') })}
      </Notice>,
    );
  }
  return { badges, alerts };
}

/** The served files of one channel, read when the row is opened and again after each build. */
function SitemapFiles(props: {
  readonly row: SitemapChannelStatus;
  readonly busy: boolean;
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
    <Table className="rounded-md border">
      <TableCaption className="sr-only">{t('sitemap.files.caption', { channel: row.salesChannelName })}</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead>{t('sitemap.files.column.name')}</TableHead>
          <TableHead>{t('sitemap.files.column.type')}</TableHead>
          <TableHead className="text-right">{t('sitemap.files.column.urls')}</TableHead>
          <TableHead className="text-right">{t('sitemap.files.column.size')}</TableHead>
          <TableHead>{t('sitemap.files.column.lastModified')}</TableHead>
          <TableHead className="text-right">{t('sitemap.files.column.actions')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {files.map((file) => (
          <TableRow key={file.name} data-withheld={file.withheld ? 'true' : undefined} className={file.withheld ? 'text-muted-foreground' : undefined}>
            <TableCell>
              <div className="font-mono text-xs">{file.name}</div>
              {file.withheld ? (
                <Badge variant="outline" className="mt-1 gap-1 font-normal text-muted-foreground">
                  <EyeOff aria-hidden="true" className="h-3 w-3" />
                  {t('sitemap.files.withheld', { module: file.contributorModuleId })}
                </Badge>
              ) : null}
            </TableCell>
            <TableCell>{sitemapTypeLabels.label(t, file.type)}</TableCell>
            <TableCell className="text-right">{formatNumber(file.urlCount, language)}</TableCell>
            <TableCell className="text-right">{formatBytes(file.byteSize, language)}</TableCell>
            <TableCell>{formatDateTime(file.lastModified, language)}</TableCell>
            <TableCell className="text-right">
              <div className="flex justify-end gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  aria-label={t('sitemap.previewFile', { file: file.name })}
                  onClick={(): void => void props.onPreview(code, file.name)}
                >
                  {t('sitemap.preview')}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  aria-label={t('sitemap.downloadFile', { file: file.name })}
                  onClick={(): void => void props.onDownload(code, file.name)}
                >
                  {t('sitemap.download')}
                </Button>
              </div>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function isOfferedType(offered: readonly SeoEntityType[], value: string | null): value is SeoEntityType {
  return value !== null && (offered as readonly string[]).includes(value);
}

/** A product, a category and a CMS page are addressed by a UUID; nothing else names one. */
function isEntityId(value: string | null): value is string {
  return value !== null && isUuidShape(value);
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
  // Feature 163 (owner decision UX-4 = A) — `?entityType=product&entityId=<id>` opens the
  // screen on that entity; the product editor's SEO link points here. Read on mount and
  // on every navigation that changes them; an unknown or unoffered type is ignored, and is
  // read again once the module presence resolves (it is fail-closed until then). The address is
  // anybody's to write, so an id that is not a UUID is ignored too and sends nothing —
  // it would otherwise become a path segment of the editor's admin requests (S-M1).
  const [searchParams] = useSearchParams();
  const linkedType = searchParams.get('entityType');
  const linkedId = searchParams.get('entityId');
  useEffect(() => {
    if (!isOfferedType(offered, linkedType) || !isEntityId(linkedId)) return;
    setEntityType(linkedType);
    setEntityId(linkedId);
  }, [offered, linkedType, linkedId]);

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('seo.meta.title')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-end gap-2">
          <Select
            className="w-auto"
            aria-label={tSeo('entityType.label')}
            value={entityType}
            onChange={(e): void => {
              setEntityType(e.target.value as SeoEntityType);
              setEntityId('');
            }}
          >
            {offered.map((et) => (
              <option key={et} value={et}>
                {seoEntityTypeLabels.label(tSeo, et)}
              </option>
            ))}
          </Select>
          <div className="w-80">
            <EntityPicker type={entityType} value={entityId} onChange={setEntityId} />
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
          <SeoMetaScopeEditor key={`${entityType}:${entityId}`} entityType={entityType} entityId={entityId} />
        ) : null}
      </CardContent>
    </Card>
  );
}

/** The id picker of one entity type — exhaustive over the union, so every type has its own. */
function EntityPicker(props: {
  readonly type: SeoEntityType;
  readonly value: string;
  readonly onChange: (id: string) => void;
}): ReactNode {
  const value = props.value || null;
  const onChange = (v: string | null): void => props.onChange(v ?? '');
  switch (props.type) {
    case 'product':
      return <ProductPicker mode="select" value={value} onChange={onChange} includeArchived />;
    case 'category':
      return <CategorySelect value={value} onChange={onChange} />;
    case 'cms_page':
      return <CmsPagePicker value={value} onChange={onChange} />;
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
