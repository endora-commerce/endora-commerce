import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { Download, Play, Square } from 'lucide-react';
import {
  csvCell,
  csvDownload,
  neutraliseSpreadsheetCell,
  URL_REDIRECT_TEST_RESULTS_CSV_COLUMNS,
  type UrlRedirectChannelStatus,
  type UrlRedirectSimulatedRow,
  type UrlRedirectSimulateResponse,
  type UrlRedirectTestResult,
  type UrlRedirectTestRun,
} from '@endora-commerce/contracts';
import { ApiError, apiBaseUrl, useAdminName, useAuth } from '@endora-commerce/admin-kit/lib';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Card,
  CardContent,
  FormField,
  Input,
  Label,
  PageHeader,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
} from '@endora-commerce/admin-kit/ui';
import { useBreadcrumbTrail } from '@endora-commerce/admin-kit/components';
import { SectionTabs } from '../components/SectionTabs.js';
import { issueOfError, refusalMessage } from '../components/IssueList.js';
import { entityTypeLabels, testErrorLabels, testOutcomeLabels, testRunStatusLabels } from '../lib/labels.js';
import { cancelTestRun, getTestRun, listChannelStatus, simulateTest, startLiveTest, testRunResultsPath } from '../lib/api.js';

/**
 * The redirect tester (`specs/213-url-redirects/` T106, User Story 7; `contracts/admin-api.md` §4).
 *
 * - The list is pasted, or read from a file into the same field: one address per line, or a CSV
 *   with `url` and an optional `expected` column. The server parses it.
 * - **Simulate** (`url_redirects:read`) checks it against the channel's rules as compiled and
 *   answers inline; its file is built here, every cell through `csvCell`.
 * - **Live** (`url_redirects:write`) requests each address from a storefront — the channel's own,
 *   or a host on the tester's allowed hosts — in a run the server carries out. The screen follows
 *   the run every {@link POLL_MS} until it ends, can cancel it, and links the server's
 *   `results.csv`.
 */

/** How often a live run is read while it goes. */
export const POLL_MS = 1_000;
/** Rows of a live run shown on screen; the results file has them all. */
const LIVE_ROWS_SHOWN = 1_000;
const FINISHED: ReadonlySet<UrlRedirectTestRun['status']> = new Set(['completed', 'failed', 'cancelled']);

type Mode = 'simulate' | 'live';

/** One row of the report, whichever kind of run answered it. */
interface ReportRow {
  readonly rowNumber: number;
  readonly inputUrl: string;
  readonly expectedUrl: string | null;
  readonly firstStatus: number | null;
  readonly hops: number;
  readonly finalUrl: string | null;
  readonly finalStatus: number | null;
  readonly outcome: string;
  readonly errorCode: string | null;
  readonly formerKey: UrlRedirectSimulatedRow['formerKey'];
}

/**
 * A simulate's report as a file, in the columns of a live run's `results.csv`: every cell through
 * `csvCell`, each hop's address in the chain neutralised as well.
 */
export function simulateCsv(rows: readonly UrlRedirectSimulatedRow[]): string {
  const lines = [URL_REDIRECT_TEST_RESULTS_CSV_COLUMNS.join(',')];
  for (const row of rows) {
    const cells = [
      String(row.rowNumber),
      row.inputUrl,
      row.expectedUrl,
      row.firstStatus === null ? null : String(row.firstStatus),
      String(row.hops),
      row.finalUrl,
      row.finalStatus === null ? null : String(row.finalStatus),
      row.outcome,
      null,
      row.chain.map((hop) => `${neutraliseSpreadsheetCell(hop.url)} ${hop.status}`).join(' > '),
    ];
    lines.push(cells.map((cell) => csvCell(cell)).join(','));
  }
  return csvDownload(`${lines.join('\n')}\n`);
}

function downloadText(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** Whether a live run can request it; which hosts are allowed is the server's to say. */
function isStorefrontAddress(value: string): boolean {
  try {
    return /^https?:$/.test(new URL(value).protocol);
  } catch {
    return false;
  }
}

function readFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error ?? new Error('read failed'));
    reader.readAsText(file);
  });
}

/** An HTTP status code as the report prints it; none is an empty cell. */
function httpStatusText(code: number | null): string {
  return code === null ? '' : String(code);
}

const fromSimulated = (row: UrlRedirectSimulatedRow): ReportRow => ({ ...row, errorCode: null });
const fromLive = (row: UrlRedirectTestResult): ReportRow => ({ ...row, formerKey: null });

export function Tester(): ReactNode {
  const t = useTranslation('url_redirects');
  const adminName = useAdminName();
  const canWrite = useAuth().hasPermission('url_redirects:write');
  useBreadcrumbTrail([{ label: t('pages.tester.title') }]);

  const [channels, setChannels] = useState<readonly UrlRedirectChannelStatus[]>([]);
  const [channelId, setChannelId] = useState('');
  const [mode, setMode] = useState<Mode>('simulate');
  const [baseUrl, setBaseUrl] = useState('');
  const [baseUrlError, setBaseUrlError] = useState<string | null>(null);
  const [list, setList] = useState('');
  const [listError, setListError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [simulated, setSimulated] = useState<UrlRedirectSimulateResponse['data'] | null>(null);
  const [liveRun, setLiveRun] = useState<UrlRedirectTestRun | null>(null);
  const [liveRows, setLiveRows] = useState<UrlRedirectTestResult[]>([]);
  // The run the screen follows; a poll for any other is dropped.
  const following = useRef<string | null>(null);

  useEffect(() => {
    let live = true;
    listChannelStatus()
      .then((listed) => {
        if (!live) return;
        setChannels(listed);
        setChannelId((current) => (current === '' ? (listed[0]?.salesChannelId ?? '') : current));
      })
      .catch(() => {
        if (live) setError(t('tester.channelsFailed'));
      });
    return () => {
      live = false;
    };
  }, [t]);

  // Follows a live run until it ends.
  useEffect(() => {
    const id = liveRun?.id;
    if (id === undefined || FINISHED.has(liveRun!.status)) return;
    let stop = false;
    const poll = async (): Promise<void> => {
      try {
        const detail = await getTestRun(id, LIVE_ROWS_SHOWN);
        if (stop || following.current !== id) return;
        setLiveRun(detail.run);
        setLiveRows(detail.results);
      } catch {
        // A missed read is retried at the next tick.
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), POLL_MS);
    return () => {
      stop = true;
      clearInterval(timer);
    };
    // The run's status ends the loop; its counts do not restart it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveRun?.id, liveRun !== null && FINISHED.has(liveRun.status)]);

  const describe = (err: unknown): string => {
    const issue = issueOfError(err);
    if (issue !== null) return refusalMessage(t, issue);
    return err instanceof ApiError ? err.envelope.error.message : t('tester.failed');
  };

  const run = async (): Promise<void> => {
    setError(null);
    const noList = list.trim() === '';
    const badBaseUrl = mode === 'live' && !isStorefrontAddress(baseUrl.trim());
    setListError(noList ? t('tester.empty') : null);
    setBaseUrlError(badBaseUrl ? t('tester.baseUrlInvalid') : null);
    if (noList || badBaseUrl) return;
    setBusy(true);
    try {
      if (mode === 'simulate') {
        following.current = null;
        setLiveRun(null);
        setLiveRows([]);
        setSimulated(await simulateTest({ channelId, csv: list }));
      } else {
        const started = await startLiveTest({ channelId, baseUrl: baseUrl.trim(), csv: list });
        // A refused start leaves the last report on screen.
        setSimulated(null);
        following.current = started.id;
        setLiveRows([]);
        setLiveRun(started);
      }
    } catch (err) {
      setError(describe(err));
    } finally {
      setBusy(false);
    }
  };

  const cancel = async (): Promise<void> => {
    if (liveRun === null) return;
    try {
      const cancelled = await cancelTestRun(liveRun.id);
      following.current = null;
      setLiveRun(cancelled);
    } catch (err) {
      setError(describe(err));
    }
  };

  const onFile = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    if (file === undefined) return;
    setList(await readFile(file));
    setListError(null);
  };

  const rows: ReportRow[] = simulated !== null ? simulated.rows.map(fromSimulated) : liveRows.map(fromLive);
  // Rows with no expected address, and those only some buyers may follow: neither passed nor failed.
  const uncompared = liveRun?.status === 'completed' ? liveRun.total - liveRun.passed - liveRun.failed - liveRun.errored : 0;
  const liveGoing = liveRun !== null && !FINISHED.has(liveRun.status);

  return (
    <>
      <PageHeader title={t('pages.tester.title')} />
      <SectionTabs />
      <Card>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">{t('tester.description')}</p>
          <FormField label={t('tester.field.channel')}>
            <Select value={channelId} disabled={busy} onChange={(e) => setChannelId(e.target.value)}>
              {channels.map((channel) => (
                <option key={channel.salesChannelId} value={channel.salesChannelId}>
                  {adminName(channel.name, channel.code)}
                </option>
              ))}
            </Select>
          </FormField>
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">{t('tester.field.mode')}</legend>
            <div className="flex flex-wrap gap-4">
              <Label className="flex items-center gap-2 font-normal max-lg:min-h-11">
                <input type="radio" name="tester-mode" value="simulate" checked={mode === 'simulate'} onChange={() => setMode('simulate')} />
                {t('tester.mode.simulate')}
              </Label>
              <Label className="flex items-center gap-2 font-normal max-lg:min-h-11">
                <input type="radio" name="tester-mode" value="live" checked={mode === 'live'} disabled={!canWrite} onChange={() => setMode('live')} />
                {t('tester.mode.live')}
              </Label>
            </div>
            <p className="text-xs text-muted-foreground">
              {!canWrite ? t('tester.mode.liveNeedsWrite') : mode === 'simulate' ? t('tester.mode.simulateHint') : t('tester.mode.liveHint')}
            </p>
          </fieldset>
          {mode === 'live' ? (
            <FormField label={t('tester.field.baseUrl')} hint={t('tester.hint.baseUrl')} error={baseUrlError ?? undefined}>
              <Input
                type="url"
                value={baseUrl}
                disabled={busy}
                placeholder="https://"
                onChange={(e) => {
                  setBaseUrl(e.target.value);
                  setBaseUrlError(null);
                }}
              />
            </FormField>
          ) : null}
          <FormField label={t('tester.field.addresses')} hint={t('tester.hint.addresses')} error={listError ?? undefined}>
            <Textarea
              rows={8}
              className="font-mono text-xs"
              value={list}
              disabled={busy}
              onChange={(e) => {
                setList(e.target.value);
                setListError(null);
              }}
            />
          </FormField>
          <div className="flex flex-wrap items-center gap-2">
            <Label className="text-sm font-normal" htmlFor="url-redirects-tester-file">
              {t('tester.upload')}
            </Label>
            <input
              id="url-redirects-tester-file"
              type="file"
              accept=".csv,.txt,text/csv,text/plain"
              className="text-sm"
              disabled={busy}
              onChange={(e) => void onFile(e)}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={busy || channelId === '' || liveGoing} onClick={() => void run()}>
              <Play size={14} aria-hidden="true" />
              {t('tester.run')}
            </Button>
            {liveGoing ? (
              <Button type="button" variant="outline" onClick={() => void cancel()}>
                <Square size={14} aria-hidden="true" />
                {t('tester.cancel')}
              </Button>
            ) : null}
          </div>
          {error !== null ? (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
        </CardContent>
      </Card>

      <div aria-live="polite" className="mt-4 space-y-2">
        {simulated !== null ? (
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm">{t('tester.summary', { ...simulated.counts })}</p>
            <Button type="button" variant="outline" size="sm" onClick={() => downloadText('redirect-test.csv', simulateCsv(simulated.rows))}>
              <Download size={14} aria-hidden="true" />
              {t('tester.download')}
            </Button>
          </div>
        ) : null}
        {liveRun !== null ? (
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={liveRun.status === 'completed' ? 'default' : 'secondary'}>{testRunStatusLabels.label(t, liveRun.status)}</Badge>
            <p className="text-sm">
              {t('tester.liveSummary', {
                total: liveRun.total,
                passed: liveRun.passed,
                failed: liveRun.failed,
                errored: liveRun.errored,
              })}
              {uncompared > 0 ? ` ${t('tester.liveUncompared', { count: uncompared })}` : null}
            </p>
            {FINISHED.has(liveRun.status) ? (
              <Button asChild variant="outline" size="sm">
                <a href={`${apiBaseUrl.replace(/\/+$/, '')}${testRunResultsPath(liveRun.id)}`} download>
                  <Download size={14} aria-hidden="true" />
                  {t('tester.download')}
                </a>
              </Button>
            ) : null}
            {liveRows.length >= LIVE_ROWS_SHOWN ? <p className="w-full text-xs text-muted-foreground">{t('tester.partial', { shown: LIVE_ROWS_SHOWN })}</p> : null}
          </div>
        ) : null}
      </div>

      {rows.length > 0 ? (
        <Table aria-label={t('tester.report')} className="mt-2">
          <TableHeader>
            <TableRow>
              <TableHead className="text-right">{t('tester.column.row')}</TableHead>
              <TableHead>{t('tester.column.url')}</TableHead>
              <TableHead>{t('tester.column.expected')}</TableHead>
              <TableHead className="text-right">{t('tester.column.firstStatus')}</TableHead>
              <TableHead className="text-right">{t('tester.column.hops')}</TableHead>
              <TableHead>{t('tester.column.finalUrl')}</TableHead>
              <TableHead className="text-right">{t('tester.column.finalStatus')}</TableHead>
              <TableHead>{t('tester.column.outcome')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.rowNumber}>
                <TableCell className="text-right tabular-nums">{row.rowNumber}</TableCell>
                <TableCell className="break-all font-mono text-xs">{row.inputUrl}</TableCell>
                <TableCell className="break-all font-mono text-xs">{row.expectedUrl ?? ''}</TableCell>
                <TableCell className="text-right tabular-nums">{httpStatusText(row.firstStatus)}</TableCell>
                <TableCell className="text-right tabular-nums">{row.hops}</TableCell>
                <TableCell className="break-all font-mono text-xs">{row.finalUrl ?? ''}</TableCell>
                <TableCell className="text-right tabular-nums">{httpStatusText(row.finalStatus)}</TableCell>
                <TableCell>
                  <Badge variant={row.outcome === 'pass' ? 'default' : 'secondary'}>{testOutcomeLabels.label(t, row.outcome)}</Badge>
                  {row.errorCode !== null ? <span className="block text-xs text-muted-foreground">{testErrorLabels.label(t, row.errorCode)}</span> : null}
                  {row.formerKey !== null ? (
                    <span className="block text-xs text-muted-foreground">{t(row.formerKey.redirects ? 'tester.formerKey' : 'tester.formerKey.inactive', { entityType: entityTypeLabels.label(t, row.formerKey.entityType) })}</span>
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}
    </>
  );
}
