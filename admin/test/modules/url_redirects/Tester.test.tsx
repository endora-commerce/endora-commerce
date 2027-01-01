import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { UrlRedirectChannelStatus, UrlRedirectSimulateResponse, UrlRedirectTestResult, UrlRedirectTestRun } from '@endora-commerce/contracts';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, withSession } from '../../helpers/render-with-session';
import { setMobileViewport } from '../../setup';

/**
 * `specs/213-url-redirects/` T106 (User Story 7; `contracts/admin-api.md` §4) — the Tester screen
 * at `/url-redirects/tester`: a list pasted or read from a file, checked against the rules
 * (Simulate, the read permission) or against a storefront (Live, the write permission). A
 * simulate's report is answered inline and downloaded as a CSV built here through `csvCell`; a
 * live run is followed until it ends, can be cancelled, and its file is the server's
 * `results.csv`. A refusal says why in the module's words. The bundle is empty, so every string
 * renders as its `url_redirects.<key>` placeholder.
 */

const MODULE = 'url_redirects';
const k = (key: string): string => `${MODULE}.${key}`;

const CHANNEL = '00000000-0000-4000-8000-0000000001c1';
const RUN = '00000000-0000-4000-8000-0000000001d1';

const CHANNELS = [
  {
    salesChannelId: CHANNEL,
    code: 'retail',
    name: { en: 'Retail shop', pl: 'Sklep detaliczny' },
    active: true,
    anonymousAccess: true,
    revision: 1,
    compiledAt: '2026-12-18T09:30:00.000Z',
    failedSince: null,
    ruleCount: 1,
    exactCount: 1,
    patternCount: 0,
    prefixCount: 0,
    byteSize: 100,
    warnings: [],
    truncatedWarnings: 0,
    limits: { rules: { used: 1, max: 100000 }, patterns: { used: 0, max: 1000 } },
  },
] as unknown as UrlRedirectChannelStatus[];

const SIMULATED: UrlRedirectSimulateResponse['data'] = {
  channelId: CHANNEL,
  rows: [
    {
      rowNumber: 1,
      inputUrl: '/old',
      expectedUrl: '/new',
      tier: 'public',
      firstStatus: 301,
      hops: 1,
      finalUrl: '/new',
      finalStatus: null,
      outcome: 'pass',
      chain: [{ url: '/old', status: 301, ruleId: '00000000-0000-4000-8000-0000000001e1' }],
      formerKey: null,
    },
    {
      rowNumber: 2,
      inputUrl: '=cmd()',
      expectedUrl: null,
      tier: 'none',
      firstStatus: null,
      hops: 0,
      finalUrl: '=cmd()',
      finalStatus: null,
      outcome: 'not_an_address',
      chain: [],
      formerKey: { entityType: 'product', redirects: false },
    },
    {
      rowNumber: 3,
      inputUrl: '/l1',
      expectedUrl: null,
      tier: 'public',
      firstStatus: 301,
      hops: 2,
      finalUrl: '/l1',
      finalStatus: null,
      outcome: 'loop',
      chain: [],
      formerKey: null,
    },
  ],
  counts: { total: 3, passed: 1, failed: 0, redirected: 0, gone: 0, noRule: 0, notAddresses: 1, restricted: 0, loops: 1 },
};

function run(status: UrlRedirectTestRun['status'], passed: number): UrlRedirectTestRun {
  return {
    id: RUN,
    salesChannelId: CHANNEL,
    baseUrl: 'https://staging.example.com',
    baseKind: 'own_origin',
    status,
    total: 2,
    passed,
    failed: 0,
    errored: 0,
    createdByAdminUserId: '00000000-0000-4000-8000-0000000001f1',
    createdByName: null,
    createdAt: '2026-12-19T10:00:00.000Z',
    finishedAt: status === 'completed' ? '2026-12-19T10:00:05.000Z' : null,
    expiresAt: '2027-01-02T10:00:00.000Z',
  };
}

const LIVE_ROW: UrlRedirectTestResult = {
  rowNumber: 1,
  inputUrl: '/old',
  expectedUrl: null,
  firstStatus: 301,
  hops: 1,
  finalUrl: 'https://staging.example.com/new',
  finalStatus: 200,
  outcome: 'pass',
  errorCode: null,
  chain: [
    { url: 'https://staging.example.com/old', status: 301 },
    { url: 'https://staging.example.com/new', status: 200 },
  ],
};

const state = vi.hoisted(() => ({
  calls: [] as Array<{ method: string; url: string; body?: unknown }>,
  runs: [] as unknown[],
  refuse: null as null | { status: number; code: string },
}));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: async (url: string) => {
        state.calls.push({ method: 'GET', url });
        if (url === '/api/v1/admin/url-redirects/channels') return { data: CHANNELS };
        if (url.startsWith(`/api/v1/admin/url-redirects/test-runs/${RUN}`)) {
          const next = state.runs.length > 1 ? state.runs.shift() : state.runs[0];
          return { data: next };
        }
        return { data: null };
      },
      post: async (url: string, body?: unknown) => {
        state.calls.push({ method: 'POST', url, body });
        if (state.refuse !== null) {
          const r = state.refuse;
          state.refuse = null;
          throw new actual.ApiError(r.status, { error: { code: r.code, message: 'Refused.' } } as never);
        }
        if (url.endsWith('/test-runs/simulate')) return { data: SIMULATED };
        if (url.endsWith('/test-runs/live')) return { data: run('queued', 0) };
        if (url.endsWith(`/test-runs/${RUN}/cancel`)) return { data: run('cancelled', 0) };
        return { data: null };
      },
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const { Tester, simulateCsv } = await import('../../../../packages/modules/url_redirects/src/admin/pages/Tester');

function render(permissions: string[] = ['url_redirects:read', 'url_redirects:write']) {
  return renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/url-redirects/tester']}>
        <Tester />
      </MemoryRouter>,
      { session: adminSession({ permissions }) },
    ),
    {},
  );
}

async function enterList(text: string): Promise<void> {
  const area = await screen.findByLabelText(k('tester.field.addresses'));
  fireEvent.change(area, { target: { value: text } });
  await runReady();
}

/** The run waits for the channels: until they are read, its button is disabled. */
async function runReady(): Promise<HTMLElement> {
  const button = await screen.findByRole('button', { name: k('tester.run') });
  await waitFor(() => expect(button).toBeEnabled());
  return button;
}

describe('Tester (T106)', () => {
  beforeEach(() => {
    setMobileViewport(false);
    state.calls.length = 0;
    state.runs = [];
    state.refuse = null;
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('simulates a pasted list against the channel’s rules and shows the per-row report', async () => {
    render();
    expect(await screen.findByRole('option', { name: 'Retail shop' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: k('tester.mode.simulate') })).toBeChecked();
    await enterList('url,expected\n/old,/new\n');
    fireEvent.click(screen.getByRole('button', { name: k('tester.run') }));
    await waitFor(() =>
      expect(state.calls.filter((c) => c.method === 'POST')).toEqual([
        { method: 'POST', url: '/api/v1/admin/url-redirects/test-runs/simulate', body: { channelId: CHANNEL, csv: 'url,expected\n/old,/new\n' } },
      ]),
    );
    const table = await screen.findByRole('table', { name: k('tester.report') });
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(4);
    expect(within(rows[1]!).getByText('/old')).toBeInTheDocument();
    expect(within(rows[1]!).getByText(k('tester.outcome.pass'))).toBeInTheDocument();
    expect(within(rows[2]!).getByText(k('tester.formerKey.inactive'))).toBeInTheDocument();
    expect(within(rows[2]!).getByText(k('tester.outcome.not_an_address'))).toBeInTheDocument();
    expect(within(rows[3]!).getByText(k('tester.outcome.loop'))).toBeInTheDocument();
    expect(screen.getByText(k('tester.summary'))).toBeInTheDocument();
  });

  it('says at the field that a live test needs the storefront address, and keeps the last report', async () => {
    render();
    expect(await screen.findByRole('option', { name: 'Retail shop' })).toBeInTheDocument();
    await enterList('/old\n');
    fireEvent.click(screen.getByRole('button', { name: k('tester.run') }));
    await screen.findByRole('table', { name: k('tester.report') });
    state.calls.length = 0;
    fireEvent.click(screen.getByRole('radio', { name: k('tester.mode.live') }));
    const address = screen.getByLabelText(k('tester.field.baseUrl'));
    for (const value of ['', 'staging.example.com']) {
      fireEvent.change(address, { target: { value } });
      fireEvent.click(screen.getByRole('button', { name: k('tester.run') }));
      expect(address).toHaveAccessibleDescription(new RegExp(k('tester.baseUrlInvalid')));
    }
    expect(state.calls).toEqual([]);
    // Refused by the server: the report stays too.
    fireEvent.change(address, { target: { value: 'https://staging.example.com' } });
    state.refuse = { status: 422, code: 'URL_REDIRECT_TEST_TARGET_FORBIDDEN' };
    fireEvent.click(screen.getByRole('button', { name: k('tester.run') }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('table', { name: k('tester.report') })).toBeInTheDocument();
  });

  it('reads the list from a file', async () => {
    render();
    const input = (await screen.findByLabelText(k('tester.upload'))) as HTMLInputElement;
    const file = new File(['/from-file\n'], 'list.csv', { type: 'text/csv' });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect((screen.getByLabelText(k('tester.field.addresses')) as HTMLTextAreaElement).value).toBe('/from-file\n'));
  });

  it('builds the simulate file through csvCell, so no cell starts a formula', async () => {
    const csv = simulateCsv(SIMULATED.rows);
    const lines = csv.trimEnd().split('\n');
    expect(lines[0]).toBe('\uFEFFrow,url,expected,first_status,hops,final_url,final_status,outcome,error,chain');
    expect(lines[1]).toBe('1,/old,/new,301,1,/new,,pass,,/old 301');
    expect(lines[2]!.startsWith("2,'=cmd(),,,0,'=cmd(),,not_an_address,,")).toBe(true);

    const created: Blob[] = [];
    const createObjectURL = vi.fn((blob: Blob) => {
      created.push(blob);
      return 'blob:tester';
    });
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() });
    render();
    await enterList('/old\n');
    fireEvent.click(await screen.findByRole('button', { name: k('tester.run') }));
    fireEvent.click(await screen.findByRole('button', { name: k('tester.download') }));
    expect(created).toHaveLength(1);
    // The bytes start with one UTF-8 byte order mark (issue #3046); `text()` would drop it.
    expect(new TextDecoder('utf-8', { ignoreBOM: true }).decode(await created[0]!.arrayBuffer())).toBe(csv);
  });

  it('runs live against a storefront, follows the run until it ends, and links its results file', async () => {
    // The detail answers `{ run, results, nextOffset }`: running at the first poll, then completed.
    state.runs = [
      { run: run('running', 1), results: [], nextOffset: null },
      { run: run('completed', 2), results: [LIVE_ROW], nextOffset: null },
    ];
    render();
    fireEvent.click(await screen.findByRole('radio', { name: k('tester.mode.live') }));
    fireEvent.change(screen.getByLabelText(k('tester.field.baseUrl')), { target: { value: 'https://staging.example.com' } });
    await enterList('/old\n/other\n');
    fireEvent.click(screen.getByRole('button', { name: k('tester.run') }));
    await waitFor(() =>
      expect(state.calls.filter((c) => c.method === 'POST')).toEqual([
        {
          method: 'POST',
          url: '/api/v1/admin/url-redirects/test-runs/live',
          body: { channelId: CHANNEL, baseUrl: 'https://staging.example.com', csv: '/old\n/other\n' },
        },
      ]),
    );
    expect(await screen.findByText(k('tester.status.completed'), {}, { timeout: 4000 })).toBeInTheDocument();
    const table = screen.getByRole('table', { name: k('tester.report') });
    expect(within(table).getByText('https://staging.example.com/new')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: k('tester.download') })).toHaveAttribute(
      'href',
      expect.stringContaining(`/api/v1/admin/url-redirects/test-runs/${RUN}/results.csv`),
    );
  });

  it('cancels a live run that is still going', async () => {
    state.runs = [{ run: run('running', 0), results: [], nextOffset: null }];
    render();
    fireEvent.click(await screen.findByRole('radio', { name: k('tester.mode.live') }));
    fireEvent.change(screen.getByLabelText(k('tester.field.baseUrl')), { target: { value: 'https://staging.example.com' } });
    await enterList('/old\n');
    fireEvent.click(screen.getByRole('button', { name: k('tester.run') }));
    fireEvent.click(await screen.findByRole('button', { name: k('tester.cancel') }));
    await waitFor(() => expect(state.calls).toContainEqual({ method: 'POST', url: `/api/v1/admin/url-redirects/test-runs/${RUN}/cancel`, body: {} }));
    expect(await screen.findByText(k('tester.status.cancelled'))).toBeInTheDocument();
  });

  it('says why a live run was refused, in the module’s words', async () => {
    state.refuse = { status: 422, code: 'URL_REDIRECT_TEST_HOST_NOT_ALLOWED' };
    render();
    fireEvent.click(await screen.findByRole('radio', { name: k('tester.mode.live') }));
    fireEvent.change(screen.getByLabelText(k('tester.field.baseUrl')), { target: { value: 'https://elsewhere.example' } });
    await enterList('/old\n');
    fireEvent.click(screen.getByRole('button', { name: k('tester.run') }));
    expect(await screen.findByText(k('errors.URL_REDIRECT_TEST_HOST_NOT_ALLOWED'))).toBeInTheDocument();
  });

  it('offers only the simulation to an operator who may only read', async () => {
    render(['url_redirects:read']);
    expect(await screen.findByRole('radio', { name: k('tester.mode.live') })).toBeDisabled();
    expect(screen.getByText(k('tester.mode.liveNeedsWrite'))).toBeInTheDocument();
  });

  it('asks for at least one address before running', async () => {
    render();
    fireEvent.click(await runReady());
    expect(await screen.findByText(k('tester.empty'))).toBeInTheDocument();
    expect(state.calls.filter((c) => c.method === 'POST')).toEqual([]);
  });
});
