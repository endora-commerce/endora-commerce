import { backendBaseUrl } from '../env.mjs';

/**
 * Where a printed QR code leads (`specs/225-asset-qr-codes/`). The code holds an address of this
 * shop, `/q/<code>`, and the backend says at each scan which file it opens now.
 *
 * `ASSET_QR_CODE_*` of `@endora-commerce/contracts` spelled out, because that module would bring
 * `zod` into the middleware's bundle; `asset-codes.test.ts` holds the two together.
 */
export const ASSET_CODE_SEGMENT = '/q';
export const ASSET_CODE_HEADER = 'x-endora-asset-code';
const CODE_RE = /^[2-9abcdefghjkmnpqrstvwxyz]{12}$/;

/** The route of the backend the code is appended to. */
export const ASSET_CODE_RESOLVE_PATH = '/api/v1/storefront/asset-codes/';
/** How long a scan waits for the backend before it is told to try again. */
export const ASSET_CODE_TIMEOUT_MS = 5_000;

/** Whether `path`, without a trailing slash, belongs to printed codes. */
export function isAssetCodePath(path: string): boolean {
  return path === ASSET_CODE_SEGMENT || path.startsWith(`${ASSET_CODE_SEGMENT}/`);
}

/** The code `path` names, or `null`. Letters typed by hand in upper case are read as printed. */
export function assetCodeOf(path: string): string | null {
  const code = path.slice(ASSET_CODE_SEGMENT.length + 1).toLowerCase();
  return CODE_RE.test(code) ? code : null;
}

export type AssetCodeAnswer =
  | { readonly kind: 'file'; readonly url: string }
  /** The backend said so: no such code, or its file is private or deleted. */
  | { readonly kind: 'unavailable' }
  /** The backend did not say: the code may be good. */
  | { readonly kind: 'unknown' };

/**
 * Asks the backend. Never rejects. Only its own "no such asset" means the document is not
 * available; an outage, a refusal or a backend without the route says nothing about the code.
 */
export async function resolveAssetCode(
  code: string,
  options: { readonly count: boolean; readonly forwardedFor: string | null; readonly fetchFn?: typeof fetch },
): Promise<AssetCodeAnswer> {
  try {
    const response = await (options.fetchFn ?? fetch)(
      `${backendBaseUrl()}${ASSET_CODE_RESOLVE_PATH}${code}${options.count ? '' : '?count=0'}`,
      {
        headers: {
          accept: 'application/json',
          ...(options.forwardedFor ? { 'x-forwarded-for': options.forwardedFor } : {}),
        },
        cache: 'no-store',
        signal: AbortSignal.timeout(ASSET_CODE_TIMEOUT_MS),
      },
    );
    const body = (await response.json()) as { data?: { url?: unknown }; error?: { code?: unknown } } | null;
    if (response.status === 404 && body?.error?.code === 'ASSET_NOT_FOUND') return { kind: 'unavailable' };
    const url = body?.data?.url;
    return response.status === 200 && typeof url === 'string' && /^https?:\/\//i.test(url)
      ? { kind: 'file', url }
      : { kind: 'unknown' };
  } catch {
    return { kind: 'unknown' };
  }
}
