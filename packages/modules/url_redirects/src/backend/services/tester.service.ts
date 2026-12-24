import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  pickStorefrontAddress,
  URL_REDIRECT_TEST_ADDRESSES_MAX,
  urlRedirectTestRowsFromText,
  type CompiledRedirectMap,
  type UrlRedirectSimulateResponse,
  type UrlRedirectTestResult,
  type UrlRedirectTestRow,
  type UrlRedirectTestRun,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import type { SettingsReadPort } from '@endora-commerce/platform/kernel';
import { makeCancelTestRunCommand, makeCreateTestRunCommand, testRunShape } from '../commands/test-run.commands.js';
import { UrlRedirectTestResult as UrlRedirectTestResultEntity } from '../entities/url-redirect-test-result.entity.js';
import { UrlRedirectTestRun as UrlRedirectTestRunEntity } from '../entities/url-redirect-test-run.entity.js';
import type { TestRunContext, TestRunJobData, TestRunRecord } from '../workers/test-run.worker.js';
import { testResultsCsv } from '../workers/test-run.worker.js';
import type { AdminNameReader } from './admin-names.js';
import { URL_REDIRECT_SETTING_CODES } from './host-list-validator.js';
import { refusalError } from './issues.js';
import { ownOriginOf, parseAllowedHosts, resolveTesterBase, type TesterOrigins } from './tester-http.js';
import { readOutcome } from './test-run-store.js';
import { simulateRows, type SimulateChannel } from './tester-simulate.js';

/**
 * The redirect tester (`specs/213-url-redirects/` T101, T104, T105; User Story 7;
 * `contracts/admin-api.md` §4; research R-9).
 *
 * - **Simulate** is a read: the rows evaluated against the channel's compiled public map and lazy
 *   set, answered inline. It runs no Command, writes no row and sends no request.
 * - **Live** checks the base address (the channel's own storefront origin, or an allowed host
 *   whose every address passes the platform's outbound check), runs
 *   `url_redirect.test_run.create`, and hands the rows to the run's worker. The run is carried out
 *   by `executeTestRun` (`workers/test-run.worker.ts`).
 * - The list, one run with a page of its rows, its results file, and the cancel.
 */

const STOREFRONT_URL_SETTING_CODE = 'sales_channels.storefront_url';
const STOREFRONT_BASE_URL_ENV = 'STOREFRONT_BASE_URL';
/** Runs the list answers, newest first. */
const RUN_LIST_LIMIT = 50;

export interface TesterChannel extends SimulateChannel {
  readonly active: boolean;
  readonly anonymousAccess: boolean;
}

/** Per `addressClassKey(language, logical path)`, the entity type of a former key its owner keeps on the channel. */
export type TesterFormerKeys = (
  channelId: string,
  items: ReadonlyArray<{ readonly languageCode: string; readonly logicalPath: string }>,
) => Promise<ReadonlyMap<string, string>>;

export interface TesterServiceDeps {
  readonly channels: () => Promise<readonly TesterChannel[]>;
  readonly maps: {
    publicMap(channelId: string): Promise<CompiledRedirectMap>;
    lazySet(channelId: string): Promise<CompiledRedirectMap>;
  };
  readonly formerKeys: TesterFormerKeys;
  readonly commandBus: Pick<CommandBus, 'run'>;
  readonly emFactory: () => EntityManager;
  /** Hands a committed run to its worker. */
  readonly dispatch: (job: TestRunJobData) => Promise<void>;
  readonly settings: Pick<SettingsReadPort, 'getMany'>;
  /** The platform's outbound check of an allowed host's every address. */
  readonly check: (origin: string) => Promise<{ readonly ok: boolean }>;
  /** `STOREFRONT_BASE_URL`, read per call. Default: the process environment. */
  readonly env?: () => string | undefined;
  /** Administrator names by id, read after the read or after the Command commits (213 T160). */
  readonly adminNames: AdminNameReader;
}

function text(value: { ok: true; value: unknown } | { ok: false } | undefined): string | undefined {
  return value !== undefined && value.ok && typeof value.value === 'string' ? value.value : undefined;
}

export class TesterService {
  constructor(private readonly deps: TesterServiceDeps) {}

  /** The runs with their authors' names, one name read for all of them (213 T160). Never inside a Command. */
  private async named(runs: readonly Omit<UrlRedirectTestRun, 'createdByName'>[]): Promise<UrlRedirectTestRun[]> {
    if (runs.length === 0) return [];
    const names = await this.deps.adminNames(runs.map((run) => run.createdByAdminUserId));
    return runs.map((run) => ({ ...run, createdByName: names.get(run.createdByAdminUserId) ?? null }));
  }

  private async namedOne(run: Omit<UrlRedirectTestRun, 'createdByName'>): Promise<UrlRedirectTestRun> {
    const [named] = await this.named([run]);
    return named as UrlRedirectTestRun;
  }

  private async channel(channelId: string): Promise<TesterChannel> {
    const channel = (await this.deps.channels()).find((c) => c.id === channelId);
    if (channel === undefined) throw refusalError({ code: 'UNKNOWN_SALES_CHANNEL', details: { channelId } });
    return channel;
  }

  private rows(input: { rows?: readonly UrlRedirectTestRow[] | undefined; csv?: string | undefined }): UrlRedirectTestRow[] {
    const rows = input.rows !== undefined ? [...input.rows] : urlRedirectTestRowsFromText(input.csv ?? '');
    if (rows.length > URL_REDIRECT_TEST_ADDRESSES_MAX) {
      throw refusalError({ code: 'URL_REDIRECT_TEST_LIMIT_REACHED', details: { limit: 'addresses', max: URL_REDIRECT_TEST_ADDRESSES_MAX } });
    }
    return rows;
  }

  /** The rows evaluated against the compiled maps; nothing is written and nothing is requested. */
  async simulate(input: { channelId: string; rows?: readonly UrlRedirectTestRow[] | undefined; csv?: string | undefined }): Promise<UrlRedirectSimulateResponse['data']> {
    const rows = this.rows(input);
    const channel = await this.channel(input.channelId);
    const [publicMap, lazySet] = await Promise.all([this.deps.maps.publicMap(channel.id), this.deps.maps.lazySet(channel.id)]);
    return simulateRows({ channel, publicMap, lazySet, rows, formerKeys: (items) => this.deps.formerKeys(channel.id, items) });
  }

  /** Where a run on this channel may send requests, read now: the own origin and the allowed hosts. */
  async origins(channelId: string): Promise<TesterOrigins> {
    const [own, global] = await Promise.all([
      this.deps.settings.getMany([STOREFRONT_URL_SETTING_CODE], channelId),
      this.deps.settings.getMany([URL_REDIRECT_SETTING_CODES.TESTER_ALLOWED_HOSTS], null),
    ]);
    const address = pickStorefrontAddress({
      setting: text(own.get(STOREFRONT_URL_SETTING_CODE)),
      env: (this.deps.env ?? (() => process.env[STOREFRONT_BASE_URL_ENV]))(),
    });
    return {
      ownOrigin: ownOriginOf(address),
      allowedHosts: parseAllowedHosts(text(global.get(URL_REDIRECT_SETTING_CODES.TESTER_ALLOWED_HOSTS)) ?? ''),
    };
  }

  /** Starts a live run: `202` with the run, which its worker then carries out. */
  async startLive(input: { channelId: string; baseUrl: string; rows?: readonly UrlRedirectTestRow[] | undefined; csv?: string | undefined; adminUserId: string }): Promise<UrlRedirectTestRun> {
    const rows = this.rows(input);
    const channel = await this.channel(input.channelId);
    const base = await resolveTesterBase(input.baseUrl, await this.origins(channel.id), this.deps.check);
    const runId = randomUUID();
    const run = await this.deps.commandBus.run(
      makeCreateTestRunCommand({ runId, salesChannelId: channel.id, baseUrl: base.origin, baseKind: base.kind, total: rows.length, adminUserId: input.adminUserId }),
    );
    await this.deps.dispatch({ runId, rows });
    return this.namedOne(run);
  }

  /** What a run needs beyond its rows, read when it starts. */
  async runContext(run: TestRunRecord, rows: readonly UrlRedirectTestRow[]): Promise<TestRunContext> {
    const channel = await this.channel(run.salesChannelId);
    const [publicMap, lazySet, origins, auth] = await Promise.all([
      this.deps.maps.publicMap(channel.id),
      this.deps.maps.lazySet(channel.id),
      this.origins(channel.id),
      this.deps.settings.getMany([URL_REDIRECT_SETTING_CODES.TESTER_BASIC_AUTH], null),
    ]);
    // A row the lazy tier answers is not requested: a live run sees what an anonymous visitor sees.
    const simulated = await simulateRows({ channel, publicMap, lazySet, rows, formerKeys: async () => new Map() });
    const restricted = new Set<number>();
    simulated.rows.forEach((row, index) => {
      if (row.tier === 'lazy') restricted.add(index);
    });
    const basicAuth = text(auth.get(URL_REDIRECT_SETTING_CODES.TESTER_BASIC_AUTH)) ?? '';
    return { origins, basicAuth: basicAuth.trim() === '' ? null : basicAuth, caseSensitive: publicMap.caseSensitive, restricted };
  }

  /** The newest runs. */
  async list(): Promise<UrlRedirectTestRun[]> {
    const runs = await this.deps.emFactory().find(UrlRedirectTestRunEntity, {}, { orderBy: { createdAt: 'desc', id: 'desc' }, limit: RUN_LIST_LIMIT });
    return this.named(runs.map(testRunShape));
  }

  private async run(runId: string): Promise<UrlRedirectTestRunEntity> {
    const run = await this.deps.emFactory().findOne(UrlRedirectTestRunEntity, { id: runId });
    if (run === null) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'This test run does not exist.', { runId });
    return run;
  }

  private async results(runId: string, offset: number, limit: number | undefined): Promise<UrlRedirectTestResult[]> {
    const rows = await this.deps.emFactory().find(
      UrlRedirectTestResultEntity,
      { runId },
      { orderBy: { rowNumber: 'asc' }, offset, ...(limit === undefined ? {} : { limit }) },
    );
    // The ORM may hydrate a null column as `undefined`; the answer says `null`.
    return rows.map((row) => ({
      rowNumber: row.rowNumber,
      inputUrl: row.inputUrl,
      expectedUrl: row.expectedUrl ?? null,
      firstStatus: row.firstStatus ?? null,
      hops: row.hops,
      finalUrl: row.finalUrl ?? null,
      finalStatus: row.finalStatus ?? null,
      outcome: readOutcome({ outcome: row.outcome, expectedUrl: row.expectedUrl ?? null, hops: row.hops }),
      errorCode: row.errorCode ?? null,
      chain: row.chain,
    }));
  }

  /** A run and a page of its rows. */
  async get(runId: string, page: { offset: number; limit: number }): Promise<{ run: UrlRedirectTestRun; results: UrlRedirectTestResult[]; nextOffset: number | null }> {
    const run = await this.run(runId);
    // One row more than the page tells whether another page follows.
    const rows = await this.results(runId, page.offset, page.limit + 1);
    const more = rows.length > page.limit;
    return { run: await this.namedOne(testRunShape(run)), results: more ? rows.slice(0, page.limit) : rows, nextOffset: more ? page.offset + page.limit : null };
  }

  /** The run's results file. */
  async resultsCsv(runId: string): Promise<string> {
    await this.run(runId);
    return testResultsCsv(await this.results(runId, 0, undefined));
  }

  async cancel(runId: string): Promise<UrlRedirectTestRun> {
    return this.namedOne(await this.deps.commandBus.run(makeCancelTestRunCommand({ runId })));
  }
}

