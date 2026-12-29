import { randomInt } from 'node:crypto';
import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ASSET_QR_CODE_ALPHABET,
  ASSET_QR_CODE_HEADER,
  ASSET_QR_CODE_LENGTH,
  ASSET_QR_CODE_PATH_PREFIX,
  ERROR_CODES,
  isAssetQrCodeShaped,
  isUuidShape,
  type AssetAccessCounts,
  type AssetDirectCountCoverage,
  type AssetQrCodeAddress,
  type AssetQrCodeCheckResult,
  type AssetQrCodeFormat,
  type AssetQrCodeState,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import type { SalesChannelResolutionPort } from '@endora-commerce/platform/kernel';
import { Asset } from '../entities/asset.entity.js';
import { AssetQrCode } from '../entities/asset-qr-code.entity.js';
import type { AssetAccessKind } from '../entities/asset-access-day.entity.js';
import { assetNotFound } from './asset-visibility.js';
import { qrPng, qrSvg } from './qr-image.js';
import { dayIn, daysEndingWith } from './reporting-time-zone.js';

export const ASSET_QR_CODE_CREATE_ACTION = 'asset.qr_code_create';

/** How long the check before a download waits for the shop's answer. */
export const QR_CHECK_TIMEOUT_MS = 5_000;
/** How long an address's check is remembered, so that asking again and again sends one request. */
export const QR_CHECK_MEMORY_MS = 60_000;
/** How many days the panel shows one by one. */
export const ACCESS_COUNT_DAYS = 30;

const USER_AGENT = 'EndoraCommerce-Assets/1.0 (+asset-qr-code-check)';

export interface AssetQrCodeServiceDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: Pick<CommandBus, 'run'>;
  /** The kernel's channel registry: the panel offers the domains a code can be printed with. */
  readonly channels: Pick<SalesChannelResolutionPort, 'listAll'>;
  /** The address links to a channel's shop start with, or `null` when none is configured. */
  readonly shopAddress: (channelId: string) => Promise<string | null>;
  readonly timeZone: () => Promise<string>;
  /** A public asset's current address as a page embeds it, with its version. */
  readonly currentUrl: (asset: Asset) => Promise<string>;
  /** Whether the public files of this server have an address of their own in front of the API. */
  readonly hasFrontAddress: () => Promise<boolean>;
  /** Injected so that no test opens a socket. */
  readonly fetchFn?: typeof fetch;
  readonly checkTimeoutMs?: number;
  readonly now?: () => Date;
}

/**
 * The shop's address without its path. A channel can be configured as `https://shop.example/pl`, and
 * the shop serves `/q/<code>` outside every language prefix.
 */
function originOf(address: string | null): string | null {
  return address !== null && URL.canParse(address) ? new URL(address).origin : null;
}

/** Twelve characters drawn from the system's random source. */
export function newQrCode(): string {
  let code = '';
  for (let i = 0; i < ASSET_QR_CODE_LENGTH; i += 1) {
    code += ASSET_QR_CODE_ALPHABET[randomInt(ASSET_QR_CODE_ALPHABET.length)];
  }
  return code;
}

/**
 * How much of the direct link's use reaches the platform (FR-014). The link is the permalink when
 * there is one, and it always passes through the API; the stable address of a file in a bucket, or
 * of one the platform only links to, does not.
 */
export function directCoverageOf(
  asset: Pick<Asset, 'storageBackend' | 'permalink'>,
  hasFrontAddress: boolean,
): AssetDirectCountCoverage {
  if (asset.storageBackend === 'local') return hasFrontAddress ? 'front_address' : 'all';
  if (!asset.permalink) return 'none';
  return 'permalink_only';
}

/**
 * The QR code of an asset (`specs/225-asset-qr-codes/`): making it, the addresses and images it is
 * printed with, where it leads when scanned, and what was counted.
 */
export class AssetQrCodeService {
  /** The last check of each address, kept for {@link QR_CHECK_MEMORY_MS}. */
  readonly #checks = new Map<string, { readonly at: number; readonly result: Promise<AssetQrCodeCheckResult> }>();

  constructor(private readonly deps: AssetQrCodeServiceDeps) {}

  async state(assetId: string): Promise<AssetQrCodeState> {
    const em = this.deps.emFactory().fork();
    await this.#asset(em, assetId);
    return this.#stateOf(await em.findOne(AssetQrCode, { assetId }));
  }

  /**
   * Makes the asset's code — Command `asset.qr_code_create`. Asked again it answers the same code
   * and records nothing. Only a public asset gets one: a private one would be printed dead.
   */
  async create(assetId: string): Promise<AssetQrCodeState> {
    const row = await this.deps.commandBus.run<AssetQrCode>({
      action: ASSET_QR_CODE_CREATE_ACTION,
      objectType: 'asset',
      objectId: assetId,
      run: async ({ em }) => {
        if (!isUuidShape(assetId)) throw assetNotFound(assetId);
        // The lock makes two requests at once end with one code.
        const asset = await em.findOne(Asset, { id: assetId }, { lockMode: LockMode.PESSIMISTIC_WRITE });
        if (!asset) throw assetNotFound(assetId);
        const existing = await em.findOne(AssetQrCode, { assetId });
        if (existing) return { result: existing, before: null, after: null, skipAudit: true };
        if (asset.deletedAt) throw new HttpError(410, ERROR_CODES.ASSET_GONE, 'Asset has been deleted.');
        if (asset.visibility !== 'public') {
          throw new HttpError(
            409,
            ERROR_CODES.ASSET_QR_CODE_NOT_PUBLIC,
            'A QR code can only be made for a public asset.',
          );
        }
        const created = em.create(AssetQrCode, {
          assetId,
          code: newQrCode(),
          createdAt: this.deps.now?.() ?? new Date(),
        });
        em.persist(created);
        await em.flush();
        return { result: created, before: { qrCode: null }, after: { qrCode: created.code } };
      },
    });
    return this.#stateOf(row);
  }

  /** The image of the code with one channel's domain, and the name to save it under. */
  async image(
    assetId: string,
    input: { channelId: string; format: AssetQrCodeFormat },
  ): Promise<{ body: string | Buffer; contentType: string; filename: string }> {
    const { code, url } = await this.#printed(assetId, input.channelId);
    return input.format === 'svg'
      ? { body: qrSvg(url), contentType: 'image/svg+xml', filename: `qr-${code}.svg` }
      : { body: qrPng(url), contentType: 'image/png', filename: `qr-${code}.png` };
  }

  /**
   * Opens the code's address once, as a scan would but without counting (`HEAD`), and says whether
   * our own answer came back. Only the channel's configured address is asked, no redirect is
   * followed, and nothing of the answer but its status and one header is read.
   * The result holds for a minute, so that nobody can make this server send requests in a loop.
   */
  async check(assetId: string, channelId: string): Promise<AssetQrCodeCheckResult> {
    const { code, url } = await this.#printed(assetId, channelId);
    const now = (this.deps.now?.() ?? new Date()).getTime();
    for (const [checked, { at }] of this.#checks) if (now - at >= QR_CHECK_MEMORY_MS) this.#checks.delete(checked);
    const held = this.#checks.get(url);
    if (held) return held.result;
    const result = this.#ask(code, url);
    this.#checks.set(url, { at: now, result });
    return result;
  }

  async #ask(code: string, url: string): Promise<AssetQrCodeCheckResult> {
    const fetchFn = this.deps.fetchFn ?? fetch;
    try {
      const response = await fetchFn(url, {
        method: 'HEAD',
        redirect: 'manual',
        credentials: 'omit',
        headers: { 'user-agent': USER_AGENT },
        signal: AbortSignal.timeout(this.deps.checkTimeoutMs ?? QR_CHECK_TIMEOUT_MS),
      });
      const mark = response.headers.get(ASSET_QR_CODE_HEADER);
      if (mark === null) return 'not_served';
      if (response.status === 302 && mark === code) return 'opens';
      // The shop serves codes, but could not ask this server about this one.
      return response.status >= 500 ? 'unreachable' : 'not_available';
    } catch {
      return 'unreachable';
    }
  }

  /**
   * Where a scanned code leads now, or `null` when it leads nowhere: no such code, or a file that
   * is private, deleted or kept at an address nobody can open. One answer for all of them (FR-005).
   */
  async resolve(code: string): Promise<{ assetId: string; url: string } | null> {
    if (!isAssetQrCodeShaped(code)) return null;
    const em = this.deps.emFactory().fork();
    const row = await em.findOne(AssetQrCode, { code });
    const asset = row ? await em.findOne(Asset, { id: row.assetId }) : null;
    if (!asset || asset.deletedAt || asset.visibility !== 'public') return null;
    const url = await this.deps.currentUrl(asset);
    return /^https?:\/\//i.test(url) ? { assetId: asset.id, url } : null;
  }

  /** What was counted for an asset: totals, and the last 30 days one by one. */
  async accessCounts(assetId: string): Promise<AssetAccessCounts> {
    const em = this.deps.emFactory().fork();
    const asset = await this.#asset(em, assetId);
    const timeZone = await this.deps.timeZone();
    const days = daysEndingWith(dayIn(timeZone, this.deps.now?.() ?? new Date()), ACCESS_COUNT_DAYS);
    const totals = await em.execute<Array<{ kind: AssetAccessKind; count: string; first: string }>>(
      `select "kind", sum("count")::text as "count", min("day")::text as "first"
         from "asset_access_days" where "asset_id" = ? group by "kind"`,
      [assetId],
    );
    const daily = await em.execute<Array<{ day: string; kind: AssetAccessKind; count: string }>>(
      `select "day"::text as "day", "kind", "count"::text as "count"
         from "asset_access_days" where "asset_id" = ? and "day" between ?::date and ?::date`,
      [assetId, days[0], days[days.length - 1]],
    );
    const totalOf = (kind: AssetAccessKind): number => Number(totals.find((row) => row.kind === kind)?.count ?? 0);
    const dayOf = (day: string, kind: AssetAccessKind): number =>
      Number(daily.find((row) => row.day === day && row.kind === kind)?.count ?? 0);
    return {
      timeZone,
      firstDay: totals.map((row) => row.first).sort()[0] ?? null,
      totals: { qr: totalOf('qr'), direct: totalOf('direct') },
      days: days.map((day) => ({ day, qr: dayOf(day, 'qr'), direct: dayOf(day, 'direct') })),
      directCoverage: directCoverageOf(asset, await this.deps.hasFrontAddress()),
    };
  }

  async #asset(em: EntityManager, assetId: string): Promise<Asset> {
    const asset = isUuidShape(assetId) ? await em.findOne(Asset, { id: assetId }) : null;
    if (!asset) throw assetNotFound(assetId);
    return asset;
  }

  async #stateOf(row: AssetQrCode | null): Promise<AssetQrCodeState> {
    return {
      code: row?.code ?? null,
      createdAt: row?.createdAt.toISOString() ?? null,
      addresses: await this.#addresses(row?.code ?? null),
    };
  }

  /** The active channels, the default one first, each with the address the code holds there. */
  async #addresses(code: string | null): Promise<AssetQrCodeAddress[]> {
    const channels = (await this.deps.channels.listAll())
      .filter((channel) => channel.active)
      .sort((a, b) => Number(b.systemDefault) - Number(a.systemDefault));
    return Promise.all(
      channels.map(async (channel) => {
        const shop = originOf(await this.deps.shopAddress(channel.id));
        return {
          channelId: channel.id,
          channelCode: channel.code,
          channelName: channel.name,
          systemDefault: channel.systemDefault,
          url: shop === null || code === null ? shop : `${shop}${ASSET_QR_CODE_PATH_PREFIX}${code}`,
        };
      }),
    );
  }

  /** The code and the address one channel prints it with, or the refusal that says what is missing. */
  async #printed(assetId: string, channelId: string): Promise<{ code: string; url: string }> {
    const { code, addresses } = await this.state(assetId);
    if (code === null) {
      throw new HttpError(404, ERROR_CODES.ASSET_QR_CODE_NOT_FOUND, 'This asset has no QR code yet.');
    }
    const url = addresses.find((address) => address.channelId === channelId)?.url ?? null;
    if (url === null) {
      throw new HttpError(
        409,
        ERROR_CODES.ASSET_QR_CODE_NO_SHOP_ADDRESS,
        'This sales channel has no shop address to print in a QR code.',
      );
    }
    return { code, url };
  }
}
