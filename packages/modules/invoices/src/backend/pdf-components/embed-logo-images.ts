import { UUID_SHAPE_PATTERN } from '@endora-commerce/contracts';

/**
 * Pre-resolve InvoiceLogo images to data URIs before pdfmake runs.
 *
 * pdfmake fetches `image: <http url>` over the network. When the admin embeds a
 * library asset, `resolveData` bakes an absolute API URL
 * (`http://localhost:3001/assets/file/<id>`). Fetching that URL from inside the
 * same Node process that is still serving the preview request deadlocks or
 * 403s (private assets), which surfaces as INTERNAL on Preview PDF.
 *
 * Loading bytes via the Assets Library storage adapter and inlining
 * `data:image/…;base64,…` avoids the self-HTTP path. Unsupported formats (SVG,
 * WebP, …) are omitted so the PDF still renders.
 *
 * **A logo is an assets-library image and nothing else.** A `src` that is a web
 * address outside the library is never fetched — not here, and not by pdfmake,
 * which `logoSection` hands only a `data:` URI — so the block prints no logo.
 * That is the URL policy `document_templates` states for every document
 * (`embed-asset-images.ts`), and `document_templates` refuses such a `src` when
 * a template is saved; a template stored before that refusal still renders,
 * without its logo, until the operator picks the image from the library.
 */

/**
 * `Uint8Array` rather than `Buffer` since `specs/110-instance-repository/`
 * T118c: the bytes arrive from `assetReadPort.openAssetBytes`, and
 * `@endora-commerce/contracts` cannot name the `Buffer` global (it is compiled
 * by `@endora-commerce/admin-kit` with `types: ["vite/client"]`). A `Buffer`
 * still satisfies it, which is why this file's own tests are unchanged.
 */
export type LoadedAssetImage = { bytes: Uint8Array; mimeType: string };

export type LoadAssetImage = (assetId: string) => Promise<LoadedAssetImage | null>;

const ASSET_FILE_RE = new RegExp(`/assets/file/(${UUID_SHAPE_PATTERN})`);

/** pdfmake reliably embeds JPEG/PNG; other types are skipped. */
const PDFMAKE_IMAGE_MIME = new Set(['image/jpeg', 'image/jpg', 'image/png']);

function normalizeMime(mime: string): string {
  const m = mime.toLowerCase().split(';')[0]?.trim() ?? '';
  return m === 'image/jpg' ? 'image/jpeg' : m;
}

export function toImageDataUri(bytes: Uint8Array, mimeType: string): string | null {
  const mime = normalizeMime(mimeType);
  if (!PDFMAKE_IMAGE_MIME.has(mime)) return null;
  return `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`;
}

export function extractAssetIdFromUrl(url: string): string | null {
  const m = ASSET_FILE_RE.exec(url);
  return m?.[1] ?? null;
}

async function resolveLogoSrc(
  props: Record<string, unknown>,
  loadAssetImage: LoadAssetImage | undefined,
): Promise<string> {
  const existing = typeof props['src'] === 'string' ? props['src'].trim() : '';
  if (/^data:image\/(png|jpe?g);base64,/i.test(existing)) return existing;

  const assetIdRaw = typeof props['assetId'] === 'string' ? props['assetId'].trim() : '';
  const fromSrc = existing ? extractAssetIdFromUrl(existing) : null;
  const assetId = assetIdRaw || fromSrc || '';

  if (assetId && loadAssetImage) {
    const loaded = await loadAssetImage(assetId);
    if (loaded) {
      const dataUri = toImageDataUri(loaded.bytes, loaded.mimeType);
      if (dataUri) return dataUri;
    }
    return '';
  }

  // A web address — the library's own without a loader, or anybody else's — is
  // never fetched and never handed to pdfmake: the block prints no logo.
  return '';
}

interface PuckNode {
  type?: string;
  props?: Record<string, unknown>;
}

/**
 * Returns a shallow-cloned tree with InvoiceLogo `src` replaced by data URIs
 * (or cleared when the image cannot be embedded).
 */
export async function embedInvoiceLogoImages(
  tree: unknown,
  loadAssetImage?: LoadAssetImage,
): Promise<unknown> {
  if (!tree || typeof tree !== 'object') return tree;
  const root = tree as { content?: PuckNode[] };
  if (!Array.isArray(root.content)) return tree;

  const content = await Promise.all(
    root.content.map(async (node) => {
      if (node?.type !== 'invoices.InvoiceLogo' || !node.props) return node;
      const src = await resolveLogoSrc(node.props, loadAssetImage);
      return { ...node, props: { ...node.props, src } };
    }),
  );

  return { ...root, content };
}
